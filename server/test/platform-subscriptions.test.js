'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac,randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { buildServer } = require('../index');
const { openPGliteRuntime } = require('../pglite-runtime');
const { makePayosSubscriptions } = require('../providers/payos-subscriptions');

test('subscription checkout recovers a lost response, isolates stores and settles signed split transfers exactly once', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'slink-billing-'));
  const db = await openPGliteRuntime({dataDirectory:dir,migrationsDirectory:path.join(__dirname,'..','migrations')});
  const key = 'subscription-fixture-checksum';
  const env = { NODE_ENV:'test', DEMO_DISABLE_EMAIL_VERIFICATION:'true', PUBLIC_ORIGIN:'https://slink.invalid',
    SLINK_PAYOS_SUBSCRIPTIONS_ENABLED:'true', SLINK_PAYOS_CLIENT_ID:'fixture-client', SLINK_PAYOS_API_KEY:'fixture-api', SLINK_PAYOS_CHECKSUM_KEY:key };
  const signature = data => createHmac('sha256',key).update(Object.keys(data).sort().map(k => k + '=' + data[k]).join('&')).digest('hex');
  const linkId = '1234567890abcdef1234567890abcdef';
  let external, posts = 0, recoveryReads = 0;
  const provider = makePayosSubscriptions(env, async (url,options) => {
    if (options.method === 'POST') {
      assert.equal(url,'https://api-merchant.payos.vn/v2/payment-requests');
      posts++;
      external = JSON.parse(options.body);
      throw new Error('injected lost response after provider accepted the order');
    }
    recoveryReads++;
    assert.equal(url,'https://api-merchant.payos.vn/v2/payment-requests/' + external.orderCode);
    const data = {id:linkId, amount:external.amount, orderCode:external.orderCode, status:'PENDING'};
    return {ok:true,json:async () => ({code:'00',data,signature:signature(data)})};
  });
  const app = await buildServer({pool:db.pool,env,subscriptionPayos:provider,logger:false});
  t.after(async () => { await app.close(); await db.pool.end(); await fs.rm(dir,{recursive:true,force:true}); });
  const request = (method,url,headers,payload) => app.inject({method,url,headers,payload});
  async function register(email) {
    const res = await request('POST','/api/auth/register',{origin:env.PUBLIC_ORIGIN},{email,password:'Fixture-password-123!',displayName:email,storeName:email});
    assert.equal(res.statusCode,201,res.body);
    const cookies = res.headers['set-cookie'].map(text => text.split(';')[0]);
    return {storeId:res.json().stores[0].id,headers:{origin:env.PUBLIC_ORIGIN,cookie:cookies.join('; '),
      'x-csrf-token':cookies.find(item => item.startsWith('slink_csrf=')).split('=')[1]}};
  }
  const owner = await register('billing-owner@slink.invalid');
  const outsider = await register('billing-other@slink.invalid');
  await db.pool.query('RESET ROLE');
  await db.pool.query("INSERT INTO platform_config(key,value) VALUES('pricing',$1::jsonb)",
    [JSON.stringify({plans:[{months:1,priceVnd:99000},{months:6,priceVnd:499000}]})]);

  const url = '/api/stores/' + owner.storeId + '/subscription-checkout';
  const payload = {requestId:randomUUID(),months:1,expectedAmount:99000};
  assert.equal((await request('GET','/goi-slink?store=' + owner.storeId,owner.headers)).statusCode,200);
  assert.equal((await request('GET',url,outsider.headers)).statusCode,403);
  assert.equal((await request('POST',url,outsider.headers,payload)).statusCode,403);
  assert.equal((await request('POST',url,{cookie:owner.headers.cookie,origin:env.PUBLIC_ORIGIN},payload)).statusCode,403);
  assert.equal((await request('POST',url,owner.headers,{...payload,expectedAmount:1})).statusCode,409);
  const created = await request('POST',url,owner.headers,payload);
  assert.equal(created.statusCode,200,created.body);
  const {orderCode,checkoutUrl} = created.json();
  assert.equal(checkoutUrl,'https://pay.payos.vn/web/' + linkId);
  assert.equal(external.amount,99000);
  assert.equal((await request('POST',url,owner.headers,payload)).json().orderCode,orderCode);
  assert.equal((await request('POST',url,owner.headers,{...payload,requestId:randomUUID(),months:6,expectedAmount:499000})).statusCode,409);
  assert.equal(posts,1);
  assert.equal(recoveryReads,1);

  const webhook = (reference,amount,overrides = {},wrongSignature = false) => {
    const data = {orderCode,paymentLinkId:linkId,reference,amount,currency:'VND',code:'00',...overrides};
    return request('POST','/api/webhooks/payos-subscriptions',{}, {code:'00',success:true,data,
      signature:wrongSignature ? '0'.repeat(64) : signature(data)});
  };
  assert.equal((await webhook('REF-FIRST',50000,{},true)).statusCode,401);
  assert.equal((await webhook('REF-FIRST',50000,{paymentLinkId:'a'.repeat(32)})).json().status,'mismatch');
  assert.equal((await webhook('REF-FIRST',50000)).json().status,'partial');
  assert.equal((await webhook('REF-FIRST',50000)).json().status,'duplicate');
  assert.equal((await request('GET',url,owner.headers)).json().order.received,50000);
  await db.pool.query('RESET ROLE');
  assert.equal((await db.pool.query('SELECT count(*)::int AS count FROM platform_subscription_payments')).rows[0].count,0);
  assert.equal((await webhook('REF-LATER',49000)).json().status,'paid');
  assert.equal((await webhook('REF-LATER',49000)).json().status,'duplicate');
  assert.equal((await webhook('REF-LATER',1)).json().status,'mismatch');
  assert.equal((await request('GET',url + '?orderCode=' + orderCode,owner.headers)).json().order.status,'paid');
  await db.pool.query('RESET ROLE');
  const settled = (await db.pool.query('SELECT store_id, amount_vnd::text, months, resulting_pro_until FROM platform_subscription_payments')).rows;
  assert.equal(settled.length,1);
  assert.equal(settled[0].store_id,owner.storeId);
  assert.equal(settled[0].amount_vnd,'99000');
  assert.equal(settled[0].months,1);
  assert.equal((await webhook('REF-EXCESS',1000)).json().status,'review');
  await db.pool.query('RESET ROLE');
  const afterExcess = (await db.pool.query('SELECT pro_until FROM platform_store_access WHERE store_id=$1',[owner.storeId])).rows[0];
  assert.equal(String(afterExcess.pro_until),String(settled[0].resulting_pro_until));
  assert.equal((await request('GET',url,owner.headers)).json().order.status,'review');
  if (process.env.SLINK_ADMIN_BROWSER_TEST === 'true') {
    const { loadPlaywright,launchBrowser } = require('../../e2e/commercial-responsive');
    const {chromium} = loadPlaywright();
    const origin = await app.listen({host:'127.0.0.1',port:0});
    const browser = await launchBrowser(chromium);
    try {
      const context = await browser.newContext({viewport:{width:390,height:844}});
      await context.addCookies(owner.headers.cookie.split('; ').map(pair => {
        const separator = pair.indexOf('=');
        return {name:pair.slice(0,separator),value:pair.slice(separator+1),url:origin};
      }));
      const page = await context.newPage();
      await page.goto(origin + '/goi-slink?store=' + owner.storeId);
      await page.getByText(/Đã nhận thừa/).waitFor();
      assert.equal(await page.getByRole('link',{name:'Mở trang payOS'}).isVisible(),false);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
      await page.getByRole('button',{name:'Kiểm tra giao dịch'}).click();
      await page.getByText(/Mã 100000/).waitFor();
      await context.close();
    } finally { await browser.close(); }
  }
});
