'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');
const {withStore}=require('../db');

test('lodging folio: housekeeping queues at checkout and gates check-in through staff completion and supervisor inspection',async(t)=>{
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
  async function staff(name,role){
    const issued=await call('/staff/invitations',{email:'housekeeping-'+randomUUID()+'@example.com',role},201);
    const token=new URLSearchParams(new URL(issued.j.developmentInviteUrl).hash.slice(1)).get('invite');
    const r=await fetch(app.origin+'/api/invitations/'+token+'/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
      body:JSON.stringify({displayName:name,password:'Password12345!'})});
    assert.equal(r.status,201,await r.clone().text());
    const jar=Object.fromEntries(r.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
    const headers={...a.headers,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf};
    const me=await (await fetch(app.origin+'/api/auth/me',{headers})).json();
    return {headers,store:a.store,user:me.user.id};
  }
  const cleaner=await staff('Nhân viên dọn QA','stockkeeper'),unassigned=await staff('Nhân viên khác QA','cashier');
  const day=(await call('/lodging')).j.today;
  const plus=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
  const room=async(code)=>(await call('/lodging/rooms',{code,type:'Đôi',capacity:2,nightlyVnd:'250000'},201)).j.room;
  const ra=await room('X101'),rb=await room('X102');
  const reserve=async(r,guestName)=>(await call('/lodging/reservations',{roomId:r.id,arrival:day,departure:plus(day,1),guestName,guestCount:1,submissionId:randomUUID()},201)).j.reservation;
  const stay=await reserve(ra,'Khách riêng tư A');
  const status=async(id,version)=>(await call('/lodging/reservations/'+id+'/status',{status:'in_house',version},null));
  assert.equal((await status(stay.id,stay.version)).status,200);
  assert.equal((await call('/lodging/rooms/'+ra.id+'/condition',{condition:'dirty',version:ra.version},409)).j.error.code,'room_in_use');
  // Direct checkout creates work, but does not delegate staff permission to access a folio.
  await call('/lodging/reservations/'+stay.id+'/folio/checkout',{method:'bank_transfer',amountVnd:'250000',submissionId:randomUUID()});
  await call('/lodging/rooms/'+rb.id+'/condition',{condition:'dirty',version:rb.version});
  const h='/lodging/housekeeping',cur=async actor=>(await call(h,undefined,200,actor)).j;
  const open=(await cur(a)).jobs.find(x=>x.room_id===ra.id);
  assert.equal(open.source,'checkout');assert.equal(open.state,'open');
  assert.equal((await cur(a)).jobs.find(x=>x.room_id===rb.id).source,'manual');
  assert.deepEqual((await cur(cleaner)).jobs,[]);
  await call('/lodging/reservations/'+stay.id+'/folio',undefined,403,cleaner);
  await call('/lodging',undefined,403,cleaner);
  await call(h,undefined,403,b,a.store);
  const task=h+'/jobs/'+open.id;
  await call(task,{action:'assign',version:open.version,assigneeId:b.user},400);
  let q=(await call(task,{action:'assign',version:open.version,assigneeId:cleaner.user})).j.job;
  const visible=await cur(cleaner);
  assert.deepEqual(visible.jobs.map(x=>x.id),[open.id]);
  assert.deepEqual(visible.team,[]);
  assert.ok(!JSON.stringify(visible).includes('Khách riêng tư'));
  const visibleInDb=await withStore(app.pool,cleaner.user,a.store,async c=>(await c.query(
    'SELECT id FROM lodging_housekeeping_jobs WHERE store_id=$1',[a.store])).rows);
  assert.deepEqual(visibleInDb.map(x=>x.id),[open.id]);
  assert.deepEqual((await cur(unassigned)).jobs,[]);
  await call(task,{action:'finish',version:q.version},404,unassigned);
  await call(task,{action:'accept',version:q.version},409);
  q=(await call(task,{action:'finish',version:q.version},200,cleaner)).j.job;
  const roomState=async()=>(await call('/lodging')).j.rooms.find(x=>x.id===ra.id);
  assert.equal((await roomState()).condition,'dirty');
  await call(task,{action:'accept',version:q.version},403,cleaner);
  await call('/lodging/rooms/'+ra.id+'/condition',{condition:'clean',version:(await roomState()).version},409);
  const next=await reserve(ra,'Khách mới bị chặn tới khi kiểm');
  assert.equal((await status(next.id,next.version)).status,409);
  const rejected=(await call(task,{action:'reject',version:q.version,note:'Còn bụi trên bàn'})).j.job;
  assert.equal(rejected.state,'assigned');assert.equal(rejected.completed_at,null);
  assert.equal((await cur(cleaner)).jobs[0].last_note,'Còn bụi trên bàn');
  assert.equal((await call(task,{action:'finish',version:q.version},409,cleaner)).j.error.code,'housekeeping_stale');
  q=(await call(task,{action:'finish',version:rejected.version},200,cleaner)).j.job;
  const attempts=await Promise.all([call(task,{action:'accept',version:q.version},null),call(task,{action:'accept',version:q.version},null)]);
  assert.deepEqual(attempts.map(x=>x.status).sort(),[200,409]);
  assert.equal((await roomState()).condition,'clean');
  const verified=(await cur(a)).jobs.find(x=>x.id===open.id);
  assert.equal(verified.state,'verified');assert.equal(verified.inspected_by,a.user);assert.equal(verified.completed_by,cleaner.user);
  assert.equal((await status(next.id,next.version)).status,200);
  const bActive=(await cur(a)).jobs.find(x=>x.room_id===rb.id);
  const roomB=async()=>(await call('/lodging')).j.rooms.find(x=>x.id===rb.id);
  await call('/lodging/rooms/'+rb.id+'/condition',{condition:'out_of_service',version:(await roomB()).version});
  await call(h+'/jobs/'+bActive.id,{action:'assign',version:bActive.version,assigneeId:cleaner.user},409);
  await call('/lodging/rooms/'+rb.id+'/condition',{condition:'clean',version:(await roomB()).version},409);
  await call('/lodging/rooms/'+rb.id+'/condition',{condition:'dirty',version:(await roomB()).version});
  assert.equal((await cur(a)).jobs.find(x=>x.room_id===rb.id).id,bActive.id);
  const events=await withStore(app.pool,a.user,a.store,async c=>(await c.query(`SELECT action FROM audit_events
    WHERE store_id=$1 AND entity_type='lodging_housekeeping_job' AND entity_id=$2 ORDER BY occurred_at,id`,[a.store,open.id])).rows);
  assert.deepEqual(events.map(x=>x.action.replace('lodging.housekeeping_','')),['queued','assign','finish','reject','finish','accept']);
});
