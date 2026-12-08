'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { buildServer } = require('../index');
const { openPGliteRuntime } = require('../pglite-runtime');

test('privacy requests: requester, store owner, decision audit, and revocation of authority', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'slink-privacy-'));
  const db = await openPGliteRuntime({dataDirectory:directory,migrationsDirectory:path.join(__dirname,'..','migrations')});
  let otp;
  const env = {NODE_ENV:'test',DEMO_DISABLE_EMAIL_VERIFICATION:'true',SLINK_SUPER_ADMIN_EMAILS:'privacy-reviewer@slink.invalid',
    SLINK_ADMIN_OTP_SECRET:'fixture-privacy-otp-secret-32-chars'};
  const app = await buildServer({pool:db.pool,env,logger:false,
    sendAdminOtp:async (_env,_to,_subject,body) => {otp=body.match(/\b\d{6}\b/)[0];return {delivered:true};}});
  t.after(async () => {await app.close();await db.pool.end();await fs.rm(directory,{recursive:true,force:true});});
  const testClientAddresses = new Map();
  const req = (method,url,headers,payload) => app.inject({method,url,headers,payload,
    remoteAddress:testClientAddresses.get(headers.cookie) || '127.0.0.1'});

  async function user(email) {
    const res = await req('POST','/api/auth/register',{}, {email,password:'Fixture-password-123!',displayName:email,storeName:email});
    assert.equal(res.statusCode,201,res.body);
    const cookies = res.headers['set-cookie'].map(text => text.split(';')[0]);
    const cookie = cookies.join('; ');
    testClientAddresses.set(cookie,'127.0.0.' + (2+testClientAddresses.size));
    return {id:res.json().user.id,storeId:res.json().stores[0].id,headers:{cookie,
      'x-csrf-token':cookies.find(item => item.startsWith('slink_csrf=')).split('=')[1]}};
  }
  const reviewer = await user('privacy-reviewer@slink.invalid');
  const owner = await user('privacy-owner@slink.invalid');
  const outsider = await user('privacy-outsider@slink.invalid');
  const ops = await user('privacy-support@slink.invalid');
  const endpoint = '/api/privacy/requests';
  const payload = {kind:'erase-store',storeId:owner.storeId,key:randomUUID(),note:'Tôi cần xem lại phạm vi'};
  assert.equal((await req('POST',endpoint,owner.headers,payload)).statusCode,403,'email verification is required');
  const anonPage = await req('GET','/yeu-cau-du-lieu',{});
  assert.equal(anonPage.statusCode,200,'unauthenticated visitors get privacy portal HTML instead of raw 401 JSON');
  assert.equal(anonPage.headers['x-robots-tag'],'noindex, nofollow');
  assert.equal(anonPage.headers['cache-control'],'no-store');
  assert.equal((await req('GET',endpoint,{})).statusCode,401,'privacy requests API remains strictly authenticated');
  await db.pool.query('RESET ROLE');
  for (const actor of [owner,reviewer,outsider,ops]) {
    await db.pool.query('UPDATE users SET email_verified_at=now() WHERE id=$1',[actor.id]);
  }
  await db.pool.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'super'),($2,'ops')",[reviewer.id,ops.id]);
  for (const actor of [reviewer,ops]) {
    assert.equal((await req('POST','/api/platform/session/request',actor.headers,{})).statusCode,200);
    assert.equal((await req('POST','/api/platform/session/verify',actor.headers,{code:otp})).statusCode,200);
  }
  assert.equal((await req('POST',endpoint,outsider.headers,payload)).statusCode,403);
  assert.equal((await req('POST',endpoint,{cookie:owner.headers.cookie},payload)).statusCode,403);
  const first = await req('POST',endpoint,owner.headers,payload);
  assert.equal(first.statusCode,200,first.body);
  const id = first.json().id;
  assert.equal((await req('POST',endpoint,owner.headers,payload)).json().id,id);
  assert.equal((await req('POST',endpoint,owner.headers,{...payload,note:'Nội dung khác'})).statusCode,409);
  assert.equal((await req('POST',endpoint,owner.headers,{...payload,key:randomUUID()})).json().error.code,'privacy_request_open');
  assert.deepEqual((await req('GET',endpoint,outsider.headers)).json().items,[]);
  assert.equal((await req('POST',endpoint + '/' + id + '/cancel',outsider.headers,{revision:0})).statusCode,404);

  const queue = '/api/platform/privacy-requests';
  const review = (status,revision,data = {},headers = reviewer.headers) => req('POST',queue + '/' + id + '/review',headers,
    {status,revision,requestId:randomUUID(),reason:'Rà soát quyền dữ liệu',confirmation:'XAC NHAN',...data});
  assert.equal((await req('GET',queue,outsider.headers)).statusCode,403);
  assert.equal((await req('GET',queue,ops.headers)).statusCode,403);
  assert.equal((await review('reviewing',0,{},ops.headers)).statusCode,403);
  assert.equal((await review('fulfilled',0,{reply:'Đã làm',evidenceRef:'CASE-001'})).statusCode,409);
  assert.equal((await review('reviewing',0)).json().state,'reviewing');
  assert.equal((await review('awaiting-user',1,{reply:'Vui lòng cho biết phạm vi.'})).json().state,'awaiting-user');
  assert.equal((await req('POST',endpoint + '/' + id + '/respond',owner.headers,{revision:2,note:'Chỉ dữ liệu cửa hàng thử'})).json().state,'received');
  assert.equal((await review('reviewing',2)).statusCode,409);
  assert.equal((await review('reviewing',3)).statusCode,200);
  assert.equal((await review('approved',4)).statusCode,200);
  assert.equal((await review('fulfilled',5,{reply:'Nội dung chưa đối chiếu'})).json().error.code,'privacy_evidence_required');
  await db.pool.query('RESET ROLE');
  await db.pool.query("UPDATE memberships SET status='suspended' WHERE user_id=$1 AND store_id=$2",[owner.id,owner.storeId]);
  assert.equal((await review('fulfilled',5,{reply:'Kết quả xử lý',evidenceRef:'CASE-01'})).statusCode,403);
  await db.pool.query('RESET ROLE');
  await db.pool.query("UPDATE memberships SET status='active' WHERE user_id=$1 AND store_id=$2",[owner.id,owner.storeId]);
  const completion = {requestId:randomUUID(),reply:'Đã đối chiếu dữ liệu thử',evidenceRef:'CASE-01'};
  assert.equal((await review('fulfilled',5,completion)).json().state,'fulfilled');
  assert.equal((await review('fulfilled',5,completion)).json().state,'fulfilled','replay sends no second decision');
  const result = (await req('GET',endpoint,owner.headers)).json().items[0];
  assert.equal(result.public_reply,completion.reply);
  assert.equal(result.evidence_ref,undefined,'internal identifiers are not public status fields');
  assert.equal((await req('GET','/api/platform/events?search=privacy-review',ops.headers)).json().items.length,0);
  await db.pool.query('RESET ROLE');
  const evidence = (await db.pool.query("SELECT request_payload FROM platform_admin_events WHERE request_id=$1",[completion.requestId])).rows[0].request_payload;
  assert.equal(evidence.reply,undefined);
  assert.match(evidence.replyDigest,/^[a-f0-9]{64}$/);
  assert.equal((await req('GET','/yeu-cau-du-lieu?store=' + owner.storeId,owner.headers)).statusCode,200);
  const separate = await req('POST',endpoint,owner.headers,{kind:'access',key:randomUUID()});
  assert.equal((await req('POST',endpoint + '/' + separate.json().id + '/cancel',owner.headers,{revision:0})).json().state,'cancelled');
  const access = await req('POST',endpoint,owner.headers,{kind:'access',key:randomUUID()});
  assert.equal(access.statusCode,200,access.body);
  const accessId = access.json().id;
  const accountUrl = endpoint + '/' + accessId + '/profile.json';
  assert.equal((await req('GET',accountUrl,owner.headers)).statusCode,404);
  const reviewAccess = (status,revision) => req('POST',queue + '/' + accessId + '/review',reviewer.headers,
    {status,revision,requestId:randomUUID(),reason:'Duyệt tải hồ sơ tài khoản',confirmation:'XAC NHAN'});
  assert.equal((await reviewAccess('reviewing',0)).statusCode,200);
  assert.equal((await reviewAccess('approved',1)).statusCode,200);
  assert.equal((await req('GET',accountUrl,outsider.headers)).statusCode,404);
  const download = await req('GET',accountUrl,owner.headers);
  assert.equal(download.statusCode,200,download.body);
  assert.equal(download.headers['cache-control'],'no-store');
  assert.equal(download.json().account.email,'privacy-owner@slink.invalid');
  assert.equal(download.json().memberships[0].storeId,owner.storeId);
  assert.doesNotMatch(download.body,/password|firebase|csrf|token/i);
  if (process.env.SLINK_ADMIN_BROWSER_TEST==='true') {
    const {loadPlaywright,launchBrowser} = require('../../e2e/commercial-responsive');
    const browser = await launchBrowser(loadPlaywright().chromium);
    try {
      const context = await browser.newContext({viewport:{width:390,height:844}});
      const origin = await app.listen({host:'127.0.0.1',port:0});
      await context.addCookies(owner.headers.cookie.split('; ').map(pair => {
        const separator = pair.indexOf('=');
        return {name:pair.slice(0,separator),value:pair.slice(separator+1),url:origin};
      }));
      const page = await context.newPage();
      await page.goto(origin + '/yeu-cau-du-lieu?store=' + owner.storeId);
      const downloadLink = page.getByRole('link',{name:'Tải hồ sơ tài khoản'});
      await downloadLink.waitFor();
      assert.equal(await downloadLink.getAttribute('href'),accountUrl);
      assert.equal(await page.locator('select').locator('[value="erase-store"]').getAttribute('hidden'),null);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
      await context.close();
    } finally { await browser.close(); }
  }


});
