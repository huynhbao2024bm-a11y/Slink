'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { buildServer } = require('../index');
const { withStore } = require('../db');
const { openPGliteRuntime } = require('../pglite-runtime');

test('store referrals attach only during signup and accounting gates preserve base exports', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-platform-signup-'));
  const runtime = await openPGliteRuntime({ dataDirectory: directory, migrationsDirectory: path.join(__dirname, '..', 'migrations') });
  const idToken = 'fixture-google-referral-token';
  const app = await buildServer({
    pool: runtime.pool,
    env: { NODE_ENV: 'test', DEMO_DISABLE_EMAIL_VERIFICATION: 'true' },
    logger: false,
    firebaseVerifier: async (value) => {
      assert.equal(value, idToken);
      return { uid: 'fixture-referral-google', email: 'google@slink.invalid', email_verified: true,
        name: 'Google Signup', firebase: { sign_in_provider: 'google.com' } };
    },
  });
  t.after(async () => {
    await app.close();
    await runtime.pool.end();
    await fs.rm(directory, { recursive: true, force: true });
  });

  const prepare = '/api/auth/register/prepare';
  const input = { email: 'owner@slink.invalid', password: 'Fixture-password-123!', displayName: 'Shop Owner', storeName: 'Fixture Store' };
  const register = (payload) => app.inject({ method: 'POST', url: '/api/auth/register', payload });
  function sessionHeaders(response) {
    const cookies = response.headers['set-cookie'].map((entry) => entry.split(';')[0]);
    return { cookie: cookies.join('; '), 'x-csrf-token': cookies.find((entry) => entry.startsWith('slink_csrf=')).split('=')[1] };
  }
  const localOwner = await register(input);
  assert.equal(localOwner.statusCode, 201, localOwner.body);
  const owner = localOwner.json();
  const shop = owner.stores[0].id;
  const headers = sessionHeaders(localOwner);
  const codeUrl = `/api/stores/${shop}/referral-code`;
  const issueCode = (requestHeaders) => app.inject({ method: 'POST', url: codeUrl, headers: requestHeaders });
  assert.equal((await issueCode(headers)).json().error.code, 'referral_owner_required');
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('UPDATE users SET email_verified_at=now() WHERE id=$1', [owner.user.id]);
  assert.equal((await issueCode({ cookie: headers.cookie })).statusCode, 403);
  const issued = await issueCode(headers);
  assert.equal(issued.statusCode, 200, issued.body);
  const code = issued.json().code;
  assert.notEqual(code, shop);
  assert.equal((await issueCode(headers)).json().code, code);

  const guest = { ...input, email: 'guest@slink.invalid', storeName: 'Referred Store' };
  const invalidCode = randomUUID();
  const checkCode = (referralCode) => app.inject({ method: 'POST', url: prepare, payload: { ...guest, referralCode } });
  assert.equal((await checkCode(invalidCode)).json().error.code, 'referral_code_invalid');
  assert.equal((await checkCode(code)).statusCode, 200);
  assert.equal((await register({ ...guest, referralCode: invalidCode })).json().error.code, 'referral_code_invalid');
  const referred = await register({ ...guest, referralCode: code });
  assert.equal(referred.statusCode, 201, referred.body);
  assert.equal((await issueCode(sessionHeaders(referred))).statusCode, 403);
  await assert.rejects(withStore(runtime.pool, owner.user.id, shop, (client) =>
    client.query('SELECT public.platform_referral_signup($1,$2)', [shop, code])), /referral_signup_context/);
  const google = await app.inject({ method: 'POST', url: '/api/auth/firebase', payload: { idToken, completeOnboarding: true, storeName: 'Google Store', referralCode: code } });
  assert.equal(google.statusCode, 201, google.body);
  await runtime.pool.query('RESET ROLE');
  const referrals = await runtime.pool.query('SELECT invitee_id FROM platform_referrals WHERE referrer_id=$1 AND source=$2', [shop, 'signup']);
  assert.deepEqual(new Set(referrals.rows.map((row) => row.invitee_id)), new Set([referred.json().stores[0].id, google.json().stores[0].id]));

  const workbook = `/api/stores/${shop}/exports/accounting-tt152.xlsx`;
  const exportWorkbook = () => app.inject({ url: workbook, headers });
  const baseExport = await exportWorkbook();
  assert.equal(baseExport.statusCode, 200, baseExport.body.slice(0, 200));
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query("INSERT INTO platform_config(key,value) VALUES('pricing',$1)", [{ enforceAccountingExport: true, trialDays: 0 }]);
  const restricted = await exportWorkbook();
  assert.equal(restricted.statusCode, 402, restricted.body);
  assert.equal(restricted.json().error.code, 'accounting_export_requires_pro');
  assert.equal((await app.inject({ url: `/api/stores/${shop}/exports/products`, headers })).statusCode, 200);
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query("INSERT INTO platform_store_access(store_id,pro_until) VALUES($1,now()+INTERVAL '1 day')", [shop]);
  assert.equal((await exportWorkbook()).statusCode, 200);
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query("UPDATE platform_store_access SET pro_until=now()-INTERVAL '1 day', trial_until=now()+INTERVAL '1 day' WHERE store_id=$1", [shop]);
  assert.equal((await exportWorkbook()).statusCode, 200);

  if (process.env.SLINK_ADMIN_BROWSER_TEST === 'true') {
    const { loadPlaywright, launchBrowser } = require('../../e2e/commercial-responsive');
    const browser = await launchBrowser(loadPlaywright().chromium);
    try {
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(`${origin}/?ref=${code}`);
      const field = page.getByLabel('Mã giới thiệu (không bắt buộc)');
      await field.waitFor();
      assert.equal(await field.inputValue(), code);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    } finally {
      await browser.close();
    }
  }
});
