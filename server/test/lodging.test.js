'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');
const DAY=86400000;
const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);

test('lodging: persisted reservations, unique room nights, check-in, checkout, cleaning and tenant isolation',async(t)=>{
  const app=await bootWorkflowApp(); t.after(()=>app.close());
  async function owner(n) {
    const reg=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
      body:JSON.stringify({email:'hotel-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Hotel QA '+n})});
    assert.equal(reg.status,201,await reg.clone().text());
    const jar=Object.fromEntries(reg.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
    const headers={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf};
    const me=await (await fetch(app.origin+'/api/auth/me',{headers})).json();
    return {headers,store:me.stores[0].id,user:me.user.id};
  }
  async function client(who,suffix='',body,expect=200, store=who.store) {
    const headers={...who.headers};
    if(body)headers['content-type']='application/json';
    const r=await fetch(app.origin+'/api/stores/'+store+'/lodging'+suffix,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
    const j=await r.json();
    if(expect!==null)assert.equal(r.status,expect,JSON.stringify(j));
    return {status:r.status,body:j};
  }
  const a=await owner('A'), b=await owner('B');
  const d=(await client(a)).body.today;
  await client(b,'',undefined,403,a.store);
  const room1=(await client(a,'/rooms',{code:'101',type:'Phòng đôi',capacity:2,nightlyVnd:'350000'},201)).body.room;
  const room2=(await client(a,'/rooms',{code:'102',type:'Phòng đôi',capacity:2,nightlyVnd:'400000'},201)).body.room;
  await client(a,'/rooms',{code:'101',type:'Trùng',capacity:1,nightlyVnd:'0'},409);
  assert.equal((await client(b)).body.rooms.length,0);
  const make=(rid,from=d,to=plus(d,2),name='Khách thử')=>({roomId:rid,guestName:name,guestCount:2,arrival:from,departure:to,submissionId:randomUUID()});
  await client(b,'/reservations',make(room1.id),404);
  await client(a,'/reservations',{...make(room1.id),guestCount:3},400);
  await client(a,'/reservations',make(room1.id,'2026-02-31','2026-03-01'),400);
  const form=make(room1.id), form2=make(room1.id,d,plus(d,3),'Tên khác');
  const race=await Promise.all([client(a,'/reservations',form,null),client(a,'/reservations',form2,null)]);
  assert.deepEqual(race.map(x=>x.status).sort(),[201,409]);
  const winner=race.findIndex(x=>x.status===201);
  const winForm=[form,form2][winner], winning=race[winner].body.reservation;
  assert.equal(winning.nightly_vnd,'350000');
  const replay=await client(a,'/reservations',winForm);
  assert.equal(replay.body.replayed,true);
  assert.equal(replay.body.reservation.id,winning.id);
  await client(a,'/reservations',{...winForm,guestName:'Nội dung đổi'},409);
  const consecutive=(await client(a,'/reservations',make(room1.id,winForm.departure,plus(winForm.departure,1)),201)).body.reservation;
  const overlap=(await client(a,'/reservations',make(room2.id),201)).body.reservation;
  const edit=(res,rid,arr,dep,v=res.version)=>client(a,'/reservations/'+res.id+'/edit',
    {roomId:rid,guestName:res.guest_name,guestCount:res.guest_count,arrival:arr,departure:dep,version:v},null);
  assert.equal((await edit(winning,room2.id,d,plus(d,2))).status,409);
  assert.equal((await client(a,'/reservations',make(room1.id),409)).status,409); // rollback kept the old nights
  const shifted=await edit(overlap,room2.id,plus(d,1),plus(d,3));
  assert.equal(shifted.status,200);
  assert.equal(shifted.body.reservation.version,2);
  assert.equal(shifted.body.reservation.nightly_vnd,'400000');
  assert.equal((await edit(overlap,room2.id,d,plus(d,1))).status,409);
  const moved=await edit(shifted.body.reservation,room2.id,d,plus(d,2));
  assert.equal(moved.status,200);
  assert.equal((await client(a)).body.reservations.length,3);
  await client(a,'/rooms/'+room1.id+'/condition',{condition:'out_of_service',version:1},409);
  const dirty=(await client(a,'/rooms/'+room1.id+'/condition',{condition:'dirty',version:1})).body.room;
  const move=(res, status, reason)=>client(a,'/reservations/'+res.id+'/status',{status,version:res.version,reason},
      ['in_house','departed','cancelled','no_show'].includes(status)?null:400);
  assert.equal((await move(winning,'in_house')).status,409);
  await client(a,'/rooms/'+room1.id+'/condition',{condition:'clean',version:dirty.version},409);
  let task=(await client(a,'/housekeeping')).body.jobs.find(x=>x.room_id===room1.id);
  for(const action of ['assign','finish','accept'])task=(await client(a,'/housekeeping/jobs/'+task.id,{action,version:task.version,assigneeId:a.user})).body.job;
  const checkin=await move(winning,'in_house');
  assert.equal(checkin.status,200);
  assert.equal((await move(winning,'cancelled','lý do')).status,409);
  assert.equal((await move(checkin.body.reservation,'departed')).status,409);
  const departed=await client(a,'/reservations/'+winning.id+'/folio/checkout',
    {submissionId:randomUUID(),amountVnd:'350000',method:'bank_transfer'});
  assert.equal(departed.body.status,'departed');
  assert.equal((await client(a)).body.rooms.find(r=>r.id===room1.id).condition,'dirty');
  await client(a,'/reservations',make(room1.id,d,plus(d,1)),201);
  assert.equal((await move(moved.body.reservation,'cancelled','Khách đổi kế hoạch')).status,200);
  await client(a,'/rooms/'+room2.id+'/condition',{condition:'out_of_service',version:1});
  await client(a,'/reservations',make(room2.id),409);
  assert.equal((await move(consecutive,'no_show','Chưa đến')).status,409);
  const ledger=(await client(a)).body;
  assert.equal(ledger.reservations.filter(r=>r.status==='departed').length,1);
  assert.equal(ledger.reservations.filter(r=>r.status==='cancelled').length,1);
  const au=await fetch(app.origin+'/api/stores/'+a.store+'/audit-events?action=lodging.in_house',{headers:a.headers});
  assert.equal(au.status,200);
  assert.equal((await au.json()).events.some(e=>e.action==='lodging.in_house'),true);
});
