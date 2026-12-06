'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('workflow profile saves per tenant with no accidental menu change for other stores',async(t)=>{
  const app=await bootWorkflowApp();t.after(()=>app.close());
  async function owner(name){
    const r=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
      body:JSON.stringify({email:randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:name})});
    assert.equal(r.status,201,await r.clone().text());
    const jar=Object.fromEntries(r.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
    const headers={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
    const me=async()=> (await (await fetch(app.origin+'/api/auth/me',{headers})).json()).stores[0];
    return {headers,store:(await me()).id,me};
  }
  const a=await owner('Khách sạn QA'), b=await owner('Thời trang QA');
  assert.equal((await a.me()).workflow_model,'general');
  const put=async(who,store,body,status)=>{
    const r=await fetch(app.origin+'/api/stores/'+store+'/workflow-profile',{method:'PUT',headers:who.headers,body:JSON.stringify(body)});
    assert.equal(r.status,status,await r.clone().text());return r.json();
  };
  const setting={model:'hotel',lodging:true,dining:true,version:1};
  await put(b,a.store,setting,403);
  await put(a,a.store,{...setting,dining:'true'},400);
  const saved=await put(a,a.store,setting,200);
  assert.equal(saved.profile.workflow_version,2);
  await put(a,a.store,setting,409);
  const x=await a.me(),y=await b.me();
  assert.equal(x.workflow_model,'hotel');
  assert.equal(x.workflow_dining,true);assert.equal(x.workflow_lodging,true);
  assert.equal(y.workflow_model,'general');
  assert.equal(y.workflow_dining,false);assert.equal(y.workflow_lodging,false);
});
