'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');
const {withStore}=require('../db');

test('lodging folio: night close: blockers, extension, duplicate prevention, date sequencing and separate cash',async(t)=>{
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
  const night=plus(appDay,-3),old=plus(appDay,-4),next=plus(night,1);
  const room=async(code,rate)=>(await call('/lodging/rooms',{code,type:'Đôi',capacity:2,nightlyVnd:rate},201)).j.room;
  const ra=await room('A101','250000'),rb=await room('B201','300000'),rc=await room('C301','200000');
  const booking=async(room,guestName,arrival=appDay,departure=plus(arrival,1))=>(await call('/lodging/reservations',
    {roomId:room.id,arrival,departure,guestName,guestCount:1,submissionId:randomUUID()},201)).j.reservation;
  const aStay=await booking(ra,'An',appDay,plus(appDay,3));
  const bStay=await booking(rb,'Bình');
  const noShow=await booking(rc,'Chi');
  const future=await booking(rb,'Đơn tới',plus(appDay,1),plus(appDay,2));
  const root='/lodging/reservations/';
  const status=async(res,state,reason)=>(await call(root+res.id+'/status',{status:state,version:res.version,reason})).j.reservation;
  await status(aStay,'in_house');
  // Historical fixtures only. Requests below use actual application code for postings and policy.
  async function seed(res,arrival,departure,inHouse){
    await withStore(app.pool,a.user,a.store,async c=>{
      await c.query('UPDATE lodging_reservations SET checked_in_day=$3,arrival=$4,departure=$5 WHERE store_id=$1 AND id=$2',[a.store,res.id,inHouse?arrival:null,arrival,departure]);
      await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2',[a.store,res.id]);
      await c.query(`INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id)
       SELECT $1,$2,n::date,$3 FROM generate_series($4::date::timestamp,$5::date::timestamp-interval '1 day',interval '1 day') n`,
      [a.store,res.room_id,res.id,arrival,departure]);
    });
  }
  await seed(aStay,night,plus(appDay,3),true);
  await call('/lodging/folio/night-audit',{cutoff:next});
  const inHouseB=await status(bStay,'in_house');
  await seed(bStay,old,night,true);
  await seed(noShow,night,next,false);
  await call('/cash-register/open',{openingFloatVnd:100000},201);
  const close='/lodging/folio/night-close',view=d=>call(close+'?day='+d);
  const locked=(await view(night)).j;
  assert.equal(locked.canClose,false);
  assert.deepEqual(locked.blockers.map(x=>x.kind).sort(),['arrival_pending','departure_pending']);
  assert.deepEqual(locked.charges.map(x=>x.roomCode),['A101']);
  assert.equal(locked.charges[0].entryId.length,36);
  assert.ok((await call('/lodging')).j.reservations.some(x=>x.id===noShow.id)); // visible even when the old booking is outside the calendar
  assert.equal((await call(close,{day:night},409)).j.error.code,'lodging_close_blocked');
  assert.equal((await call(root+bStay.id+'/folio')).j.entries.length,0);
  const extend={version:inHouseB.version,departure:plus(appDay,2)};
  assert.equal((await call(root+bStay.id+'/extend',extend,409)).j.error.code,'room_already_reserved');
  assert.equal((await call(root+bStay.id+'/folio')).j.stay.version,inHouseB.version);
  await status(future,'cancelled','Hủy đặt trùng khi khách yêu cầu gia hạn');
  const extended=(await call(root+bStay.id+'/extend',extend)).j.reservation;
  assert.equal(extended.departure,plus(appDay,2));
  assert.equal(extended.version,inHouseB.version+1);
  await status(noShow,'no_show','Xác nhận khách không đến');
  const allowed=(await view(night)).j;
  assert.equal(allowed.canClose,true);
  assert.equal(allowed.expectedRoomVnd,'550000');
  assert.equal(allowed.charges.filter(x=>x.entryId).length,1);
  const results=await Promise.all([call(close,{day:night},null),call(close,{day:night},null)]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,201]);
  assert.equal(results[0].j.closure.id,results[1].j.closure.id);
  assert.equal(results.filter(x=>x.headers.get('idempotent-replayed')==='true').length,1);
  const cl=results[0].j.closure;
  assert.deepEqual([cl.newlyPosted,cl.alreadyPosted,cl.room_count,cl.room_vnd,cl.cash_net,cl.bank_net],[1,1,2,'550000','0','0']);
  await call(close,{day:appDay},409);
  assert.equal((await call(close,{day:plus(appDay,-1)},409)).j.error.code,'lodging_close_sequence');
  assert.equal((await call('/cash-register')).j.session.expectedCashVnd,'100000');
  assert.equal((await call('/lodging/folio/daily?day='+night)).j.room,'550000');
  assert.equal((await call(close,{day:next},201)).j.closure.room_vnd,'550000');
  assert.equal((await view(night)).j.closed.id,cl.id);
  const legacyBridge=await call('/lodging/folio/night-audit',{cutoff:plus(next,1)});
  assert.equal(legacyBridge.j.posted,1); // Only older B night, which is before our first closed date.
  const x=await call(root+bStay.id+'/folio');
  assert.equal(x.j.entries.filter(x=>x.kind==='night'&&x.business_day===night).length,1);
  await call(close,{day:night},403,b,a.store);
  const unrelated=await call(close,{day:night},201,b,b.store);
  assert.equal(unrelated.j.closure.room_count,0);
  assert.notEqual(unrelated.j.closure.id,cl.id);

  // A departed booking's previously charged night is counted but never duplicated.
  const departedRoom=(await call('/lodging/rooms',{code:'T1',type:'Đôi',capacity:2,nightlyVnd:'420000'},201,b)).j.room;
  const departedStay=(await call('/lodging/reservations',{roomId:departedRoom.id,arrival:appDay,departure:plus(appDay,1),
    guestName:'Khách trả phòng QA',guestCount:1,submissionId:randomUUID()},201,b)).j.reservation;
  await call(root+departedStay.id+'/status',{status:'in_house',version:departedStay.version},200,b);
  await withStore(app.pool,b.user,b.store,async c=>{
    await c.query('UPDATE lodging_reservations SET arrival=$3,checked_in_day=$3 WHERE store_id=$1 AND id=$2',
       [b.store,departedStay.id,plus(appDay,-1)]);
  });
  await call(root+departedStay.id+'/folio/checkout',{amountVnd:'420000',method:'bank_transfer',submissionId:randomUUID()},200,b);
  await call(close,{day:next},201,b);
  const settled=(await call(close,{day:plus(appDay,-1)},201,b)).j.closure;
  assert.deepEqual([settled.newlyPosted,settled.alreadyPosted,settled.room_vnd,settled.bank_net],[0,1,'420000','0']);
  assert.equal((await call('/lodging/folio/daily?day='+appDay,undefined,200,b)).j.bank_net,'420000');
});
