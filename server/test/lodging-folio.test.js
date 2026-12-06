'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');
const {withStore}=require('../db');

test('lodging folio: two nights plus services, deposit, exact checkout and cashbook reconciliation',async(t)=>{
  const app=await bootWorkflowApp();t.after(()=>app.close());
  async function owner(name){
    const r=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
      body:JSON.stringify({email:'hotel-folio-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:name})});
    assert.equal(r.status,201,await r.clone().text());
    const jar=Object.fromEntries(r.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
    const headers={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
    const me=await (await fetch(app.origin+'/api/auth/me',{headers})).json();
    return {headers,store:me.stores[0].id,user:me.user.id};
  }
  const a=await owner('Khách sạn QA'),b=await owner('Khách sạn độc lập QA');
  async function call(path,body,expected=200,actor=a,target=actor.store){
    const r=await fetch(app.origin+'/api/stores/'+target+path,{headers:{...actor.headers,'idempotency-key':randomUUID()},method:body?'POST':'GET',
      body:body?JSON.stringify(body):undefined});
    const j=await r.json();if(expected!==null)assert.equal(r.status,expected,JSON.stringify(j));return {status:r.status,j,headers:r.headers};
  }
  const appDay=(await call('/lodging')).j.today;
  const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
  const room=(await call('/lodging/rooms',{code:'A11',type:'Đôi',capacity:2,nightlyVnd:'250000'},201)).j.room;
  const mk=(name)=>({roomId:room.id,arrival:appDay,departure:plus(appDay,1),guestName:name,guestCount:1,submissionId:randomUUID()});
  const stay=(await call('/lodging/reservations',mk('Khách thử A'),201)).j.reservation;
  const folio='/lodging/reservations/'+stay.id+'/folio';
  await call(folio,undefined,403,b,a.store);
  const post=(kind,amountVnd,method='bank_transfer',description='')=>({kind,amountVnd:String(amountVnd),method,description,submissionId:randomUUID()});
  const dep=post('deposit',200000);
  const first=await call(folio+'/entries',dep,201);
  const replay=await call(folio+'/entries',dep,201);
  assert.equal(replay.j.entry.id,first.j.entry.id);
  assert.equal(replay.headers.get('idempotent-replayed'),'true');
  await call(folio+'/entries',{...dep,amountVnd:'200001'},409);
  assert.equal((await call(folio)).j.totals.charged,'0');
  await call(folio+'/entries',post('refund',200001,'bank_transfer','Hoàn thử quá phần cọc'),409);
  const checkin=(await call('/lodging/reservations/'+stay.id+'/status',{status:'in_house',version:stay.version})).j.reservation;
  assert.equal(checkin.checked_in_day,appDay);
  // Set up an already-stayed two-night booking in this isolated test database; product code still posts nights and cash itself.
  await withStore(app.pool,a.user,a.store,async c=>{
    await c.query('UPDATE lodging_reservations SET checked_in_day=$3,arrival=$3 WHERE store_id=$1 AND id=$2',[a.store,stay.id,plus(appDay,-2)]);
  });
  await call('/lodging/folio/night-audit',{cutoff:plus(appDay,1)},400);
  const audits=await Promise.all([call('/lodging/folio/night-audit',{cutoff:appDay}),call('/lodging/folio/night-audit',{cutoff:appDay})]);
  assert.deepEqual(audits.map(x=>x.j.posted).sort(),[0,2]);
  await call(folio+'/entries',post('service',80000,'bank_transfer','Minibar'),201);
  const a1=await call(folio);
  assert.deepEqual(a1.j.totals,{charged:'580000',deposit:'200000',settlement:'0',refund:'0',netReceived:'200000',due:'380000'});
  assert.deepEqual(a1.j.entries.filter(x=>x.kind==='night').map(x=>x.business_day),[plus(appDay,-2),plus(appDay,-1)]);
  await call('/lodging/reservations/'+stay.id+'/status',{status:'departed',version:checkin.version},409);
  const checkout={submissionId:randomUUID(),amountVnd:'380000',method:'cash'};
  await call(folio+'/checkout',checkout,409); // no drawer yet
  await call('/cash-register/open',{openingFloatVnd:100000},201);
  await call(folio+'/checkout',{...checkout,amountVnd:'379999'},409);
  const done=await call(folio+'/checkout',checkout);
  assert.equal(done.j.totals.due,'0');
  assert.equal(done.j.settlement.voucherNumber.startsWith('PT-'),true);
  assert.equal((await call(folio+'/checkout',checkout)).j.settlement.id,done.j.settlement.id);
  await call(folio+'/checkout',{...checkout,submissionId:randomUUID()},409);
  assert.equal((await call('/lodging')).j.rooms[0].condition,'dirty');
  const cash=(await call('/cash-register')).j.session;
  assert.equal(cash.expectedCashVnd,'480000');
  const daily=(await call('/lodging/folio/daily')).j;
  assert.deepEqual([daily.room,daily.service,daily.deposit,daily.settlement,daily.cash_net,daily.bank_net],['0','80000','200000','380000','380000','200000']);
  const movements=await withStore(app.pool,a.user,a.store,async c=>(await c.query(`SELECT amount_vnd::text,method,include_in_pnl
      FROM cash_movements WHERE store_id=$1 AND source_type='lodging_folio' ORDER BY amount_vnd`,[a.store])).rows);
  assert.deepEqual(movements,[{amount_vnd:'200000',method:'bank_transfer',include_in_pnl:false},
    {amount_vnd:'380000',method:'cash',include_in_pnl:false}]);
  const cancelled=(await call('/lodging/reservations',mk('Khách thử hủy'),201)).j.reservation;
  const cb='/lodging/reservations/'+cancelled.id+'/folio';
  await call(cb+'/entries',post('deposit',75000),201);
  await call('/lodging/reservations/'+cancelled.id+'/status',{status:'cancelled',version:cancelled.version,reason:'Không đến'});
  await call(cb+'/entries',post('refund',75000,'bank_transfer','Hoàn đủ tiền cọc'),201);
  await call(cb+'/entries',post('refund',1,'bank_transfer','Thử hoàn lần hai'),409);
  assert.equal((await call(cb)).j.totals.netReceived,'0');
});
