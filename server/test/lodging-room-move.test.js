'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');
const {withStore}=require('../db');

test('lodging folio: room move preserves past nights, future occupancy, fees and cleaning; rejects unsafe targets',async(t)=>{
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
  const hist=plus(appDay,-1),end=plus(appDay,3);
  const room=async(code,rate,capacity=2)=>(await call('/lodging/rooms',{code,type:'Đôi',capacity,nightlyVnd:rate},201)).j.room;
  const ra=await room('A101','250000'),rb=await room('B201','400000'),rc=await room('C301','300000'),
    rd=await room('D401','450000'),re=await room('E501','200000',1),rf=await room('F601','300000');
  const booking=async(room,guestName,start=appDay,departure=end,count=2)=>(await call('/lodging/reservations',
    {roomId:room.id,arrival:start,departure,guestName,guestCount:count,submissionId:randomUUID()},201)).j.reservation;
  const stay=await booking(ra,'An'),other=await booking(rd,'Đã ở phòng đích'),collision=await booking(rc,'Đã giữ đợt sau',plus(appDay,1));
  const root='/lodging/reservations/',folio=root+stay.id+'/folio',move=root+stay.id+'/move-room';
  const deposit={kind:'deposit',amountVnd:'100000',method:'bank_transfer',description:'Cọc QA',submissionId:randomUUID()};
  await call(folio+'/entries',deposit,201);
  const status=async(res,state,reason)=>(await call(root+res.id+'/status',{status:state,version:res.version,reason})).j.reservation;
  const inHouse=await status(stay,'in_house');
  await status(other,'in_house');
  await call('/lodging/rooms/'+rf.id+'/condition',{version:rf.version,condition:'dirty'});
  await withStore(app.pool,a.user,a.store,async c=>{
    await c.query('UPDATE lodging_reservations SET checked_in_day=$3,arrival=$3 WHERE store_id=$1 AND id=$2',[a.store,stay.id,hist]);
    await c.query('INSERT INTO lodging_room_nights(store_id,room_id,night,reservation_id) VALUES($1,$2,$3,$4)',[a.store,ra.id,hist,stay.id]);
  });
  await call('/lodging/folio/night-audit',{cutoff:appDay});
  await call(folio+'/entries',{kind:'service',amountVnd:'50000',description:'Minibar',submissionId:randomUUID()},201);
  await call('/cash-register/open',{openingFloatVnd:100000},201);
  const before=(await call(folio)).j;
  const req=(roomId)=>({roomId,version:inHouse.version,reason:'Khách đề nghị phòng yên tĩnh',submissionId:randomUUID()});
  for(const [x,c] of [[rc,'room_already_reserved'],[rd,'room_occupied'],[re,'room_capacity_short'],[rf,'room_not_clean']]){
    assert.equal((await call(move,req(x.id),409)).j.error.code,c);
  }
  assert.equal((await call(move,req(rb.id),403,b,a.store)).status,403);
  assert.equal((await call(folio)).j.stay.room_id,ra.id);
  const overlap=await call('/lodging?from='+hist+'&to='+end);
  assert.equal(overlap.j.roomNights.filter(x=>x.reservation_id===stay.id).length,4);
  assert.ok(overlap.j.roomNights.filter(x=>x.reservation_id===stay.id).every(x=>x.room_id===ra.id));
  const valid=req(rb.id);
  const result=await Promise.all([call(move,valid,null),call(move,valid,null)]);
  assert.deepEqual(result.map(x=>x.status).sort(),[200,201]);
  assert.deepEqual(result[0].j.move,result[1].j.move);
  assert.equal(result[0].j.move.nightCount,3);
  assert.equal(result[0].j.reservation.nightly_vnd,'250000');
  await call(move,{...valid,reason:'Lý do khác'},409);
  await call(move,req(rc.id),409); // old version
  const moved=(await call(folio)).j;
  assert.deepEqual(moved.entries,before.entries);
  assert.deepEqual(moved.totals,before.totals);
  assert.equal(moved.stay.id,stay.id);
  assert.equal(moved.stay.room_id,rb.id);
  assert.equal(moved.roomMoves.length,1);
  assert.equal(moved.roomMoves[0].reason,valid.reason);
  const after=(await call('/lodging?from='+hist+'&to='+end)).j;
  assert.deepEqual(after.roomNights.filter(x=>x.reservation_id===stay.id).map(x=>[x.night,x.room_id]),
    [[hist,ra.id],[appDay,rb.id],[plus(appDay,1),rb.id],[plus(appDay,2),rb.id]]);
  assert.equal(after.rooms.find(x=>x.id===ra.id).condition,'dirty');
  assert.equal(after.rooms.find(x=>x.id===rb.id).condition,'clean');
  const past=(await call('/lodging/folio/night-close?day='+hist)).j;
  assert.equal(past.charges.find(x=>x.reservationId===stay.id).roomCode,ra.room_code);
  const newA=await booking(ra,'Khách mới phòng cũ');
  await call(root+newA.id+'/status',{status:'in_house',version:newA.version},409);
  let task=(await call('/lodging/housekeeping')).j.jobs.find(x=>x.room_id===ra.id);
  assert.equal(task.source,'move_out');
  for(const action of ['assign','finish','accept'])task=(await call('/lodging/housekeeping/jobs/'+task.id,
    {action,version:task.version,assigneeId:a.user})).j.job;
  assert.equal((await call('/lodging')).j.rooms.find(x=>x.id===ra.id).condition,'clean');
  await status(newA,'in_house');
  assert.equal((await call('/cash-register')).j.session.expectedCashVnd,'100000');
  const checkout=(await call(folio+'/checkout',{amountVnd:'200000',method:'cash',submissionId:randomUUID()})).j;
  assert.equal(checkout.totals.due,'0');
  assert.equal((await call('/cash-register')).j.session.expectedCashVnd,'300000');
  const cleaned=(await call('/lodging')).j.rooms;
  assert.equal(cleaned.find(x=>x.id===ra.id).condition,'clean');
  assert.equal(cleaned.find(x=>x.id===rb.id).condition,'dirty');
  assert.equal((await call(folio)).j.roomMoves.length,1);
  assert.equal((await call(root+collision.id+'/folio')).j.stay.room_id,rc.id);
});
