'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { buildServer } = require('../index');
const { clearPublicConfigCache } = require('../platform-config');
const { openPGliteRuntime } = require('../pglite-runtime');
const { computeTotp } = require('../security-totp');

function parseCookies(setCookieHeaders = []) {
  const jar = new Map();
  for (const raw of setCookieHeaders) {
    const first = String(raw || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) jar.set(first.slice(0, eq), first.slice(eq + 1));
  }
  return jar;
}

function cookieHeader(jar) {
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

test('Security Hardening v2: Admin gate, TOTP anti-replay, Super reset block, Zod strict, Kill-Switch, Magic Bytes, Origin Secret, 5xx Alerts & Playwright UI', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-sec-v2-'));
  const runtime = await openPGliteRuntime({
    dataDirectory: dir,
    migrationsDirectory: path.join(__dirname, '..', 'migrations'),
  });

  const telegramAlerts = [];
  let sentAdminOtp = null;
  let geminiShouldFail502 = false;

  const env = {
    NODE_ENV: 'test',
    DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
    SLINK_SUPER_ADMIN_EMAILS: 'super-sec@slink.invalid,super-sec-ui@slink.invalid',
    SLINK_ADMIN_OTP_SECRET: 'super-secret-master-key-for-totp-v2-test-32chars',
    TELEGRAM_BOT_TOKEN: '123456:fake-telegram-bot-token',
    TELEGRAM_CHAT_ID: '-100999888',
    SLINK_ALERT_5XX_THRESHOLD: '3',
    GEMINI_API_KEY: 'fake-gemini-key-for-test',
    GEMINI_PURCHASE_API_KEY: 'fake-purchase-key-for-test',
  };

  t.mock.method(global, 'fetch', async (url) => {
    const href = String(url);
    if (href.startsWith('https://generativelanguage.googleapis.com/')) {
      if (geminiShouldFail502) return new Response('upstream error', { status: 502 });
      return new Response(JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                supplier_name: 'NCC Bảo mật',
                total_vnd: '100000',
                items: [{ product_name: 'Sản phẩm test', quantity: '1', import_price_vnd: '100000', line_total_vnd: '100000' }],
              }),
            }],
          },
        }],
      }), { status: 200 });
    }
    throw new Error('Unexpected fetch in test: ' + href);
  });

  const securityAlertFetch = async (url, init) => {
    telegramAlerts.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const app = await buildServer({
    pool: runtime.pool,
    env,
    logger: false,
    securityAlertFetch,
    sendAdminOtp: async (_env, _email, _subject, body) => {
      sentAdminOtp = body.match(/\b\d{6}\b/)?.[0] || null;
      return { delivered: true };
    },
  });

  app.get('/api/test-force-5xx', async () => {
    throw new Error('Forced 500 error for anomaly detection test');
  });

  t.after(async () => {
    clearPublicConfigCache(runtime.pool);
    await app.close();
    await runtime.pool.end();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function register(email, storeName) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password: 'Strong-Password-12345!', displayName: email.split('@')[0], storeName },
    });
    assert.equal(res.statusCode, 201, res.body);
    const jar = parseCookies(res.headers['set-cookie']);
    return {
      userId: res.json().user.id,
      storeId: res.json().stores[0].id,
      jar,
      headers: { cookie: cookieHeader(jar), 'x-csrf-token': jar.get('slink_csrf') },
    };
  }

  const superUser = await register('super-sec@slink.invalid', 'Super Security Shop');
  const shopOwner = await register('merchant-sec@slink.invalid', 'Merchant Shop');
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('UPDATE users SET email_verified_at = now()');
  await runtime.pool.query("INSERT INTO platform_admins (user_id, role) VALUES ($1, 'super')", [superUser.userId]);
  await runtime.pool.query('UPDATE stores SET is_demo_sandbox = true WHERE id = $1', [shopOwner.storeId]);

  // 1. Dedicated Admin Login Gate & SameSite=Strict Cookies
  assert.equal((await app.inject({ url: '/quan-tri-noi-bo' })).statusCode, 302);
  assert.equal((await app.inject({ url: '/quan-tri-noi-bo' })).headers.location, '/quan-tri-noi-bo/dang-nhap');
  assert.equal((await app.inject({ url: '/quan-tri-noi-bo/dang-nhap' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/quan-tri-noi-bo', headers: shopOwner.headers })).statusCode, 302);

  // Unknown extra field rejected silently as 401 on admin login (anti-Mass-Assignment + anti-enumeration)
  const badLogin = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    payload: { email: 'super-sec@slink.invalid', password: 'Strong-Password-12345!', isAdmin: true },
  });
  assert.equal(badLogin.statusCode, 401);

  const adminLogin = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    payload: { email: 'super-sec@slink.invalid', password: 'Strong-Password-12345!' },
  });
  assert.equal(adminLogin.statusCode, 200, adminLogin.body);
  const adminSetCookies = adminLogin.headers['set-cookie'];
  assert.ok(adminSetCookies.some((c) => c.startsWith('slink_admin_session=') && /SameSite=Strict/i.test(c) && /HttpOnly/i.test(c)));
  assert.ok(adminSetCookies.some((c) => c.startsWith('slink_admin_csrf=') && /SameSite=Strict/i.test(c)));

  const adminJar = parseCookies(adminSetCookies);
  const adminHeaders = {
    cookie: cookieHeader(adminJar),
    'x-csrf-token': adminJar.get('slink_admin_csrf'),
  };

  // 2. TOTP 2FA Lifecycle + Anti-Replay + Email OTP Lockout once TOTP enabled
  const setupRes = await app.inject({ method: 'POST', url: '/api/platform/session/totp/setup', headers: adminHeaders, payload: {} });
  assert.equal(setupRes.statusCode, 200, setupRes.body);
  const { secret, uri, qrSvg } = setupRes.json();
  assert.ok(secret.length >= 16);
  assert.match(uri, /^otpauth:\/\/totp\//);
  assert.match(qrSvg, /<svg/);

  const baseStep = Math.floor(Date.now() / 30_000);
  const enableCode = computeTotp(secret, baseStep - 1);
  const enableRes = await app.inject({
    method: 'POST',
    url: '/api/platform/session/totp/enable',
    headers: adminHeaders,
    payload: { code: enableCode },
  });
  assert.equal(enableRes.statusCode, 200, enableRes.body);

  // Email OTP must be refused once TOTP is enabled
  const blockedOtpReq = await app.inject({ method: 'POST', url: '/api/platform/session/request', headers: adminHeaders, payload: {} });
  assert.equal(blockedOtpReq.statusCode, 403);
  assert.equal(blockedOtpReq.json().error.code, 'totp_required');
  assert.equal(sentAdminOtp, null);

  // Second login checks TOTP verify & anti-replay
  const secondLogin = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    payload: { email: 'super-sec@slink.invalid', password: 'Strong-Password-12345!' },
  });
  const jar2 = parseCookies(secondLogin.headers['set-cookie']);
  const headers2 = { cookie: cookieHeader(jar2), 'x-csrf-token': jar2.get('slink_admin_csrf') };

  const stepCode = computeTotp(secret, baseStep);
  assert.equal((await app.inject({ method: 'POST', url: '/api/platform/session/totp/verify', headers: headers2, payload: { code: stepCode } })).statusCode, 200);
  // Anti-replay: reusing exact same TOTP code / step must fail even on a fresh login
  const thirdLogin = await app.inject({
    method: 'POST',
    url: '/api/platform/auth/login',
    payload: { email: 'super-sec@slink.invalid', password: 'Strong-Password-12345!' },
  });
  const jar3 = parseCookies(thirdLogin.headers['set-cookie']);
  const headers3 = { cookie: cookieHeader(jar3), 'x-csrf-token': jar3.get('slink_admin_csrf') };
  assert.equal((await app.inject({ method: 'POST', url: '/api/platform/session/totp/verify', headers: headers3, payload: { code: stepCode } })).statusCode, 400);
  // Advancing step succeeds
  const nextStepCode = computeTotp(secret, baseStep + 1);
  assert.equal((await app.inject({ method: 'POST', url: '/api/platform/session/totp/verify', headers: headers3, payload: { code: nextStepCode } })).statusCode, 200);

  // 3. Super Admin Forgot Password Blocked + Shop Token Version Bump
  const superReset = await app.inject({
    method: 'POST',
    url: '/api/auth/password-reset',
    payload: { email: 'super-sec@slink.invalid' },
  });
  assert.equal(superReset.statusCode, 200);
  const resetTokenCheck = await runtime.pool.query(
    'SELECT count(*)::int AS cnt FROM password_reset_tokens WHERE user_id = $1',
    [superUser.userId]
  );
  assert.equal(resetTokenCheck.rows[0].cnt, 0, 'Super Admin must never receive a web password reset token');

  // Revoke shopOwner sessions bumps token_version and invalidates prior session cookie
  const revokeRes = await app.inject({
    method: 'POST',
    url: `/api/platform/users/${shopOwner.userId}/revoke-sessions`,
    headers: adminHeaders,
    payload: { requestId: randomUUID(), confirmation: 'XAC NHAN', reason: 'Kiểm tra token_version bump' },
  });
  assert.equal(revokeRes.statusCode, 200);
  assert.equal((await app.inject({ url: '/api/auth/me', headers: shopOwner.headers })).statusCode, 401);

  // Re-login shopOwner cleanly for downstream AI & Zod tests
  const ownerRelogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'merchant-sec@slink.invalid', password: 'Strong-Password-12345!' },
  });
  const ownerJar = parseCookies(ownerRelogin.headers['set-cookie']);
  const ownerHeaders = { cookie: cookieHeader(ownerJar), 'x-csrf-token': ownerJar.get('slink_csrf') };

  // 4. Zod .strict() anti-Mass-Assignment rejections
  assert.equal((await app.inject({
    method: 'POST', url: '/api/auth/login',
    payload: { email: 'merchant-sec@slink.invalid', password: 'Strong-Password-12345!', isAdmin: true },
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'POST', url: `/api/stores/${shopOwner.storeId}/ai/parse-order`, headers: ownerHeaders,
    payload: { transcript: 'Bán 1 áo thun', extraAdminFlag: true },
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/platform/settings', headers: adminHeaders,
    payload: { requestId: randomUUID(), confirmation: 'XAC NHAN', reason: 'Test strict', key: 'flags', revision: 0, value: {}, unexpectedField: 123 },
  })).statusCode, 400);

  // 5. Magic Bytes Rejection, Quota Release on Gemini 502, and Global AI Kill-Switch + Telegram Alert + Reset
  const svgSpoof = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' + ' '.repeat(120)).toString('base64');
  const spoofRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${shopOwner.storeId}/ai/parse-invoice`,
    headers: ownerHeaders,
    payload: { mimeType: 'image/jpeg', imageBase64: svgSpoof, draftVersion: 2 },
  });
  assert.equal(spoofRes.statusCode, 400, spoofRes.body);

  const validJpegBase64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(120, 42)]).toString('base64');

  // Set pricing with globalAiDailyLimit = 2, enforceGlobalAiKillSwitch = true, freeAi = 5
  const pricingCfg = await app.inject({
    method: 'POST',
    url: '/api/platform/settings',
    headers: adminHeaders,
    payload: {
      requestId: randomUUID(),
      confirmation: 'XAC NHAN',
      reason: 'Bật Global Kill-Switch giới hạn 2 lượt test',
      key: 'pricing',
      revision: 0,
      value: {
        plans: [{ months: 1, priceVnd: 99000 }, { months: 6, priceVnd: 500000 }, { months: 12, priceVnd: 900000 }],
        trialDays: 14, enforceAiQuota: true, trialAi: 30, proAi: 300, freeAi: 5,
        aiAnomalyCalls: 100, aiAnomalyCostVnd: 100000,
        enforceGlobalAiKillSwitch: true, globalAiDailyLimit: 2,
      },
    },
  });
  assert.equal(pricingCfg.statusCode, 200, pricingCfg.body);

  // Enable AI flags explicitly
  const flagsCfg = await app.inject({
    method: 'POST',
    url: '/api/platform/settings',
    headers: adminHeaders,
    payload: {
      requestId: randomUUID(),
      confirmation: 'XAC NHAN',
      reason: 'Bật cờ AI để test quota & kill-switch',
      key: 'flags',
      revision: 0,
      value: { orderAi: true, purchaseAi: true, channelAi: true, trainingSamples: false },
    },
  });
  assert.equal(flagsCfg.statusCode, 200, flagsCfg.body);

  // Failed Gemini 502 must release reserved global quota cleanly
  geminiShouldFail502 = true;
  assert.equal((await app.inject({
    method: 'POST', url: `/api/stores/${shopOwner.storeId}/ai/parse-invoice`, headers: ownerHeaders,
    payload: { mimeType: 'image/jpeg', imageBase64: validJpegBase64, draftVersion: 2 },
  })).statusCode, 502);
  const globalAfterFail = await app.inject({ url: '/api/platform/security-summary', headers: adminHeaders });
  assert.equal(globalAfterFail.json().globalAiTodayCalls, 0, '502 upstream failure must release quota slot');

  // 2 successful calls reach limit=2; 3rd trips global kill-switch and fires Telegram alert
  geminiShouldFail502 = false;
  for (let i = 0; i < 2; i += 1) {
    const okRes = await app.inject({
      method: 'POST', url: `/api/stores/${shopOwner.storeId}/ai/parse-invoice`, headers: ownerHeaders,
      payload: { mimeType: 'image/jpeg', imageBase64: validJpegBase64, draftVersion: 2 },
    });
    assert.equal(okRes.statusCode, 200, okRes.body);
  }
  const trippedRes = await app.inject({
    method: 'POST', url: `/api/stores/${shopOwner.storeId}/ai/parse-invoice`, headers: ownerHeaders,
    payload: { mimeType: 'image/jpeg', imageBase64: validJpegBase64, draftVersion: 2 },
  });
  assert.equal(trippedRes.statusCode, 503);
  assert.equal(trippedRes.json().error.code, 'ai_disabled');
  assert.ok(telegramAlerts.some((a) => /Kill-Switch/i.test(a.body.text)), 'Kill-switch must trigger Telegram alert');

  // Admin resets Kill-Switch with reEnableFlags
  const resetKs = await app.inject({
    method: 'POST',
    url: '/api/platform/ai-killswitch/reset',
    headers: adminHeaders,
    payload: { requestId: randomUUID(), confirmation: 'XAC NHAN', reason: 'Đặt lại sau khi kiểm tra ngưỡng', reEnableFlags: true },
  });
  assert.equal(resetKs.statusCode, 200, resetKs.body);
  const summaryAfterReset = await app.inject({ url: '/api/platform/security-summary', headers: adminHeaders });
  assert.equal(summaryAfterReset.json().killswitchTrippedAt, null);
  assert.equal(summaryAfterReset.json().flags.purchaseAi, true);

  // Logout revokes admin cookie & clears Set-Cookie
  const logoutRes = await app.inject({ method: 'POST', url: '/api/platform/auth/logout', headers: headers3, payload: {} });
  assert.equal(logoutRes.statusCode, 200);
  assert.equal((await app.inject({ url: '/api/platform/session', headers: headers3 })).statusCode, 401);

  // 6. Forced 5xx spike alert test
  for (let i = 0; i < 3; i += 1) {
    const errRes = await app.inject({ url: '/api/test-force-5xx' });
    assert.equal(errRes.statusCode, 500);
  }
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(telegramAlerts.some((a) => /5xx/i.test(a.body.text)), '5xx spike must trigger Telegram alert');

  // 7. Cloudflare SLINK_ORIGIN_SECRET Server Edge Enforcement + Health Exemptions
  const edgeApp = await buildServer({
    pool: null,
    logger: false,
    env: { NODE_ENV: 'test', SLINK_ORIGIN_SECRET: 'cf-tunnel-shared-secret-value-123' },
  });
  t.after(async () => edgeApp.close());
  assert.equal((await edgeApp.inject({ url: '/health' })).statusCode, 200);
  assert.equal((await edgeApp.inject({ url: '/api/health' })).statusCode, 200);
  assert.equal((await edgeApp.inject({ url: '/api/platform-public' })).statusCode, 403);
  assert.equal((await edgeApp.inject({ url: '/api/platform-public', headers: { 'x-slink-origin-secret': 'wrong-secret' } })).statusCode, 403);
  assert.equal((await edgeApp.inject({ url: '/robots.txt', headers: { 'x-slink-origin-secret': 'cf-tunnel-shared-secret-value-123' } })).statusCode, 200);

  // 8. Playwright End-to-End Admin Console Login + TOTP Enrollment + Charts + Drawer + Security Tab
  if (process.env.SLINK_ADMIN_BROWSER_TEST === 'true') {
    const uiAdmin = await register('super-sec-ui@slink.invalid', 'UI Admin Store');
    await runtime.pool.query('RESET ROLE');
    await runtime.pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [uiAdmin.userId]);
    await runtime.pool.query("INSERT INTO platform_admins (user_id, role) VALUES ($1, 'super')", [uiAdmin.userId]);

    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const { loadPlaywright, launchBrowser } = require('../../e2e/commercial-responsive');
    const browser = await launchBrowser(loadPlaywright().chromium);
    try {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      // Redirect unauthenticated to dedicated login gate
      await page.goto(`${origin}/quan-tri-noi-bo`);
      await page.waitForURL('**/quan-tri-noi-bo/dang-nhap');
      await page.locator('#login-email').fill('super-sec-ui@slink.invalid');
      await page.locator('#login-password').fill('Strong-Password-12345!');
      await page.locator('#login-submit').click();

      // Reaches 2FA TOTP Enrollment Gate
      await page.waitForURL(`${origin}/quan-tri-noi-bo`);
      await page.locator('#totp-setup-btn').waitFor({ state: 'visible' });
      await page.locator('#totp-setup-btn').click();
      await page.locator('#totp-qr-wrap svg').waitFor({ state: 'visible' });
      const uiSecret = (await page.locator('#totp-secret-code').textContent()).trim();
      const uiCode = computeTotp(uiSecret, Math.floor(Date.now() / 30_000));
      await page.locator('#totp-enable-code').fill(uiCode);
      await page.locator('#totp-enable-form button[type="submit"]').click();

      // Check the overview and then load the dedicated stores list.
      await page.locator('.ops-overview [data-stores]').waitFor({ state: 'visible' });
      await page.locator('.ops-bars').waitFor({ state: 'visible' });
      await page.locator('[data-tab="stores"]').click();
      await page.locator('#list .row').first().waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

      // Open slide-over detail drawer
      await page.getByRole('button', { name: 'Chi tiết' }).first().click();
      await page.locator('#drawer .drawer-panel').waitFor({ state: 'visible' });
      await page.locator('#drawer-close').click();

      // Navigate to Traction & inspect charts on mobile 390x844 too
      await page.locator('[data-tab="traction"]').click();
      await page.locator('.ops-svg-chart').first().waitFor({ state: 'visible' });
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

      // Verify Security & Kill-Switch via the compact mobile menu
      await page.locator('#sidebar-toggle').click();
      await page.locator('[data-tab="security"]').click();
      await page.locator('#reset-killswitch-btn').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

      // Logout clears admin gate
      assert.equal(await page.locator('#sidebar-nav').isVisible(), false);
      await page.locator('#sidebar-toggle').click();
      await page.locator('#logout-btn').click();
      await page.waitForURL('**/quan-tri-noi-bo/dang-nhap');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally {
      await browser.close();
    }
  }
});
