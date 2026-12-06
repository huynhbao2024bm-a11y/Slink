'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('wholesale: quote freezes price; each received shipment reserves, releases and posts only its own stock and debt',async(t)=>{
 const app=await bootWorkflowApp();t.after(()=>app.close());
 async function owner(name){
   const r=await fetch(app.origin+'/api/auth/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
    body:JSON.stringify({email:'ws-'+randomUUID()+'@example.com',password:'Password12345!',displayName:'Chủ QA',storeName:name})});
   assert.equal(r.status,201,await r.clone().text());
   const jar=Object.fromEntries(r.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
   const heads={origin:app.origin,cookie:Object.entries(jar).map(x=>x.join('=')).join('; '),'x-csrf-token':jar.slink_csrf,'content-type':'application/json'};
   const who=await (await fetch(app.origin+'/api/auth/me',{headers:heads})).json();
   return {heads,store:who.stores[0].id};
 }
 const a=await owner('Bán sỉ A'),b=await owner('Bán sỉ B');
 async function api(path,body,expect=200,opts={}){
   const who=opts.who||a;
   const r=await fetch(app.origin+'/api/stores/'+(opts.store||who.store)+path,{method:opts.method||(body?'POST':'GET'),
     headers:{...who.heads,'idempotency-key':opts.key||randomUUID()},body:body===undefined?undefined:JSON.stringify(body)});
   const j=await r.json();if(expect!==null)assert.equal(r.status,expect,JSON.stringify(j));
   return {status:r.status,...j};
 }
 await api('/wholesale',undefined,403,{who:b,store:a.store});
 const customer=(await api('/customers',{name:'Đại lý QA',customerType:'agency'},201)).customer;
 const w=(await api('/warehouses')).warehouses[0].id;
 const product=(await api('/products',{name:'Chai QA',sku:'WS-ONE',category:'Hàng',unit:'chai',salePriceVnd:15000,costVnd:6000,lowStockThreshold:0,inventoryTracked:true})).product;
 const p=product.id;
 const view=()=>api('/wholesale');
 const debt=()=>api('/customers/'+customer.id+'/debts');
 async function stock(){
  const v=(await api('/products?warehouseId='+w)).products.find(x=>x.id===p);
  return [Number(v.on_hand),Number(v.reserved)];
 }
 await api('/purchases',{warehouseId:w,supplierName:'NCC QA',items:[{productId:p,quantity:8,unitCostVnd:6000}],amountPaidVnd:48000,method:'bank_transfer'},201);
 const reference='BG-0001',day=(await view()).today;
 const quoteBody={customerId:customer.id,warehouseId:w,reference,validUntil:day,submissionId:randomUUID(),
  items:[{productId:p,quantity:5,unitVnd:12000}]};
 const quote=(await api('/wholesale/quotes',quoteBody,201)).quote;
 assert.equal((await api('/wholesale/quotes',quoteBody)).quote.id,quote.id);
 await api('/wholesale/quotes',{...quoteBody,reference:'OTHER'},409);
 assert.deepEqual(await stock(),[8,0]);
 assert.equal((await debt()).balanceVnd,'0');
 let other=await api('/wholesale/quotes',{...quoteBody,submissionId:randomUUID(),reference:'BG-2',items:[{productId:p,quantity:4,unitVnd:12000}]},201);
 const conversion='/wholesale/quotes/'+quote.id+'/convert';
 const converted=await Promise.all([api(conversion,{},null),api(conversion,{},null)]);
 assert.deepEqual(converted.map(x=>x.status).sort(),[200,201]);
 assert.equal(converted[0].order.id,converted[1].order.id);
 const woid=converted[0].order.id;
 await api('/wholesale/quotes/'+other.quote.id+'/convert',{},409);
 assert.deepEqual(await stock(),[8,5]);
 assert.equal((await debt()).balanceVnd,'0');
 await api('/sales',{warehouseId:w,customerId:customer.id,items:[{productId:p,quantity:4}],tenders:[]},409);
 const ship=(reference,quantity)=>({warehouseId:w,customerId:customer.id,wholesaleShipment:{orderId:woid,reference},
    items:[{productId:p,quantity}],tenders:[]});
 await api('/sales',ship('XM',6),409);
 await api('/sales',ship('FRACTION',1.5),409);
 assert.deepEqual(await stock(),[8,5]);
 const keys=[randomUUID(),randomUUID()];
 const races=await Promise.all(keys.map(key=>api('/sales',ship('PG-1',3),null,{key})));
 assert.deepEqual(races.map(x=>x.status).sort(),[201,409]);
 const first=races.find(x=>x.status===201);
 assert.equal(first.order.totalVnd,'36000');
 assert.equal(first.order.dueVnd,'36000');
 assert.equal(first.wholesaleDelivery.status,'partial');
 assert.equal((await api('/sales',ship('PG-1',3),201,{key:keys[races.findIndex(x=>x.status===201)]})).order.id,first.order.id);
 assert.deepEqual(await stock(),[5,2]);
 assert.equal((await debt()).balanceVnd,'36000');
 const second=await api('/sales',ship('PG-2',2),201);
 assert.equal(second.order.totalVnd,'24000');
 assert.equal(second.wholesaleDelivery.status,'delivered');
 assert.deepEqual(await stock(),[3,0]);
 assert.equal((await debt()).balanceVnd,'60000');
 await api('/sales',ship('PG-3',1),409);
 const collectKey=randomUUID();
 const collection={amountVnd:'20000',method:'bank_transfer',note:'Đối chiếu QA'};
 const paid=await api('/orders/'+first.order.id+'/payments',collection,201,{key:collectKey});
 assert.equal((await api('/orders/'+first.order.id+'/payments',collection,201,{key:collectKey})).payment.id,paid.payment.id);
 assert.equal((await debt()).balanceVnd,'40000');
 assert.deepEqual(await stock(),[3,0]);
 const after=(await view()).quotes.find(q=>q.id===quote.id);
 assert.deepEqual(after.deliveries.map(d=>[d.reference,d.lines[0].quantity,d.due_vnd]),[['PG-1',3,'16000'],['PG-2',2,'24000']]);
 const secondQuote=(await api('/wholesale/quotes',{...quoteBody,submissionId:randomUUID(),reference:'BG-3',items:[{productId:p,quantity:2,unitVnd:12000}]},201)).quote;
 const partial=(await api('/wholesale/quotes/'+secondQuote.id+'/convert',{},201)).order;
 await api('/sales',{...ship('PG-PARTIAL',1),wholesaleShipment:{orderId:partial.id,reference:'PG-PARTIAL'}},201);
 assert.deepEqual(await stock(),[2,1]);
 await api('/wholesale/orders/'+partial.id+'/cancel-remainder',{reason:'Khách xác nhận không lấy phần còn lại'});
 assert.deepEqual(await stock(),[2,0]);
 assert.equal((await debt()).balanceVnd,'52000');
 const {quote:pending}=await api('/wholesale/quotes',{...quoteBody,submissionId:randomUUID(),reference:'BG-R1'},201);
 const proposal={...quoteBody,submissionId:randomUUID(),reference:'BG-R2',previousQuoteId:pending.id,
   items:[{productId:p,quantity:1,unitVnd:11000}]};
 const revised=await api('/wholesale/quotes',proposal,201);
 assert.equal(revised.quote.previous_quote_id,pending.id);
 assert.equal((await api('/wholesale/quotes',proposal)).quote.id,revised.quote.id);
 await api('/wholesale/quotes/'+pending.id+'/convert',{},409);
 assert.equal((await view()).quotes.find(q=>q.id===pending.id).state,'superseded');
 assert.deepEqual(await stock(),[2,0]);

});
