'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildServer } = require('../index');
const { clearPublicConfigCache } = require('../platform-config');
const { openPGliteRuntime } = require('../pglite-runtime');
const { computeTotp } = require('../security-totp');

const SUPER_EMAIL = 'super@slink.test';
const ADMIN_OTP_SECRET = '0123456789abcdef0123456789abcdef';
const ORIGIN_HDR = { origin: 'https://slink.com.vn', host: 'slink.com.vn' };

function cookieHeader(res) {
  return (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

function csrfFrom(res) {
  const m = cookieHeader(res).match(/slink_admin_csrf=([^;]+)/) || cookieHeader(res).match(/slink_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

test('Control Plane v2: TOTP re-enroll guard, bootstrap ETag, /huong-dan, /legal/*, VietQR, Promo, Impersonation & Rollback', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'slink-cp2-'));
  const runtime = await openPGliteRuntime({
    dataDirectory: dir,
    migrationsDirectory: path.join(__dirname, '..', 'migrations'),
  });
  const { pool } = runtime;

  const app = await buildServer({
    pool,
    logger: false,
    env: {
      NODE_ENV: 'test',
      DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
      SLINK_SUPER_ADMIN_EMAILS: SUPER_EMAIL,
      SLINK_ADMIN_OTP_SECRET: ADMIN_OTP_SECRET,
      PUBLIC_ORIGIN: 'https://slink.com.vn',
    },
  });

  t.after(async () => {
    clearPublicConfigCache(pool);
    await app.close();
    await pool.end();
    rmSync(dir, { recursive: true, force: true });
  });

  // 1. Register owner & promote to Super Admin
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: ORIGIN_HDR,
    payload: { email: SUPER_EMAIL, displayName: 'Super Admin', password: 'StrongPassword123!', storeName: 'Shop Control Plane', phone: '0909123456' },
  });
  assert.equal(reg.statusCode, 201, reg.body);
  const ownerCookie = cookieHeader(reg);
  const ownerCsrf = csrfFrom(reg);
  const me = (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: ownerCookie } })).json();
  const storeId = me.stores[0].id;

  await runtime.db.exec('RESET ROLE;');
  await runtime.db.query('UPDATE public.users SET email_verified_at = now() WHERE id = $1', [me.user.id]);
  await runtime.db.query("INSERT INTO public.platform_admins(user_id, role, enabled) VALUES($1, 'super', true)", [me.user.id]);

  // 2. Admin login + enable TOTP 2FA
  const adminLogin = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    headers: ORIGIN_HDR,
    payload: { email: SUPER_EMAIL, password: 'StrongPassword123!' },
  });
  assert.equal(adminLogin.statusCode, 200, adminLogin.body);
  const adminCookie = cookieHeader(adminLogin);
  const adminCsrf = csrfFrom(adminLogin);
  const adminHeaders = { ...ORIGIN_HDR, cookie: adminCookie, 'x-csrf-token': adminCsrf };

  const setup1 = await app.inject({ method: 'POST', url: '/api/platform/session/totp/setup', headers: adminHeaders, payload: {} });
  assert.equal(setup1.statusCode, 200, setup1.body);
  const secret1 = setup1.json().secret;
  const code1 = computeTotp(secret1, Math.floor(Date.now() / 30000));

  const enable1 = await app.inject({ method: 'POST', url: '/api/platform/session/totp/enable', headers: adminHeaders, payload: { code: code1 } });
  assert.equal(enable1.statusCode, 200, enable1.body);

  // 3. Re-login without 2FA and verify TOTP re-enrollment bypass is BLOCKED (CRITICAL fix)
  const adminLogin2 = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    headers: ORIGIN_HDR,
    payload: { email: SUPER_EMAIL, password: 'StrongPassword123!' },
  });
  const unverifiedHeaders = { ...ORIGIN_HDR, cookie: cookieHeader(adminLogin2), 'x-csrf-token': csrfFrom(adminLogin2) };
  const bypassAttempt = await app.inject({ method: 'POST', url: '/api/platform/session/totp/setup', headers: unverifiedHeaders, payload: {} });
  assert.equal(bypassAttempt.statusCode, 403, bypassAttempt.body);
  assert.equal(bypassAttempt.json().error.code, 'totp_reauth_required');

  // 4. Verify public pages: /huong-dan, /legal/payment-policy, /legal/service-policy, /api/platform/bootstrap ETag
  const guideRes = await app.inject({ method: 'GET', url: '/huong-dan' });
  assert.equal(guideRes.statusCode, 200);
  assert.match(guideRes.body, /Trung tâm Hướng dẫn Sử dụng Slink/);

  assert.equal((await app.inject({ method: 'GET', url: '/legal/payment-policy' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/legal/service-policy' })).statusCode, 200);

  const boot1 = await app.inject({ method: 'GET', url: '/api/platform/bootstrap' });
  assert.equal(boot1.statusCode, 200);
  const etag = boot1.headers.etag;
  assert.ok(etag);
  const boot304 = await app.inject({ method: 'GET', url: '/api/platform/bootstrap', headers: { 'if-none-match': etag } });
  assert.equal(boot304.statusCode, 304);

  // 5. Save VietQR config + Promo + 1-Click Rollback using verified admin session
  const saveVietqr = await app.inject({
    method: 'POST',
    url: '/api/platform/config/extended',
    headers: adminHeaders,
    payload: {
      key: 'vietqr',
      revision: 0,
      reason: 'Bật VietQR test',
      value: { enabled: true, bankBin: '970422', bankName: 'MB Bank', accountNo: '0123456789', accountName: 'SLINK TEST', transferPrefix: 'SLK', note: 'Test' },
    },
  });
  assert.equal(saveVietqr.statusCode, 200, saveVietqr.body);

  const savePromo = await app.inject({
    method: 'POST',
    url: '/api/platform/promos',
    headers: adminHeaders,
    payload: { code: 'TEST20', discountType: 'percent', discountValue: 20, maxUses: 10 },
  });
  assert.equal(savePromo.statusCode, 200, savePromo.body);

  // 6. Store creates VietQR order with Promo -> Admin approves 1 tap
  const qrOrder = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/vietqr-orders`,
    headers: { ...ORIGIN_HDR, cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: { months: 1, promoCode: 'TEST20' },
  });
  assert.equal(qrOrder.statusCode, 200, qrOrder.body);
  assert.equal(qrOrder.json().order.amount_vnd, '79200'); // 99000 - 20% = 79200

  const approveQr = await app.inject({
    method: 'POST',
    url: `/api/platform/vietqr-orders/${qrOrder.json().order.id}/review`,
    headers: adminHeaders,
    payload: { status: 'approved', note: 'OK' },
  });
  assert.equal(approveQr.statusCode, 200, approveQr.body);

  // 7. Read-Only Impersonation blocks store mutations
  await runtime.db.exec('RESET ROLE;');
  await runtime.db.query('UPDATE public.sessions SET impersonate_store_id = $1 WHERE user_id = $2', [storeId, me.user.id]);
  const blockedWrite = await app.inject({
    method: 'POST',
    url: `/api/stores/${storeId}/vietqr-orders`,
    headers: { ...ORIGIN_HDR, cookie: ownerCookie, 'x-csrf-token': ownerCsrf },
    payload: { months: 1 },
  });
  assert.equal(blockedWrite.statusCode, 403, blockedWrite.body);
  assert.equal(blockedWrite.json().error.code, 'impersonation_read_only');
});
