'use strict';
// Only loopback GHN and scripted SIK. The optional native DB must be a local acceptance database.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {buildServer} = require('../server');
const {openPGliteRuntime} = require('../server/pglite-runtime');
const {renderIntegrationSettingsSection} = require('../client/ui/integrations-ui');
const {summarizeCredentialStatus} = require('../server/providers/credentials');

function nativeAcceptancePool() {
  const db = process.env.SLINK_ACCEPTANCE_DATABASE || '';
  const target = new URL(process.env.APP_DATABASE_URL || '');
  if (process.env.NODE_ENV !== 'test' || !/^slink_accept_[a-f0-9]{12}$/.test(db)
      || !['postgres:', 'postgresql:'].includes(target.protocol) || target.hostname !== '127.0.0.1'
      || target.port !== '5433' || target.username !== 'slink_app' || target.pathname !== '/' + db
      || target.search || target.hash) {
    throw new Error('Native acceptance requires an isolated local slink_accept database on port 5433.');
  }
  return new (require('pg').Pool)({
    host: '127.0.0.1', port: 5433, user: 'slink_app', password: decodeURIComponent(target.password),
    database: db, connectionTimeoutMillis: 5000, statement_timeout: 15000,
  });
}

async function run() {
  const dataDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-acceptance-'));
  const calls = [];
  const provider = http.createServer(async (req,res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw || '{}');
    calls.push({url:req.url, payload});
    const data = req.url.endsWith('/create')
      ? {order_code:'EXAMPLE001', total_fee:19000}
      : {total_fee:19000};
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({code:200,data}));
  });
  await new Promise(resolve=>provider.listen(0, '127.0.0.1', resolve));
  let app, runtime, turn;
  const results = [];
  function check(name, pass, evidence) {
    results.push({name,pass,evidence});
  }
  try {
    const mock = 'http://127.0.0.1:' + provider.address().port;
    runtime = process.argv.includes('--native') ? {pool: nativeAcceptancePool()}
      : await openPGliteRuntime({dataDirectory,migrationsDirectory:path.resolve(__dirname,'../server/migrations')});
    const env = {
      NODE_ENV:'test',DEMO_DISABLE_EMAIL_VERIFICATION:'true',DISABLE_CAPTCHA_FOR_TESTS:'true',
      ALLOW_SHARED_HOST_INTEGRATIONS:'true',GHN_SANDBOX:'true',GHN_ENDPOINT:mock,
      GHN_SHOP_ID:'1111111',GHN_TOKEN:randomUUID(),GHN_WEBHOOK_SECRET:randomUUID()
    };
    const aiClient = {async generateChatTurn({messages}) {
      const toolCalls = messages.at(-1).role === 'user' && turn ? [turn] : [];
      turn = null;
      return {text:toolCalls.length?'':'Kiểm tra đề nghị',toolCalls,modelUsed:'fixture',providerUsed:'fixture'};
    }};
    app = await buildServer({pool:runtime.pool,logger:false,env,aiClient});
    const headers = {origin:'http://127.0.0.1:3000'};
    let root = '';
    const request = (url,data,key=randomUUID(),extra={})=>app.inject({
      method:data?'POST':'GET',url:url.startsWith('/api/')?url:root+url,
      headers:{...headers,'idempotency-key':key,...extra},payload:data
    });
    async function ok(url,data,key) {
      const r = await request(url,data,key);
      assert.ok(r.statusCode < 300, url+' HTTP '+r.statusCode+' '+r.json().error?.code);
      return r.json();
    }
    const reg = await request('/api/auth/register',{email:randomUUID()+'@example.com',password:randomUUID()+'Az1!',displayName:'QA',storeName:'Kho thử'});
    assert.equal(reg.statusCode,201);
    const jar = reg.headers['set-cookie'].map(s=>s.split(';')[0]);
    headers.cookie = jar.join('; ');
    headers['x-csrf-token'] = jar.find(s=>s.startsWith('slink_csrf=')).split('=')[1];
    const me = await ok('/api/auth/me');
    const storeId = me.stores[0].id;
    root = '/api/stores/'+storeId;
    const one = sql => require('../server/db').withStore(runtime.pool, me.user.id, storeId,
      async client => (await client.query(sql,[storeId])).rows[0]);
    const creds = summarizeCredentialStatus({GHN_SANDBOX:'true'});
    const html = renderIntegrationSettingsSection({data:{settings:{shippingProvider:'ghn'},credentials:creds},canEdit:true});
    const select = html.split("id='int-ghn-environment'")[1]?.split('</select>')[0];
    check('GHN keeps sandbox when settings reopen',/value='true' selected/.test(select),select?.match(/value='(\w+)' selected/)?.[1]);

    const customerId = (await ok('/customers',{name:'Người mua thử'})).customer.id;
    const productId = (await ok('/products',{sku:'QA-01',name:'Giấy',salePriceVnd:2000,costVnd:1000,unit:'tờ',lowStockThreshold:2,inventoryTracked:true})).product.id;
    const stock = async()=> (await ok('/inventory')).products.find(p=>p.id===productId);
    await ok('/stock-adjustments/bulk',{reason:'Tồn đầu kỳ',items:[{productId,count:'100',expectedInventoryVersion:Number((await stock()).inventory_version),sourceLine:2}]});
    const sell = {customerId,items:[{productId,quantity:5}],tenders:[],method:'cash',amountReceivedVnd:0};
    const key = randomUUID();
    const order = (await ok('/sales',sell,key)).order;
    const retry = (await ok('/sales',sell,key)).order;
    check('POS sale and retry',order.id===retry.id && Number((await stock()).on_hand)===95,Number((await stock()).on_hand));
    const ship = {provider:'ghn',receiverName:'Khách thử',receiverPhone:'0000000000',address:'Số 1 Đường Thử',codAmountVnd:10000,weightGram:400};
    const route = '/orders/'+order.id+'/shipping';
    const preview = await request(route+'/preview',ship);
    const sent = calls.at(-1)?.payload;
    check('Incomplete destination requires clarification',preview.statusCode>=400 || !sent?.to_province_name, {http:preview.statusCode,province:sent?.to_province_name});
    const full = {...ship,address:'Số 1 đường Thử, Phường Thử, Quận Thử, Hà Nội'};
    const priced = await ok(route+'/preview',full);
    const source = calls.at(-1).payload;
    check('No invented sender phone or pickup address', !source.from_phone && !source.from_address,{phoneFilled:!!source.from_phone,addressFilled:!!source.from_address});
    check('Preview fee',Number(priced.feeVnd)===19000,priced.feeVnd);
    const callsBefore = calls.length;
    const create = await request(route,{...full,codAmountVnd:50000});
    check('Confirm excessive COD before sending',create.statusCode===409 && calls.length===callsBefore,{http:create.statusCode,total:order.totalVnd,requests:calls.length-callsBefore});
    if(create.statusCode>=400) await ok(route,full);
    const creations = () => calls.filter(c => c.url.endsWith('/create')).length;
    const beforeRetry = creations();
    const retryShipping = await request(route,create.statusCode >= 400 ? full : {...full,codAmountVnd:50000});
    check('Saved tracking number prevents another carrier request',
      beforeRetry===1 && creations()===beforeRetry && [200,409].includes(retryShipping.statusCode),
      {http:retryShipping.statusCode,carrierRequests:creations()});
    const callback = (Status,Time,Fee)=>request('/api/webhooks/shipping/ghn/'+storeId,
      {OrderCode:'EXAMPLE001',ShopID:1111111,Status,Time,Type:'Switch_status',TotalFee:Fee.MainService,Fee},
      randomUUID(),{'x-ghn-webhook-secret':env.GHN_WEBHOOK_SECRET});
    const event = ()=>one('SELECT shipping_status,shipping_fee_vnd FROM orders WHERE store_id=$1');
    const delivered = await callback('delivered','2026-12-19T05:00:00Z',{MainService:22000});
    assert.equal(delivered.statusCode,200);
    const replay = await callback('delivered','2026-12-19T05:00:00Z',{MainService:22000});
    check('GHN repeated delivery event',replay.json().status==='duplicate' && (await event()).shipping_status==='delivered',replay.json().status);
    const settledEvent = await event();
    check('Fee on delivery replaces estimated fee',Number(settledEvent.shipping_fee_vnd)===22000,settledEvent.shipping_fee_vnd);
    const paid = await one('SELECT count(*)::int n FROM payments WHERE store_id=$1');
    check('Delivery is not bank settlement',paid.n===0,paid.n);
    await callback('delivering','2026-12-19T04:00:00Z',{MainService:19000});
    const afterLate = await event();
    check('Late status never reverses delivery or fee',afterLate.shipping_status==='delivered' &&
      Number(afterLate.shipping_fee_vnd)===22000,afterLate);

    const propose = async (name,args)=>{
      turn={id:randomUUID(),name,args:{productId,...args}};
      const chat=await ok('/sik/chat',{message:'Thực hiện nghiệp vụ theo yêu cầu'});
      assert.ok(chat.pendingActions?.[0],name+' missing');
      return '/sik/actions/'+chat.pendingActions[0].id;
    };
    const proposal = await propose('propose_receive_stock',{quantity:10,note:'Nhập từ nhà cung cấp'});
    check('SIK draft leaves stock intact',Number((await stock()).on_hand)===95,(await stock()).on_hand);
    await ok(proposal+'/confirm',{});
    const dup = await ok(proposal+'/confirm',{});
    check('SIK duplicate confirmation',dup.alreadyConfirmed && Number((await stock()).on_hand)===105,(await stock()).on_hand);
    const receipts = await one('SELECT count(*)::int n FROM purchases WHERE store_id=$1');
    console.log('SIK receive_stock: purchase vouchers',receipts.n);
    await ok(proposal+'/undo',{});
    check('SIK reverse stock',Number((await stock()).on_hand)===95,(await stock()).on_hand);
    const price = async()=>Number((await ok('/products')).products[0].sale_price_vnd);
    const a = await propose('propose_update_price',{newSalePriceVnd:2500});
    const b = await propose('propose_update_price',{newSalePriceVnd:3000});
    await ok(a+'/confirm',{});
    const stale = await request(b+'/confirm',{});
    check('Stale price proposal must be reviewed again',stale.statusCode===409 && await price()===2500,{http:stale.statusCode,price:await price()});
    if(stale.statusCode!==200)await ok((await propose('propose_update_price',{newSalePriceVnd:3000}))+'/confirm',{});
    const undo = await request(a+'/undo',{});
    check('Undo must preserve a later price',await price()===3000,{http:undo.statusCode,price:await price()});

    // Separate SKU and customer. The first credit order must stay outstanding.
    const paper = (await ok('/products',{sku:'PAPER',name:'Giấy A4',unit:'tờ',salePriceVnd:2000,costVnd:0,inventoryTracked:true})).product;
    const buyer = (await ok('/customers',{name:'Khách mua giấy'})).customer;
    const twice = async (url,body)=>{
      const id=randomUUID();
      const original = await ok(url,body,id);
      const repeat = await request(url,body,id);
      assert.equal(repeat.headers['idempotent-replayed'],'true',url+' replay');
      return original;
    };
    await ok('/cash-register/open',{openingFloatVnd:'100000'});
    const value = async()=>Number((await ok('/inventory')).summary.stockValueVnd);
    const valueBefore = await value();
    const purchase = (await twice('/purchase-packs',{
      supplierName:'Kho giấy thử',method:'cash',amountPaidVnd:'50000',
      items:[{productId:paper.id,pack:{name:'lô',size:'1500',quantity:'1',unitCostVnd:'200000'}}]
    })).purchase;
    const inventory = async()=> (await ok('/products')).products.find(p=>p.id===paper.id);
    const initial = await inventory();
    const gain = (await value()) - valueBefore;
    check('Whole pack retains its exact value',gain===200000,gain);
    console.log('OBSERVE pack',{invoice:purchase.totalVnd,inventoryDelta:gain});
    check('Whole pack purchase',purchase.totalVnd==='200000' && Number(initial.on_hand)===1500 &&
      (await ok('/finance')).summary.supplierPayableVnd==='150000',
      {units:initial.on_hand,invoice:purchase.totalVnd,roundedUnit:initial.cost_vnd});
    const paperSale = (await twice('/sales',{customerId:buyer.id,items:[{productId:paper.id,quantity:10}],
      tenders:[{method:'cash',amountReceivedVnd:'5000'}]})).order;
    const partialPreview = '/orders/'+paperSale.id+'/shipping/preview';
    const tooMuch = await request(partialPreview,{...full,codAmountVnd:15001});
    const exact = await request(partialPreview,{...full,codAmountVnd:15000});
    check('Partial payment caps COD at the unpaid amount',tooMuch.statusCode===409 && exact.statusCode===200,
      {over:tooMuch.statusCode,exact:exact.statusCode});
    const receipt = (await twice('/customers/'+buyer.id+'/payments',{amountVnd:'15000',method:'bank_transfer'})).payment;
    check('Customer settlement',paperSale.dueVnd==='15000' && receipt.customerBalanceVnd==='0' &&
      receipt.allocations[0]?.orderId===paperSale.id,receipt.customerBalanceVnd);
    const billRoute='/orders/'+paperSale.id+'/shipping/preview';
    const paidPreview=await request(billRoute,{...full,codAmountVnd:1});
    check('Fully paid order no longer accepts COD', paidPreview.statusCode===409,paidPreview.statusCode);
    const supplier = await one('SELECT supplier_id FROM purchases WHERE store_id=$1 AND total_vnd=200000');
    await twice('/suppliers/'+supplier.supplier_id+'/payments',{amountVnd:'20000',method:'bank_transfer'});
    const pathToSale='/orders/'+paperSale.id;
    const saleDetail = (await ok(pathToSale)).order;
    await twice(pathToSale+'/returns',{items:[{orderLineId:saleDetail.items[0].id,quantity:2}],
      reason:'Khách trả hai tờ',restockPolicy:'restock',refundMethod:'cash'});
    const drawer = (await ok('/cash-register')).session;
    const summary = (await ok('/finance')).summary;
    const ledger = await one('SELECT sum(debit_vnd-credit_vnd) AS due FROM customer_ledger_entries WHERE store_id=$1');
    const units = Number((await inventory()).on_hand);
    const net = Number((await ok('/analytics')).summary.netSalesVnd);
    check('Return and cross-ledger reconciliation',units===1492 && drawer.expectedCashVnd==='51000' &&
      Number(ledger.due)===10000 && summary.supplierPayableVnd==='130000' && net===26000,
      {units,net,cash:drawer.expectedCashVnd,customers:ledger.due,suppliers:summary.supplierPayableVnd});
    await twice('/cash-register/'+drawer.id+'/close',{countedCashVnd:'51000'});
    check('Drawer closed',!(await ok('/cash-register')).session,'51000');
    const prev = await value();
    await twice('/purchases',{supplierName:'Kho giấy thử',method:'bank_transfer',amountPaidVnd:0,
      items:[{productId:paper.id,quantity:1,unitCostVnd:300}]});
    const delta = (await value()) - prev;
    const payable = (await ok('/finance')).summary.supplierPayableVnd;
    check('Receipt increases value by its invoice alone',delta===300,delta);
    console.log('OBSERVE new price',{purchase:300,inventoryDelta:delta,payable});
    check('Payable after a different purchase price',payable==='130300',payable);

    const warehouseId = (await ok('/warehouses')).warehouses[0].id;
    const purchaseOrder = (await twice('/purchase-orders',{
      warehouseId, supplierId:supplier.supplier_id, items:[{productId:paper.id,quantity:'4',unitCostVnd:'1000'}]
    })).purchaseOrder;
    const poUrl='/purchase-orders/'+purchaseOrder.id;
    await twice(poUrl+'/place',{});
    const lineId=(await ok('/finance')).purchaseOrders.find(po=>po.id===purchaseOrder.id).lines[0].id;
    const startValue=await value();
    for (const [qty,received] of [[1,1],[3,4]]) {
      const recorded=await twice(poUrl+'/receipts',{items:[{purchaseOrderLineId:lineId,quantity:String(qty)}],amountPaidVnd:0});
      const growth=(await value())-startValue;
      const outstanding=Number((await ok('/finance')).summary.supplierPayableVnd);
      const status=recorded.purchaseOrder.status;
      check('PO receipt '+received+' of 4 preserves cost and payable',
        growth===1000*received && outstanding===130300+growth && Number((await inventory()).on_hand)===1493+received,
        {growth,outstanding,status});
    }
  } finally {
    if(app)await app.close();
    else if(runtime)await runtime.pool.end();
    await new Promise(resolve=>provider.close(resolve));
    await fs.rm(dataDirectory,{recursive:true,force:true});
    for(const r of results)console.log(r.pass?'PASS':'REVIEW',r.name,JSON.stringify(r.evidence));
    if(results.some(r=>!r.pass))process.exitCode=1;
  }
}
run().catch(err=>{console.error(err.message,err.stack?.split('\n')[1]);process.exitCode=2});
