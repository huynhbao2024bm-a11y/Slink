'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('dining: merge keeps tickets; paid portions post once and leave unfinished meals open',async(t)=>{
  const app=await bootWorkflowApp();t.after(()=>app.close());
  const reg=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({email:'dining-split-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng QA'})});
  assert.equal(reg.status,201,await reg.clone().text());
  const jar=Object.fromEntries(reg.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
  const h={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
  const s=(await (await fetch(app.origin+'/api/auth/me',{headers:h})).json()).stores[0].id;
  async function api(route,b,exp=200,key=randomUUID()){
    const r=await fetch(app.origin+'/api/stores/'+s+route,{method:b?'POST':'GET',headers:{...h,'idempotency-key':key},body:b?JSON.stringify(b):undefined});
    const j=await r.json();if(exp!==null)assert.equal(r.status,exp,JSON.stringify(j));return {status:r.status,j};
  }
  const get=async()=> (await api('/dining')).j;
  const live=async sid=>(await get()).services.find(x=>x.id===sid);
  const warehouse=(await api('/warehouses')).j.warehouses[0].id;
  async function prod(sku,name,salePriceVnd){
    return (await api('/products',{sku,name,salePriceVnd,costVnd:10000,category:'Nhà hàng',unit:'phần',inventoryTracked:true})).j.product;
  }
  const tea=await prod('TEA-4','Trà',30000), food=await prod('FOOD-4','Món nóng',40000);
  await api('/purchases',{warehouseId:warehouse,supplierName:'QA',items:[
    {productId:tea.id,quantity:8,unitCostVnd:10000},{productId:food.id,quantity:8,unitCostVnd:10000}],amountPaidVnd:160000,method:'bank_transfer'},201);
  await api('/cash-register/open',{openingFloatVnd:100000},201);
  const stocks=async()=>{const p=(await api('/products?warehouseId='+warehouse)).j.products;return [tea,food].map(x=>Number(p.find(y=>y.id===x.id).on_hand));};
  const table=async label=>(await api('/dining/tables',{area:'Tầng 1',label,capacity:6},201)).j.table;
  const a=await table('A1'),b=await table('A2'),c=await table('A3');
  const open=async(tableId,partySize)=>(await api('/dining/services',{tableId,partySize},201)).j.service.id;
  const one=await open(a.id,2),two=await open(b.id,1);
  const place=async(sid,product,quantity,station)=>(await api('/dining/services/'+sid+'/lines',
    {submissionId:randomUUID(),productId:product.id,quantity,station},201)).j.line.id;
  const tId=await place(one,tea,3,'bar'), fId=await place(two,food,2,'kitchen');
  for(const sid of [one,two])await api('/dining/services/'+sid+'/send',{});
  const merge={sourceVersion:(await live(one)).version,targetServiceId:two,targetVersion:(await live(two)).version};
  await api('/dining/services/'+one+'/merge',{...merge,sourceVersion:merge.sourceVersion-1},409);
  await api('/dining/services/'+one+'/merge',merge);
  assert.equal((await live(one)).merged_into_id,two);assert.equal((await live(two)).party_size,3);
  const afterMerge=(await get()).lines.filter(x=>[tId,fId].includes(x.id));
  assert.deepEqual(afterMerge.map(x=>x.state),['sent','sent']);
  assert.ok(afterMerge.every(x=>x.service_id===two));
  assert.equal(afterMerge.find(x=>x.id===tId).original_service_id,one);
  assert.equal((await api('/dining/services/'+two+'/send',{})).j.sent,0);
  async function serve(sid,lid){for(const state of ['preparing','ready','served'])await api('/dining/services/'+sid+'/lines/'+lid+'/status',{state});}
  await serve(two,tId);
  const version=(await live(two)).version;
  const purchase=(v,selected,items,method,amount)=>({warehouseId:warehouse,diningServiceId:two,
    diningAllocation:{version:v,lines:selected},items,tenders:[{method,amountReceivedVnd:String(amount)}]});
  await api('/sales',purchase(version,[{id:fId,quantity:1}],[{productId:food.id,quantity:1}],'cash',40000),409);
  await api('/sales',purchase(version,[{id:tId,quantity:1}],[{productId:tea.id,quantity:2}],'cash',60000),409);
  const payOne=purchase(version,[{id:tId,quantity:1}],[{productId:tea.id,quantity:1}],'cash',30000);
  const keys=[randomUUID(),randomUUID()];
  const bought=await Promise.all(keys.map(key=>api('/sales',payOne,null,key)));
  assert.deepEqual(bought.map(x=>x.status).sort(),[201,409]);
  const ix=bought.findIndex(x=>x.status===201), sold=bought[ix].j;
  assert.equal(sold.order.totalVnd,'30000');assert.equal(sold.diningSettlement.closed,false);
  const again=(await api('/sales',payOne,201,keys[ix])).j;
  assert.equal(again.order.id,sold.order.id);
  const mid=await get();
  assert.equal(mid.lines.find(x=>x.id===tId).paid_quantity,1);
  assert.equal(mid.lines.find(x=>x.id===fId).state,'sent');
  assert.deepEqual(await stocks(),[7,8]);
  assert.equal((await live(two)).state,'open');
  await api('/dining/services/'+two+'/lines/'+tId+'/status',{state:'cancelled',reason:'Không hủy phần đã bán'},409);
  const three=await open(c.id,1);
  await api('/dining/services/'+two+'/merge',{sourceVersion:(await live(two)).version,targetServiceId:three,targetVersion:(await live(three)).version},409);
  await serve(two,fId);
  const rest=purchase((await live(two)).version,[{id:tId,quantity:2},{id:fId,quantity:2}],
    [{productId:tea.id,quantity:2},{productId:food.id,quantity:2}],'bank_transfer',140000);
  const last=(await api('/sales',rest,201)).j;
  assert.equal(last.order.totalVnd,'140000');
  assert.equal(last.diningSettlement.closed,true);
  assert.deepEqual(await stocks(),[5,6]);
  const history=(await get()).settlements;
  assert.equal(history.filter(x=>x.service_id===two).length,2);
  assert.deepEqual(history.find(x=>x.order_id===sold.order.id).lines.map(x=>x.quantity),[1]);
  assert.deepEqual(history.find(x=>x.order_id===last.order.id).lines.map(x=>x.quantity),[2,2]);
  const cash=(await api('/cash-register')).j.session;
  assert.equal(cash.expectedCashVnd,'130000');
  await open(b.id,1); // all bills paid, table can reopen

  // A paid portion plus a later canceled unpaid line can close without posting extra money or stock.
  const lastTea=await place(three,tea,1,'bar');
  const canceledFood=await place(three,food,1,'kitchen');
  await api('/dining/services/'+three+'/send',{});
  await serve(three,lastTea);
  const oneMore={...payOne,diningServiceId:three,diningAllocation:{version:(await live(three)).version,lines:[{id:lastTea,quantity:1}]}};
  assert.equal((await api('/sales',oneMore,201)).j.diningSettlement.closed,false);
  await api('/dining/services/'+three+'/lines/'+canceledFood+'/status',{state:'cancelled',reason:'Khách bỏ món chưa thu'});
  await api('/dining/services/'+three+'/close-paid',{version:(await live(three)).version});
  assert.equal((await live(three)).state,'closed');
  assert.equal((await get()).settlements.filter(x=>x.service_id===three).length,1);
  assert.deepEqual(await stocks(),[4,6]);
});
