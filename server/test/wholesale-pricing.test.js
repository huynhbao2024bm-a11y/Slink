'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const {bootWorkflowApp}=require('../../e2e/workflow-test-runtime');

test('wholesale: customer-group tiers, MOQ, pack multiples and frozen prices across partial deliveries',async(t)=>{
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
 await api('/purchases',{warehouseId:w,supplierName:'NCC QA',items:[{productId:p,quantity:120,unitCostVnd:6000}],amountPaidVnd:720000,method:'bank_transfer'},201);
 const other=(await api('/customers',{name:'Khách sỉ QA',customerType:'wholesale'},201)).customer;
 const rr=(rates)=>({minimum:10,multiple:10,tiers:[10,50,100].map((n,i)=>({from:n,unitVnd:rates[i]}))});
 const ratePath='/wholesale/pricing/'+p;
 const put=(body,expect=200,opts={})=>api(ratePath,body,expect,{...opts,method:'PUT'});
 await put({customerType:'agency',version:0,rule:{...rr([13000,11000,10000]),minimum:11}},400);
 await put({customerType:'agency',version:0,rule:rr([13000,13500,10000])},400);
 await put({customerType:'agency',version:0,rule:rr([13000,11000,10000])});
 await put({customerType:'wholesale',version:0,rule:null},409);
 const saved=await put({customerType:'wholesale',version:1,rule:{minimum:5,multiple:5,tiers:[{from:5,unitVnd:14500},{from:50,unitVnd:12000}]}});
 assert.equal(saved.policy.version,2);
 await api(ratePath,undefined,403,{who:b,store:a.store});
 const price=(quantity,customerId=customer.id,expected=200)=>api('/wholesale/quote-pricing',{customerId,warehouseId:w,items:[{productId:p,quantity}]},expected);
 for(const [n,unitVnd,from] of [[10,'13000',10],[50,'11000',50],[90,'11000',50],[100,'10000',100]]){
   const result=(await price(n)).lines[0].pricing;
   assert.equal(result.unitVnd,unitVnd);assert.equal(result.from,from);assert.equal(result.policyVersion,2);
 }
 assert.equal((await price(9,customer.id,409)).error.code,'wholesale_below_minimum');
 assert.equal((await price(55,customer.id,409)).error.code,'wholesale_pack_multiple');
 assert.equal((await price(50,other.id)).lines[0].pricing.unitVnd,'12000');
 const issue={warehouseId:w,customerId:customer.id,validUntil:(await view()).today,reference:'GIA-1',submissionId:randomUUID(),
   items:[{productId:p,quantity:100,unitVnd:10000,expectedPolicyVersion:2}]};
 const issueApi='/wholesale/quotes';
 const wrong=(qty,unitVnd)=>({...issue,items:[{productId:p,quantity:qty,unitVnd,expectedPolicyVersion:2}]});
 assert.equal((await api(issueApi,wrong(9,10000),409)).error.code,'wholesale_below_minimum');
 assert.equal((await api(issueApi,wrong(55,11000),409)).error.code,'wholesale_pack_multiple');
 assert.equal((await api(issueApi,wrong(100,1),409)).error.code,'wholesale_quote_reprice');
 const quote=(await api(issueApi,issue,201)).quote;
 assert.deepEqual(await stock(),[120,0]);
 const initial=(await view()).quotes.find(x=>x.id===quote.id);
 assert.deepEqual(initial.lines[0].pricing_snapshot,{mode:'tier',customerType:'agency',policyVersion:2,minimum:10,multiple:10,from:100,unitVnd:'10000'});
 const newRule={minimum:20,multiple:20,tiers:[{from:20,unitVnd:16000},{from:100,unitVnd:14000}]};
 await put({customerType:'agency',version:2,rule:newRule});
 assert.equal((await price(100)).lines[0].pricing.unitVnd,'14000');
 assert.equal((await api(issueApi,issue)).quote.id,quote.id);
 assert.equal((await api(issueApi,{...issue,reference:'GIA-2',submissionId:randomUUID()},409)).error.code,'wholesale_quote_reprice');
 const order=(await api('/wholesale/quotes/'+quote.id+'/convert',{},201)).order;
 assert.deepEqual(await stock(),[120,100]);
 const ship=(reference,quantity)=>api('/sales',{warehouseId:w,customerId:customer.id,wholesaleShipment:{orderId:order.id,reference},items:[{productId:p,quantity}],tenders:[]},201);
 const one=await ship('B1',17),two=await ship('B2',83);
 assert.equal(one.order.totalVnd,'170000');assert.equal(two.order.totalVnd,'830000');
 assert.equal(two.wholesaleDelivery.status,'delivered');
 assert.deepEqual(await stock(),[20,0]);
 assert.equal((await debt()).balanceVnd,'1000000');
 const invite=await api('/staff/invitations',{email:'manager-price-'+randomUUID()+'@example.com',role:'manager'},201);
 const token=new URLSearchParams(new URL(invite.developmentInviteUrl).hash.slice(1)).get('invite');
 const staff=await fetch(app.origin+'/api/invitations/'+token+'/register',{method:'POST',headers:{origin:app.origin,'content-type':'application/json'},
   body:JSON.stringify({displayName:'Quản lý QA',password:'Password12345!'})});
 assert.equal(staff.status,201,await staff.clone().text());
 const staffCookies=Object.fromEntries(staff.headers.getSetCookie().map(x=>x.split(';')[0].split(/=(.*)/s).slice(0,2)));
 const mgr={store:a.store,heads:{...a.heads,cookie:Object.entries(staffCookies).map(x=>x.join('=')).join('; '),'x-csrf-token':staffCookies.slink_csrf}};
 await put({customerType:'agency',version:3,rule:null},403,{who:mgr});
 const mgrPrices=await api('/wholesale/quote-pricing',{customerId:customer.id,warehouseId:w,items:[{productId:p,quantity:100}]},200,{who:mgr});
 assert.equal(mgrPrices.lines[0].pricing.unitVnd,'14000');
 const retail=await api('/sales',{warehouseId:w,items:[{productId:p,quantity:1}],tenders:[{method:'bank_transfer',amountReceivedVnd:'15000'}]},201);
 assert.equal(retail.order.totalVnd,'15000');
 assert.deepEqual(await stock(),[19,0]);
 await put({customerType:'agency',version:3,rule:null});
 assert.equal((await price(1)).lines[0].pricing.mode,'manual');
 assert.equal((await price(50,other.id)).lines[0].pricing.unitVnd,'12000');
 assert.equal((await api(issueApi,{...issue,submissionId:randomUUID(),reference:'REMOVED'},409)).error.code,'wholesale_quote_reprice');
});
