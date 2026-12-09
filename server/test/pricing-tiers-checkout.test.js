'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { buildServer } = require('../index');
const { openPGliteRuntime } = require('../pglite-runtime');
const { makePayosSubscriptions } = require('../providers/payos-subscriptions');

test('subscription tiers support Free / Pro (99k, 990k) / Business (179k, 1779k) across payOS and VietQR + promo', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-tiers-'));
  const db = await openPGliteRuntime({ dataDirectory: dir, migrationsDirectory: path.join(__dirname, '..', 'migrations') });
  const key = 'tier-fixture-checksum-key';
  const env = {
    NODE_ENV: 'test',
    DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
    PUBLIC_ORIGIN: 'https://slink.invalid',
    SLINK_PAYOS_SUBSCRIPTIONS_ENABLED: 'true',
    SLINK_SUPER_ADMIN_EMAILS: 'super-tiers@slink.invalid',
    SLINK_ADMIN_OTP_SECRET: ['fixture', 'tier', 'otp', 'secret', 'for', 'test', 'only'].join('-'),
    SLINK_PAYOS_CLIENT_ID: 'tier-client',
    SLINK_PAYOS_API_KEY: 'tier-api',
    SLINK_PAYOS_CHECKSUM_KEY: key,
  };
  const signature = (data) => createHmac('sha256', key)
    .update(Object.keys(data).sort().map((k) => k + '=' + data[k]).join('&'))
    .digest('hex');

  let linkSeq = 0;
  const provider = makePayosSubscriptions(env, async (_url, options) => {
    const body = JSON.parse(options.body);
    linkSeq++;
    const linkId = String(linkSeq).padStart(32, 'a');
    const data = {
      id: linkId,
      paymentLinkId: linkId,
      checkoutUrl: 'https://pay.payos.vn/web/' + linkId,
      amount: body.amount,
      orderCode: body.orderCode,
      currency: 'VND',
      status: 'PENDING',
    };
    return { ok: true, json: async () => ({ code: '00', data, signature: signature(data) }) };
  });

  let otp;
  const app = await buildServer({
    pool: db.pool,
    env,
    subscriptionPayos: provider,
    logger: false,
    sendAdminOtp: async (_env, _email, _subject, body) => {
      otp = body.match(/\b\d{6}\b/)[0];
      return { delivered: true };
    },
  });
  t.after(async () => {
    await app.close();
    await db.pool.end();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const request = (method, url, headers = {}, payload = undefined) => app.inject({ method, url, headers, payload });
  async function register(email, ip) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: ip,
      headers: { origin: env.PUBLIC_ORIGIN },
      payload: { email, password: 'Fixture-password-123!', displayName: email, storeName: `Shop ${email}` },
    });
    assert.equal(res.statusCode, 201, res.body);
    const cookies = res.headers['set-cookie'].map((text) => text.split(';')[0]);
    const cookie = cookies.join('; ');
    const csrf = cookies.find((c) => c.startsWith('slink_csrf=')).split('=')[1];
    return {
      userId: res.json().user.id,
      storeId: res.json().stores[0].id,
      headers: { origin: env.PUBLIC_ORIGIN, cookie, 'x-csrf-token': csrf },
    };
  }

  // 1. Default public bootstrap returns the 4 canonical plans even before any DB pricing row is inserted
  const boot = await request('GET', '/api/platform/bootstrap');
  assert.equal(boot.statusCode, 200);
  const pubPlans = boot.json().pricing.plans;
  assert.equal(pubPlans.length, 4);
  assert.deepEqual(
    pubPlans.map((p) => [p.code, p.tier, p.months, p.promoVnd ?? p.priceVnd]),
    [
      ['pro_monthly', 'pro', 1, 99000],
      ['pro_yearly', 'pro', 12, 990000],
      ['business_monthly', 'business', 1, 179000],
      ['business_yearly', 'business', 12, 1779000],
    ]
  );

  // 2. Owner checks out Pro Yearly (990,000 VND) then upgrades to Business Yearly (1,779,000 VND) via payOS
  const owner = await register('tiers-owner@slink.invalid', '198.51.100.11');
  const checkoutUrl = `/api/stores/${owner.storeId}/subscription-checkout`;

  const proYearOrder = await request('POST', checkoutUrl, owner.headers, {
    requestId: randomUUID(),
    months: 12,
    tier: 'pro',
    planCode: 'pro_yearly',
    expectedAmount: 990000,
  });
  assert.equal(proYearOrder.statusCode, 200, proYearOrder.body);
  assert.equal(proYearOrder.json().tier, 'pro');
  assert.equal(proYearOrder.json().planCode, 'pro_yearly');
  assert.equal(proYearOrder.json().amount, 990000);

  const proLinkId = proYearOrder.json().checkoutUrl.split('/').pop();
  const proWebhookData = { orderCode: proYearOrder.json().orderCode, paymentLinkId: proLinkId, reference: 'PAY-PRO-YR', amount: 990000, currency: 'VND', code: '00' };
  const proHook = await request('POST', '/api/webhooks/payos-subscriptions', {}, { code: '00', success: true, data: proWebhookData, signature: signature(proWebhookData) });
  assert.equal(proHook.json().status, 'paid');

  const st1 = (await request('GET', `/api/stores/${owner.storeId}/subscription-status`, owner.headers)).json();
  assert.equal(st1.plan, 'pro');
  assert.ok(st1.daysLeft >= 355);

  const bizYearOrder = await request('POST', checkoutUrl, owner.headers, {
    requestId: randomUUID(),
    months: 12,
    tier: 'business',
    planCode: 'business_yearly',
    expectedAmount: 1779000,
  });
  assert.equal(bizYearOrder.statusCode, 200, bizYearOrder.body);
  assert.equal(bizYearOrder.json().tier, 'business');
  assert.equal(bizYearOrder.json().planCode, 'business_yearly');

  const bizLinkId = bizYearOrder.json().checkoutUrl.split('/').pop();
  const bizWebhookData = { orderCode: bizYearOrder.json().orderCode, paymentLinkId: bizLinkId, reference: 'PAY-BIZ-YR', amount: 1779000, currency: 'VND', code: '00' };
  const bizHook = await request('POST', '/api/webhooks/payos-subscriptions', {}, { code: '00', success: true, data: bizWebhookData, signature: signature(bizWebhookData) });
  assert.equal(bizHook.json().status, 'paid');

  const st2 = (await request('GET', `/api/stores/${owner.storeId}/subscription-status`, owner.headers)).json();
  assert.equal(st2.plan, 'business');
  assert.equal(st2.tier, 'business');
  assert.ok(st2.daysLeft >= 700, `expected stacked duration >= 700 days, got ${st2.daysLeft}`);

  // 3. Backward-compatible legacy payload without tier/planCode works cleanly on another store
  const legacyOwner = await register('tiers-legacy@slink.invalid', '198.51.100.12');
  const legacyOrder = await request('POST', `/api/stores/${legacyOwner.storeId}/subscription-checkout`, legacyOwner.headers, {
    requestId: randomUUID(),
    months: 1,
    expectedAmount: 99000,
  });
  assert.equal(legacyOrder.statusCode, 200, legacyOrder.body);
  assert.equal(legacyOrder.json().tier, 'pro');

  // 4. VietQR checkout for Business Yearly (1,779,000 VND) + Promo Code SLINK20 (20% off -> 1,423,200 VND) + Admin approve
  const admin = await register('super-tiers@slink.invalid', '198.51.100.13');
  await db.pool.query('RESET ROLE');
  await db.pool.query('UPDATE public.users SET email_verified_at = now() WHERE id = $1', [admin.userId]);
  await db.pool.query(
    `INSERT INTO public.platform_admins (user_id, role, enabled) VALUES ($1, 'super', true)
     ON CONFLICT (user_id) DO UPDATE SET role = 'super', enabled = true`,
    [admin.userId]
  );
  const otpReq = await request('POST', '/api/platform/session/request', admin.headers, {});
  assert.equal(otpReq.statusCode, 200, otpReq.body);
  const otpVer = await request('POST', '/api/platform/session/verify', admin.headers, { code: otp });
  assert.equal(otpVer.statusCode, 200, otpVer.body);

  const cfgRes = await request('POST', '/api/platform/config/extended', admin.headers, {
    key: 'vietqr',
    revision: 0,
    value: {
      enabled: true,
      bankBin: '970422',
      bankName: 'MB Bank',
      accountNo: '0999888777',
      accountName: 'CONG TY SLINK',
      transferPrefix: 'SLK',
      note: 'Chuyển đúng nội dung.',
    },
    reason: 'Enable VietQR in test',
  });
  assert.equal(cfgRes.statusCode, 200, cfgRes.body);
  const promoRes = await request('POST', '/api/platform/promos', admin.headers, {
    code: 'SLINK20',
    discountType: 'percent',
    discountValue: 20,
    maxUses: 10,
    validUntil: new Date(Date.now() + 86_400_000).toISOString(),
    note: '20% off',
  });
  assert.equal(promoRes.statusCode, 200, promoRes.body);

  const promoPreview = await request('POST', `/api/stores/${legacyOwner.storeId}/promo-preview`, legacyOwner.headers, {
    code: 'SLINK20',
    amountVnd: 1779000,
  });
  assert.equal(promoPreview.statusCode, 200, promoPreview.body);
  assert.equal(promoPreview.json().discountValue, 20);
  assert.equal(promoPreview.json().finalAmountVnd, '1423200');

  const qrRes = await request('POST', `/api/stores/${legacyOwner.storeId}/vietqr-orders`, legacyOwner.headers, {
    months: 12,
    tier: 'business',
    planCode: 'business_yearly',
    promoCode: 'SLINK20',
  });
  assert.equal(qrRes.statusCode, 200, qrRes.body);
  assert.equal(qrRes.json().order.plan_tier, 'business');
  assert.equal(qrRes.json().order.plan_code, 'business_yearly');
  assert.equal(qrRes.json().order.amount_vnd, '1423200');

  const approve = await request('POST', `/api/platform/vietqr-orders/${qrRes.json().order.id}/review`, admin.headers, {
    status: 'approved',
    note: 'Matched MB Bank',
  });
  assert.equal(approve.statusCode, 200, approve.body);

  const legacyStatus = (await request('GET', `/api/stores/${legacyOwner.storeId}/subscription-status`, legacyOwner.headers)).json();
  assert.equal(legacyStatus.plan, 'business');
});
