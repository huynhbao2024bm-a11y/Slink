'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('dining: recipe snapshots, exact stock on split, shortage rollback and idempotency',async(t)=>{
  const app=await bootWorkflowApp();t.after(()=>app.close());
  const reg=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({email:'dining-split-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng QA'})});
  assert.equal(reg.status,201,await reg.clone().text());
  const jar=Object.fromEntries(reg.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
  const h={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
  const s=(await (await fetch(app.origin+'/api/auth/me',{headers:h})).json()).stores[0].id;
  async function api(route,b,exp=200,key=randomUUID()){
    const r=await fetch(app.origin+'/api/stores/'+s+route,{method:b?(route.startsWith('/dining/recipes/')?'PUT':'POST'):'GET',headers:{...h,'idempotency-key':key},body:b?JSON.stringify(b):undefined});
    const j=await r.json();if(exp!==null)assert.equal(r.status,exp,JSON.stringify(j));return {status:r.status,j};
  }
  const get=async()=> (await api('/dining')).j;
  const live=async sid=>(await get()).services.find(x=>x.id===sid);
  const warehouse=(await api('/warehouses')).j.warehouses[0].id;
  async function prod(sku,name,unit,inventoryTracked,salePriceVnd=10000){
    return (await api('/products',{sku,name,unit,inventoryTracked,salePriceVnd,costVnd:1000})).j.product;
  }
  const coffee=await prod('CF','Cà phê hạt','kg',true);
  const milk=await prod('MILK','Sữa','lít',true);
  const cup=await prod('CUP','Ly','cái',true);
  const latte=await prod('LATTE','Latte','ly',false,30000);
  const receive=async(pi,qty)=>api('/purchases',{warehouseId:warehouse,supplierName:'QA',items:[{productId:pi.id,quantity:qty,unitCostVnd:1000}],amountPaidVnd:0,method:'bank_transfer'},201);
  await receive(coffee,0.1);await receive(milk,0.25);await receive(cup,5);
  await api('/cash-register/open',{openingFloatVnd:100000},201);
  const stocks=async()=>{const p=(await api('/products?warehouseId='+warehouse)).j.products;return [coffee,milk,cup].map(x=>Number(p.find(y=>y.id===x.id).on_hand));};
  const drawer=async()=>(await api('/cash-register')).j.session.expectedCashVnd;
  const versionUrl='/dining/recipes/'+latte.id;
  let components=[{productId:coffee.id,quantity:'0.018'},{productId:milk.id,quantity:'0.125'},{productId:cup.id,quantity:'1'}];
  await api(versionUrl,{version:0,components:[{productId:milk.id,quantity:'0.0009'}]},400);
  await api(versionUrl,{version:0,components:[...components,components[0]]},400);
  await api(versionUrl,{version:0,components:[{productId:randomUUID(),quantity:'1'}]},400);
  const recipe=(await api(versionUrl,{version:0,components})).j.recipe;
  assert.equal(recipe.version,1);assert.equal(recipe.components.find(x=>x.id===coffee.id).milli,'18');
  const direct={warehouseId:warehouse,items:[{productId:latte.id,quantity:1}],tenders:[{method:'cash',amountReceivedVnd:'30000'}]};
  assert.equal((await api('/sales',direct,409)).j.error.code,'dining_recipe_requires_table');
  const table=(await api('/dining/tables',{area:'QA',label:'C1',capacity:4},201)).j.table;
  const sid=(await api('/dining/services',{tableId:table.id,partySize:2},201)).j.service.id;
  const place=async qty=>(await api('/dining/services/'+sid+'/lines',{submissionId:randomUUID(),productId:latte.id,quantity:qty,station:'bar'},201)).j.line.id;
  const lid=await place(2);
  components=components.map(x=>x.productId===coffee.id?{...x,quantity:'0.020'}:x);
  assert.equal((await api(versionUrl,{version:0,components},409)).j.error.code,'dining_recipe_stale');
  assert.equal((await api(versionUrl,{version:1,components})).j.recipe.version,2);
  const later=await place(1);
  await api('/dining/services/'+sid+'/send',{});
  for(const id of [lid,later])for(const state of ['preparing','ready','served'])await api('/dining/services/'+sid+'/lines/'+id+'/status',{state});
  const lines=(await get()).lines;
  assert.equal(lines.find(x=>x.id===lid).recipe_version,1);
  assert.equal(lines.find(x=>x.id===later).recipe_version,2);
  assert.deepEqual(await stocks(),[0.1,0.25,5]);
  const pay=async selected=>({...direct,items:[{productId:latte.id,quantity:selected.length}],
    diningServiceId:sid,diningAllocation:{version:(await live(sid)).version,lines:selected.map(id=>({id,quantity:1}))},
    tenders:[{method:'cash',amountReceivedVnd:String(30000*selected.length)}]});
  const part=await pay([lid]),keys=[randomUUID(),randomUUID()];
  const won=await Promise.all(keys.map(k=>api('/sales',part,null,k)));
  assert.deepEqual(won.map(x=>x.status).sort(),[201,409]);
  const idx=won.findIndex(x=>x.status===201),first=won[idx].j;
  assert.equal(first.diningSettlement.closed,false);
  assert.equal((await api('/sales',part,201,keys[idx])).j.order.id,first.order.id);
  assert.deepEqual(await stocks(),[0.082,0.125,4]);assert.equal(await drawer(),'130000');
  const remainder=await pay([lid,later]), key=randomUUID();
  const mixed={...remainder,items:[...remainder.items,{productId:milk.id,quantity:1}]};
  assert.equal((await api('/sales',mixed,409)).j.error.code,'dining_mismatch');
  assert.equal((await api('/sales',remainder,409,key)).j.error.code,'insufficient_stock');
  assert.deepEqual(await stocks(),[0.082,0.125,4]);assert.equal(await drawer(),'130000');
  assert.equal((await live(sid)).version,remainder.diningAllocation.version);
  assert.equal((await get()).settlements.length,1);
  await receive(milk,0.125);
  const end=(await api('/sales',remainder,201,key)).j;
  assert.equal(end.diningSettlement.closed,true);assert.equal(end.order.totalVnd,'60000');
  assert.deepEqual(await stocks(),[0.044,0,2]);assert.equal(await drawer(),'190000');
  const c=await app.pool.connect();
  try{
    await c.query('BEGIN');await c.query("SELECT set_config('app.store_id',$1,true)",[s]);
    const rows=(await c.query(`SELECT source_id,product_id,source_type,quantity_delta::text AS delta FROM inventory_movements
      WHERE store_id=$1 AND source_id=ANY($2::uuid[])`,[s,[first.order.id,end.order.id]])).rows;
    assert.equal(rows.length,6);assert.ok(rows.every(x=>x.source_type==='dining_recipe_order'));
    assert.equal(rows.find(x=>x.source_id===end.order.id&&x.product_id===coffee.id).delta,'-0.038');
    assert.equal(rows.find(x=>x.source_id===end.order.id&&x.product_id===milk.id).delta,'-0.250');
  }finally{await c.query('ROLLBACK');c.release();}
});
