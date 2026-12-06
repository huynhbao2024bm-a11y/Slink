'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('dining: remake and cancel pre-payment: rollback, old prep protection, waste ledger and no extra charge',async(t)=>{
  const app=await bootWorkflowApp();t.after(()=>app.close());
  const reg=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({email:'dining-remedy-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng QA'})});
  assert.equal(reg.status,201,await reg.clone().text());
  const jar=Object.fromEntries(reg.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
  const h={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
  const s=(await (await fetch(app.origin+'/api/auth/me',{headers:h})).json()).stores[0].id;
  async function api(route,b,exp=200,key=randomUUID(),headers=h){
    const r=await fetch(app.origin+'/api/stores/'+s+route,{method:b?(route.startsWith('/dining/recipes/')?'PUT':'POST'):'GET',headers:{...headers,'idempotency-key':key},body:b?JSON.stringify(b):undefined});
    const j=await r.json();if(exp!==null)assert.equal(r.status,exp,JSON.stringify(j));return {status:r.status,j,headers:r.headers};
  }
  const get=async()=> (await api('/dining')).j;
  const live=async sid=>(await get()).services.find(x=>x.id===sid);
  const warehouse=(await api('/warehouses')).j.warehouses[0].id;
  async function prod(sku,name,unit,inventoryTracked,salePriceVnd=10000){
    return (await api('/products',{sku,name,unit,inventoryTracked,salePriceVnd,costVnd:1000})).j.product;
  }
  const milk=await prod('NL-SUA','Sữa','lít',true);
  const tea=await prod('TEA-A','Trà sữa A','ly',false,30000);
  const other=await prod('TEA-B','Trà sữa B','ly',false,40000);
  for(const [dish,quantity] of [[tea,'0.100'],[other,'0.150']])
    await api('/dining/recipes/'+dish.id,{version:0,components:[{productId:milk.id,quantity}]});
  await api('/cash-register/open',{openingFloatVnd:100000},201);
  const buy=q=>api('/purchases',{warehouseId:warehouse,supplierName:'QA',items:[{productId:milk.id,quantity:q,unitCostVnd:1000}],amountPaidVnd:0,method:'bank_transfer'},201);
  await buy(0.12);
  const t1=(await api('/dining/tables',{area:'QA',label:'C1',capacity:4},201)).j.table;
  const sid=(await api('/dining/services',{tableId:t1.id,partySize:2},201)).j.service.id;
  const base='/dining/services/'+sid, lines=base+'/lines';
  const place=async(p,quantity)=>(await api(lines,{submissionId:randomUUID(),productId:p.id,quantity,station:'bar'},201)).j.line.id;
  const a=await place(tea,1),b=await place(other,1),c=await place(other,1);
  const fin=async()=>({order:(await api('/analytics')).j.summary.orderCount,till:(await api('/cash-register')).j.session.expectedCashVnd});
  const stock=async()=>Number((await api('/products?warehouseId='+warehouse)).j.products.find(x=>x.id===milk.id).on_hand);
  const wasteHistory=async()=>(await api('/dining/waste?warehouseId='+warehouse)).j.entries;
  const bumpStatus=(id,state,attempt=0,expected=200)=>api(lines+'/'+id+'/status',{state,attempt},expected);
  const phase=async id=>(await get()).lines.find(x=>x.id===id).state;
  const remedy=id=>lines+'/'+id+'/remedy';
  assert.deepEqual(await fin(),{order:0,till:'100000'});
  await api(base+'/send',{});
  for(const x of [a,b,c]){await bumpStatus(x,'preparing');await bumpStatus(x,'ready');}
  assert.equal((await api(lines+'/'+b+'/status',{state:'cancelled',reason:'Bỏ'},409)).j.error.code,'dining_remedy_required');
  const data=(await api(remedy(b))).j;
  assert.equal(data.items[0].quantity,'0.150');
  const waste=(quantity)=>({warehouseId:warehouse,items:[{productId:milk.id,quantity,unit:'lít'}]});
  const req={version:data.version,action:'cancel',reason:'Pha sai, bỏ món',wasteMode:'record',...waste('0.150')};
  await api(remedy(b),{...req,...waste('0.151')},400);
  const keyB=randomUUID();
  assert.equal((await api(remedy(b),req,409,keyB)).j.error.code,'insufficient_stock');
  assert.equal(await phase(b),'ready');assert.equal(await stock(),0.12);
  assert.equal((await wasteHistory()).length,0);assert.equal((await get()).remedies.length,0);
  await buy(0.88);
  const canceled=(await api(remedy(b),req,201,keyB)).j.remedy;
  assert.equal(canceled.state,'cancelled');assert.equal(await stock(),0.85);
  const old={...req,action:'remake',reason:'Làm sai, pha lại',...waste('0.075')};
  assert.equal((await api(remedy(a),old,409)).j.error.code,'dining_remedy_stale');
  const replayReq={...old,version:(await live(sid)).version};
  const keyA=randomUUID();
  const attempts=await Promise.all([api(remedy(a),replayReq,201,keyA),api(remedy(a),replayReq,201,keyA)]);
  assert.equal(attempts.filter(x=>x.headers.get('idempotent-replayed')==='true').length,1);
  assert.equal(attempts[0].j.remedy.id,attempts[1].j.remedy.id);
  assert.equal(attempts[0].j.remedy.remakeCount,1);
  assert.equal(await phase(a),'sent');assert.equal(await stock(),0.775);
  assert.equal((await bumpStatus(a,'preparing',0,409)).j.error.code,'dining_stale_attempt');
  for(const status of ['preparing','ready','served'])await bumpStatus(a,status,1);
  const noWaste=(await api(remedy(c),{action:'cancel',version:(await live(sid)).version,reason:'Khách đổi ý, nguyên liệu còn dùng được',wasteMode:'none'},201)).j.remedy;
  assert.equal(noWaste.wasteId,null);
  assert.equal(await stock(),0.775);
  const entries=await wasteHistory();
  assert.equal(entries.length,2);
  assert.equal(entries.find(x=>x.id===canceled.wasteId).diningRemedy.lineId,b);
  assert.equal(entries.find(x=>x.id===attempts[0].j.remedy.wasteId).items[0].quantity,'0.075');
  assert.deepEqual(await fin(),{order:0,till:'100000'});
  const sales={warehouseId:warehouse,items:[{productId:tea.id,quantity:1}],diningServiceId:sid,
    diningAllocation:{version:(await live(sid)).version,lines:[{id:a,quantity:1}]},tenders:[{method:'cash',amountReceivedVnd:'30000'}]};
  const sold=(await api('/sales',sales,201)).j;
  assert.equal(sold.order.totalVnd,'30000');assert.equal(sold.diningSettlement.closed,true);
  assert.equal((await api(remedy(a),replayReq,201,keyA)).j.remedy.id,attempts[0].j.remedy.id);
  assert.equal(await stock(),0.675);
  assert.deepEqual(await fin(),{order:1,till:'130000'});
  assert.equal((await get()).remedies.length,3);

  // A still-open table with one portion already paid cannot bypass the sales return path.
  const sid2=(await api('/dining/services',{tableId:t1.id,partySize:1},201)).j.service.id;
  const b2='/dining/services/'+sid2;
  const partialId=(await api(b2+'/lines',{submissionId:randomUUID(),productId:tea.id,quantity:2,station:'bar'},201)).j.line.id;
  await api(b2+'/send',{});
  for(const state of ['preparing','ready','served'])await api(b2+'/lines/'+partialId+'/status',{state,attempt:0});
  const half={...sales,diningServiceId:sid2,diningAllocation:{version:(await live(sid2)).version,lines:[{id:partialId,quantity:1}]}};
  assert.equal((await api('/sales',half,201)).j.diningSettlement.closed,false);
  const path2=b2+'/lines/'+partialId+'/remedy';
  const partialReq={action:'cancel',version:(await live(sid2)).version,reason:'Đã thu một phần',wasteMode:'none'};
  assert.equal((await api(path2,partialReq,409)).j.error.code,'dining_item_paid');
  assert.equal((await api(path2,undefined,409)).j.error.code,'dining_item_paid');
  const staffEmail='remedy-cashier-'+randomUUID()+'@example.com';
  const inv=await api('/staff/invitations',{email:staffEmail,role:'cashier'},201);
  const token=new URLSearchParams(new URL(inv.j.developmentInviteUrl).hash.slice(1)).get('invite');
  const staff=await fetch(app.origin+'/api/invitations/'+token+'/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({displayName:'Thu ngân QA',password:'Password12345!'})});
  assert.equal(staff.status,201,await staff.clone().text());
  const staffCookies=Object.fromEntries(staff.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
  const staffHeaders={...h,cookie:Object.entries(staffCookies).map(x=>x.join('=')).join('; '),'x-csrf-token':staffCookies.slink_csrf};
  await api(path2,partialReq,403,randomUUID(),staffHeaders);
  assert.equal((await get()).remedies.length,3);
});
