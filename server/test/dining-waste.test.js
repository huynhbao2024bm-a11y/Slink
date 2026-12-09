'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('dining: waste stock ledger, permission, warehouse, rollback, replay and finance reconciliation',async(t)=>{
  const app=await bootWorkflowApp();t.after(()=>app.close());
  const reg=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({email:'dining-waste-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng QA'})});
  assert.equal(reg.status,201,await reg.clone().text());
  const jar=Object.fromEntries(reg.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
  const h={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
  const s=(await (await fetch(app.origin+'/api/auth/me',{headers:h})).json()).stores[0].id;
  async function api(route,b,exp=200,key=randomUUID(),headers=h){
    const r=await fetch(app.origin+'/api/stores/'+s+route,{method:b?(route.startsWith('/dining/recipes/')?'PUT':'POST'):'GET',headers:{...headers,'idempotency-key':key},body:b?JSON.stringify(b):undefined});
    const j=await r.json();if(exp!==null)assert.equal(r.status,exp,JSON.stringify(j));return {status:r.status,j,headers:r.headers};
  }
  const warehouse=(await api('/warehouses')).j.warehouses[0].id;
  const other=(await api('/warehouses',{name:'Kho phụ QA',code:'PHU'},201)).j.warehouse.id;
  async function product(sku,name,unit){
    return (await api('/products',{sku,name,unit,inventoryTracked:true,salePriceVnd:12000,costVnd:1000})).j.product.id;
  }
  const milk=await product('NL-SUA','Sữa','lít');
  const cups=await product('NL-LY','Ly','cái');
  for(const [warehouseId,quantity] of [[warehouse,5],[other,3]]){
    await api('/purchases',{warehouseId,supplierName:'QA',items:[milk,cups].map(productId=>({productId,quantity,unitCostVnd:1000})),amountPaidVnd:0,method:'bank_transfer'},201);
  }
  await api('/cash-register/open',{openingFloatVnd:100000},201);
  await api('/sales',{warehouseId:warehouse,items:[{productId:cups,quantity:1}],tenders:[{method:'cash',amountReceivedVnd:'12000'}]},201);
  async function stocks(w){
    const p=(await api('/products?warehouseId='+w)).j.products;
    return [milk,cups].map(id=>Number(p.find(x=>x.id===id).on_hand));
  }
  const snapshot=async()=>({drawer:(await api('/cash-register')).j.session.expectedCashVnd,analytics:(await api('/analytics')).j.summary});
  const finance=await snapshot();
  assert.equal(finance.drawer,'112000');assert.equal(finance.analytics.orderCount,1);assert.equal(finance.analytics.netSalesVnd,'12000');

  const base='/dining/waste';
  const item=(productId,quantity)=>({productId,quantity,unit:productId===milk?'lít':'cái'});
  const request={warehouseId:warehouse,reason:'prep_error',note:'Pha nhầm đồ uống',items:[item(milk,'0.125'),item(cups,'2')]};
  await api(base,{...request,reason:'other',note:''},400);
  await api(base,{...request,items:[item(milk,'0.0001')]},400);
  await api(base,{...request,items:[{...item(milk,'1'),unit:'mL'}]},409);
  const ids=[milk,cups].sort();
  const blocked={...request,items:[item(ids[0],'0.25'),item(ids[1],'100')]};
  assert.equal((await api(base,blocked,409)).j.error.code,'insufficient_stock');
  assert.deepEqual(await stocks(warehouse),[5,4]);
  const get=async w=>(await api(base+'?warehouseId='+w)).j.entries;
  assert.deepEqual(await get(warehouse),[]);
  await api(base+'?warehouseId='+randomUUID(),undefined,404);
  const key=randomUUID();
  const attempts=await Promise.all([api(base,request,201,key),api(base,{...request,items:[...request.items].reverse()},201,key)]);
  assert.equal(attempts[0].j.entry.id,attempts[1].j.entry.id);
  assert.equal(attempts.filter(x=>x.headers.get('idempotent-replayed')==='true').length,1);
  const entry=attempts[0].j.entry;
  await api(base,{...request,note:'khác'},409,key);
  assert.deepEqual(await stocks(warehouse),[4.875,2]);
  assert.deepEqual(await stocks(other),[3,3]);
  assert.deepEqual(await get(other),[]);
  assert.equal((await get(warehouse)).length,1);
  assert.deepEqual((await get(warehouse))[0].items,entry.items);
  const card=(await api('/products/'+milk+'/stock-card')).j.movements.find(x=>x.sourceId===entry.id);
  assert.equal(card.sourceType,'dining_waste');assert.equal(card.movementType,'adjustment');
  assert.equal(card.quantityDelta,'-0.125');assert.equal(card.quantityAfter,'4.875');
  assert.deepEqual(await snapshot(),finance);

  const email='cashier-waste-'+randomUUID()+'@example.com';
  const inv=await api('/staff/invitations',{email,role:'cashier'},201);
  const token=new URLSearchParams(new URL(inv.j.developmentInviteUrl).hash.slice(1)).get('invite');
  const register=await fetch(app.origin+'/api/invitations/'+token+'/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({displayName:'Thu ngân QA',password:'Password12345!'})});
  assert.equal(register.status,201,await register.clone().text());
  const cookies=Object.fromEntries(register.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
  const cashier={...h,cookie:Object.entries(cookies).map(x=>x.join('=')).join('; '),'x-csrf-token':cookies.slink_csrf};
  await api(base+'?warehouseId='+warehouse,undefined,403,randomUUID(),cashier);
  await api(base,request,403,randomUUID(),cashier);
  assert.deepEqual(await stocks(warehouse),[4.875,2]);
  assert.equal((await get(warehouse)).length,1);

  // Different slips both try to claim more than half the same stock.
  const competing={warehouseId:other,reason:'spill',items:[item(milk,'2')]};
  const attemptsOther=await Promise.all([api(base,competing,null),api(base,competing,null)]);
  assert.deepEqual(attemptsOther.map(x=>x.status).sort(),[201,409]);
  assert.deepEqual(await stocks(other),[1,3]);
  assert.equal((await get(other))[0].reason,'spill');
  await api(base,{warehouseId:other,reason:'expired',items:[item(milk,'0.5')]},201);
  await api(base,{warehouseId:other,reason:'staff_meal',items:[item(cups,'1')]},201);
  assert.deepEqual(await stocks(other),[0.5,2]);
  assert.deepEqual(new Set((await get(other)).map(x=>x.reason)),new Set(['spill','expired','staff_meal']));
  assert.deepEqual(await stocks(warehouse),[4.875,2]);
  assert.deepEqual(await snapshot(),finance);
});
