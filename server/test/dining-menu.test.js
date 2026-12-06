'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('dining: size SKU, required picks, topping charges and each split recipe',async(t)=>{
  const app=await bootWorkflowApp();t.after(()=>app.close());
  const reg=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({email:'dining-menu-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:'Nhà hàng QA'})});
  assert.equal(reg.status,201,await reg.clone().text());
  const jar=Object.fromEntries(reg.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
  const h={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
  const s=(await (await fetch(app.origin+'/api/auth/me',{headers:h})).json()).stores[0].id;
  async function api(route,b,exp=200,key=randomUUID()){
    const r=await fetch(app.origin+'/api/stores/'+s+route,{method:b?(/^\/dining\/(recipes|menu)\//.test(route)?'PUT':'POST'):'GET',headers:{...h,'idempotency-key':key},body:b?JSON.stringify(b):undefined});
    const j=await r.json();if(exp!==null)assert.equal(r.status,exp,JSON.stringify(j));return {status:r.status,j};
  }
  const get=async()=> (await api('/dining')).j;
  const live=async sid=>(await get()).services.find(x=>x.id===sid);
  const warehouse=(await api('/warehouses')).j.warehouses[0].id;
  async function prod(sku,name,unit,inventoryTracked,salePriceVnd=10000){
    return (await api('/products',{sku,name,unit,inventoryTracked,salePriceVnd,costVnd:1000})).j.product;
  }
  const base=await prod('MILKTEA','Trà sữa','ly',false,30000);
  const large=await prod('MILKTEA-L','Trà sữa L','ly',false,40000);
  const pearl=await prod('ADD-PEARL','Trân châu','phần',false,7000);
  const jelly=await prod('ADD-JELLY','Thạch','phần',false,5000);
  const corn=await prod('ADD-CORN','Bắp','phần',false,6000);
  const milk=await prod('RAW-MILK','NL Sữa','lít',true);
  const pearls=await prod('RAW-PEARL','NL Trân châu','kg',true);
  const jellies=await prod('RAW-JELLY','NL Thạch','kg',true);
  for(const [p,q] of [[milk,1],[pearls,0.2],[jellies,0.2]]){
    await api('/purchases',{warehouseId:warehouse,supplierName:'QA',items:[{productId:p.id,quantity:q,unitCostVnd:1000}],amountPaidVnd:0,method:'bank_transfer'},201);
  }
  for(const [p,i,q] of [[base,milk,'0.125'],[large,milk,'0.200'],[pearl,pearls,'0.035'],[jelly,jellies,'0.025']]){
    await api('/dining/recipes/'+p.id,{version:0,components:[{productId:i.id,quantity:q}]});
  }
  await api('/cash-register/open',{openingFloatVnd:100000},201);
  const group=(name,kind,min,max,choices)=>({name,kind,min,max,choices:choices.map(([label,product])=>({label,productId:product?.id||null}))});
  const groups=[
    group('Kích cỡ','size',1,1,[['M',base],['L',large]]),
    group('Đường','single',1,1,[['Ít đường'],['Vừa']]),
    group('Đá','single',1,1,[['Không đá'],['Bình thường']]),
    group('Topping','multiple',0,2,[['Trân châu',pearl],['Thạch',jelly],['Bắp',corn]]),
  ];
  const menuUrl='/dining/menu/'+base.id;
  await api(menuUrl,{version:0,groups:[...groups,groups[0]]},400);
  const menu=(await api(menuUrl,{version:0,groups})).j.menu;
  const nested=(await api('/dining/menu/'+large.id,{version:0,groups:[groups[1]]},409)).j;
  assert.equal(nested.error.code,'dining_menu_nested');
  const ids=menu.groups.map(g=>g.choices.map(x=>x.id));
  const direct={warehouseId:warehouse,items:[{productId:base.id,quantity:1}],tenders:[{method:'cash',amountReceivedVnd:'30000'}]};
  assert.equal((await api('/sales',direct,409)).j.error.code,'dining_menu_requires_table');
  const table=(await api('/dining/tables',{area:'QA',label:'T1',capacity:4},201)).j.table;
  const sid=(await api('/dining/services',{tableId:table.id,partySize:2},201)).j.service.id;
  const endpoint='/dining/services/'+sid+'/lines';
  const input={submissionId:randomUUID(),productId:base.id,quantity:2,station:'bar'};
  const chosen=[ids[0][1],ids[1][0],ids[2][0],...ids[3].slice(0,2)];
  const req={...input,menuSelection:{version:1,choices:chosen}};
  await api(endpoint,input,409);
  for(const choices of [[ids[0][1],ids[1][0]], [...chosen,ids[3][2]], [...chosen,ids[0][0]], [...chosen,chosen[0]]]){
    await api(endpoint,{...req,menuSelection:{version:1,choices}},400);
  }
  const first=(await api(endpoint,req,201)).j.line.id;
  assert.equal((await api(endpoint,{...req,menuSelection:{version:1,choices:[...chosen].reverse()}})).j.line.id,first);
  const another=(await api(endpoint,{...input,quantity:1,submissionId:randomUUID(),
    menuSelection:{version:1,choices:[ids[0][0],ids[1][1],ids[2][1]]}},201)).j.line.id;

  const edited=(await api(menuUrl,{version:1,groups:[groups[0],{...groups[1],name:'Mức đường'},...groups.slice(2)]})).j.menu;
  assert.equal(edited.version,2);
  await api(endpoint,{...req,submissionId:randomUUID()},409);
  // A previously accepted request is safe to retry after a menu edit.
  assert.equal((await api(endpoint,req)).j.line.id,first);
  const state=await get();
  const stored=state.lines.find(x=>x.id===first);
  assert.equal(stored.product_id,large.id);assert.equal(stored.unit_total_vnd,'52000');
  assert.deepEqual(stored.menu_detail.map(x=>x.group),['Kích cỡ','Đường','Đá','Topping']);
  assert.deepEqual(new Set(stored.add_on_ids),new Set([pearl.id,jelly.id]));
  await api('/dining/services/'+sid+'/send',{});
  for(const id of [first,another])for(const next of ['preparing','ready','served'])
    await api(endpoint+'/'+id+'/status',{state:next});
  const stocks=async()=>{const p=(await api('/products?warehouseId='+warehouse)).j.products;return [milk,pearls,jellies].map(x=>Number(p.find(y=>y.id===x.id).on_hand));};
  assert.deepEqual(await stocks(),[1,0.2,0.2]);
  async function body(alloc,products,amount){
    return {warehouseId:warehouse,diningServiceId:sid,diningAllocation:{version:(await live(sid)).version,lines:alloc},
      items:products.map(p=>({productId:p.id,quantity:1})),tenders:[{method:'cash',amountReceivedVnd:String(amount)}]};
  }
  const part=[{id:first,quantity:1}];
  const full=await body(part,[large,pearl,jelly],52000);
  const without=await body(part,[large,pearl],47000);
  assert.equal((await api('/sales',without,409)).j.error.code,'dining_mismatch');
  const key=randomUUID(),paid=(await api('/sales',full,201,key)).j;
  assert.equal(paid.order.totalVnd,'52000');assert.equal(paid.diningSettlement.closed,false);
  assert.equal((await api('/sales',full,201,key)).j.order.id,paid.order.id);
  assert.deepEqual(await stocks(),[0.8,0.165,0.175]);
  const remaining=await body([...part,{id:another,quantity:1}],[large,pearl,jelly,base],82000);
  const end=(await api('/sales',remaining,201)).j;
  assert.equal(end.order.totalVnd,'82000');assert.equal(end.diningSettlement.closed,true);
  assert.deepEqual(await stocks(),[0.475,0.13,0.15]);
  assert.equal((await api('/cash-register')).j.session.expectedCashVnd,'234000');
  const fresh=(await api('/dining/services',{tableId:table.id,partySize:2},201)).j.service.id;
  const nextEndpoint='/dining/services/'+fresh+'/lines';
  const newer=edited.groups.map(g=>g.choices.map(x=>x.id));
  const at=note=>({submissionId:randomUUID(),productId:base.id,quantity:1,station:'bar',note});
  const nowFirst=(await api(nextEndpoint,{...at('Ly cho khách A'),menuSelection:{version:2,choices:[newer[0][1],newer[1][0],newer[2][0]]}},201)).j.line.id;
  const nowSecond=(await api(nextEndpoint,{...at('Ly cho khách B'),menuSelection:{version:2,choices:[newer[0][1],newer[1][1],newer[2][1]]}},201)).j.line.id;
  await api('/dining/services/'+fresh+'/send',{});
  assert.equal((await api('/dining/services/'+fresh+'/send',{})).j.sent,0);
  const sent=(await get()).lines.filter(x=>x.service_id===fresh);
  assert.equal(sent.length,2);
  const a=sent.find(x=>x.id===nowFirst),b=sent.find(x=>x.id===nowSecond);
  assert.equal(a.state,'sent');assert.equal(b.state,'sent');assert.equal(a.product_id,b.product_id);
  assert.equal(a.note,'Ly cho khách A');assert.equal(b.note,'Ly cho khách B');
  assert.notDeepEqual(a.menu_detail,b.menu_detail);

  const conn=await app.pool.connect();
  try{
    await conn.query('BEGIN');await conn.query("SELECT set_config('app.store_id',$1,true)",[s]);
    const lines=(await conn.query(`SELECT product_id,unit_price_vnd::text FROM order_lines WHERE store_id=$1 AND order_id=$2`,[s,paid.order.id])).rows;
    assert.deepEqual(new Map(lines.map(x=>[x.product_id,x.unit_price_vnd])),new Map([[large.id,'40000'],[pearl.id,'7000'],[jelly.id,'5000']]));
  }finally{await conn.query('ROLLBACK');conn.release();}
});
