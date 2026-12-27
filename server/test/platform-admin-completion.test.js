'use strict';

const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { buildServer } = require('../index');
const { withStore, withUser } = require('../db');
const { readPublicConfig, clearPublicConfigCache } = require('../platform-config');
const { openPGliteRuntime } = require('../pglite-runtime');
const { makePayosSubscriptions } = require('../providers/payos-subscriptions');

async function setupEnv(t, extra = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-admin-completion-'));
  const runtime = await openPGliteRuntime({
    dataDirectory: dir,
    migrationsDirectory: path.join(__dirname, '..', 'migrations'),
  });
  let otp;
  const env = {
    NODE_ENV: 'test',
    DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
    PUBLIC_ORIGIN: 'https://slink.invalid',
    SLINK_SUPER_ADMIN_EMAILS: 'super@slink.invalid',
    SLINK_ADMIN_OTP_SECRET: 'fixture-completion-otp-secret-32-chars',
    ...extra.env,
  };
  const app = await buildServer({
    pool: runtime.pool,
    env,
    logger: false,
    subscriptionPayos: extra.subscriptionPayos,
    sendAdminOtp: async (_env, _email, _subject, body) => {
      otp = body.match(/\b\d{6}\b/)[0];
      return { delivered: true };
    },
  });
  t.after(async () => {
    clearPublicConfigCache(runtime.pool);
    await app.close();
    await runtime.pool.end();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function account(email, storeName, remoteAddress = '127.0.0.10') {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress,
      ...(env.PUBLIC_ORIGIN ? { headers: { origin: env.PUBLIC_ORIGIN } } : {}),
      payload: { email, displayName: email.split('@')[0], storeName, password: 'Fixture-password-123!' },
    });
    assert.equal(res.statusCode, 201, res.body);
    const cookies = res.headers['set-cookie'].map((entry) => entry.split(';')[0]);
    const body = res.json();
    return {
      userId: body.user.id,
      storeId: body.stores[0].id,
      remoteAddress,
      headers: {
        ...(env.PUBLIC_ORIGIN ? { origin: env.PUBLIC_ORIGIN } : {}),
        cookie: cookies.join('; '),
        'x-csrf-token': cookies.find((c) => c.startsWith('slink_csrf=')).split('=')[1],
      },
    };
  }

  async function verifyAdmin(actor) {
    assert.equal((await app.inject({ method: 'POST', url: '/api/platform/session/request', headers: actor.headers, remoteAddress: actor.remoteAddress, payload: {} })).statusCode, 200);
    assert.equal((await app.inject({ method: 'POST', url: '/api/platform/session/verify', headers: actor.headers, remoteAddress: actor.remoteAddress, payload: { code: otp } })).statusCode, 200);
  }

  return { app, runtime, env, account, verifyAdmin, getOtp: () => otp };
}

test('RAM config cache + clear cache, AI anomaly flagging, and isolated demo-reset', async (t) => {
  const { app, runtime, account, verifyAdmin } = await setupEnv(t);
  const superAdmin = await account('super@slink.invalid', 'Admin Shop', '127.0.0.2');
  const opsAdmin = await account('ops@slink.invalid', 'Ops Shop', '127.0.0.3');
  const realMerchant = await account('real@slink.invalid', 'Real Shop', '127.0.0.4');
  const demoMerchant = await account('demo@slink.invalid', 'Demo Sandbox Shop', '127.0.0.5');

  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('UPDATE users SET email_verified_at = now()');
  await runtime.pool.query("INSERT INTO platform_admins(user_id, role) VALUES ($1, 'super'), ($2, 'ops')", [superAdmin.userId, opsAdmin.userId]);
  await runtime.pool.query('UPDATE stores SET is_demo_sandbox = true WHERE id = $1', [demoMerchant.storeId]);
  await verifyAdmin(superAdmin);
  await verifyAdmin(opsAdmin);

  // sLink_app must NOT be able to flip is_demo_sandbox on any store
  await assert.rejects(
    withStore(runtime.pool, realMerchant.userId, realMerchant.storeId, (client) =>
      client.query('UPDATE stores SET is_demo_sandbox = true WHERE id = $1', [realMerchant.storeId])
    ),
    /store_sandbox_immutable/
  );

  // Warm config cache, mutate SQL directly (bypassing settings API), verify cache serves old value until cleared
  const firstPublic = await app.inject({ url: '/api/platform-public' });
  assert.equal(firstPublic.statusCode, 200);
  assert.equal(firstPublic.json().banner, '');

  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query("INSERT INTO platform_config(key, value) VALUES ('banner', $1::jsonb)", [
    JSON.stringify({ enabled: true, message: 'Banner từ cache' }),
  ]);
  // Cache hit returns old banner within TTL
  assert.equal((await readPublicConfig(runtime.pool)).banner, undefined);

  // Ops cannot clear cache; Super Admin can
  assert.equal((await app.inject({
    method: 'POST', url: '/api/platform/cache/clear', headers: opsAdmin.headers, remoteAddress: opsAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Thử xóa cache', confirmation: 'XAC NHAN' },
  })).statusCode, 403);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/platform/cache/clear', headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Xóa cache sau khi cập nhật DB', confirmation: 'XAC NHAN' },
  })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/platform-public' })).json().banner, 'Banner từ cache');

  // AI usage anomaly flagging
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query("INSERT INTO platform_config(key, value) VALUES ('ai-invoice', $1::jsonb)", [
    JSON.stringify({ enabled: true, prompt: 'OK', model: '', fallback: '', maxTokens: 1024, inputPerMillionVnd: 10000, outputPerMillionVnd: 20000 }),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  await runtime.pool.query(
    `INSERT INTO platform_ai_usage(store_id, day, task, calls, input_tokens, output_tokens)
     VALUES ($1, $2, 'ai-invoice', 12, 1000, 1000), ($3, $2, 'ai-invoice', 150, 20000, 10000)`,
    [realMerchant.storeId, today, demoMerchant.storeId]
  );
  const aiUsage = (await app.inject({ url: '/api/platform/ai-usage', headers: opsAdmin.headers, remoteAddress: opsAdmin.remoteAddress })).json().items;
  assert.equal(aiUsage.find((r) => r.store_id === demoMerchant.storeId).is_anomalous, true);
  assert.equal(aiUsage.find((r) => r.store_id === realMerchant.storeId).is_anomalous, false);

  // Demo reset rejects real store, succeeds for isolated sandbox store (ops & super)
  const resetReal = await app.inject({
    method: 'POST', url: `/api/platform/stores/${realMerchant.storeId}/demo-reset`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Thử reset cửa hàng thật', confirmation: 'XAC NHAN' },
  });
  assert.equal(resetReal.statusCode, 400);
  assert.equal(resetReal.json().error.code, 'demo_reset_not_sandbox');

  // Seed order & customer inside both real store & demo store
  for (const merchant of [realMerchant, demoMerchant]) {
    const whRes = await app.inject({ url: `/api/stores/${merchant.storeId}/warehouses?view=picker`, headers: merchant.headers, remoteAddress: merchant.remoteAddress });
    const warehouseId = whRes.json().warehouses.find((w) => w.is_default).id;
    const prodRes = await app.inject({
      method: 'POST', url: `/api/stores/${merchant.storeId}/products/import`, headers: { ...merchant.headers, 'idempotency-key': randomUUID() }, remoteAddress: merchant.remoteAddress,
      payload: { items: [{ sku: 'SP-01', name: 'Sản phẩm 1', salePriceVnd: 50000, costVnd: 30000, openingQuantity: '10' }] },
    });
    assert.equal(prodRes.statusCode, 201, prodRes.body);
    const productId = (await app.inject({ url: `/api/stores/${merchant.storeId}/products?limit=10`, headers: merchant.headers, remoteAddress: merchant.remoteAddress })).json().products[0].id;
    const custRes = await app.inject({
      method: 'POST', url: `/api/stores/${merchant.storeId}/customers`, headers: merchant.headers, remoteAddress: merchant.remoteAddress,
      payload: { name: 'Khách Demo', phone: '0901234567' },
    });
    assert.equal(custRes.statusCode, 201, custRes.body);
    const openRes = await app.inject({
      method: 'POST', url: `/api/stores/${merchant.storeId}/cash-register/open`, headers: { ...merchant.headers, 'idempotency-key': randomUUID() }, remoteAddress: merchant.remoteAddress,
      payload: { openingFloatVnd: '100000' },
    });
    assert.equal(openRes.statusCode, 201, openRes.body);
    const saleRes = await app.inject({
      method: 'POST', url: `/api/stores/${merchant.storeId}/sales`, headers: { ...merchant.headers, 'idempotency-key': randomUUID() }, remoteAddress: merchant.remoteAddress,
      payload: {
        warehouseId, customerId: custRes.json().customer.id,
        items: [{ productId, quantity: 1 }],
        totalVnd: '50000', amountReceivedVnd: '50000', method: 'cash',
      },
    });
    assert.equal(saleRes.statusCode, 201, saleRes.body);
  }

  const resetDemo = await app.inject({
    method: 'POST', url: `/api/platform/stores/${demoMerchant.storeId}/demo-reset`, headers: opsAdmin.headers, remoteAddress: opsAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Đặt lại cửa hàng demo sau phiên thử', confirmation: 'XAC NHAN' },
  });
  assert.equal(resetDemo.statusCode, 200, resetDemo.body);
  assert.equal(resetDemo.json().demoReset, true);

  await runtime.pool.query('RESET ROLE');
  assert.equal((await runtime.pool.query('SELECT count(*)::int AS c FROM orders WHERE store_id = $1', [demoMerchant.storeId])).rows[0].c, 0);
  assert.equal((await runtime.pool.query('SELECT count(*)::int AS c FROM customers WHERE store_id = $1', [demoMerchant.storeId])).rows[0].c, 0);
  assert.equal((await runtime.pool.query('SELECT on_hand::text FROM inventory_balances WHERE store_id = $1', [demoMerchant.storeId])).rows[0].on_hand, '20.000');
  // Real store data must stay intact
  assert.equal((await runtime.pool.query('SELECT count(*)::int AS c FROM orders WHERE store_id = $1', [realMerchant.storeId])).rows[0].c, 1);
  assert.equal((await runtime.pool.query('SELECT count(*)::int AS c FROM customers WHERE store_id = $1', [realMerchant.storeId])).rows[0].c, 1);
});

test('Data erasure execution anonymizes PII while preserving accounting records', async (t) => {
  const { app, runtime, account, verifyAdmin } = await setupEnv(t);
  const superAdmin = await account('super@slink.invalid', 'Admin Shop', '127.0.0.2');
  const opsAdmin = await account('ops@slink.invalid', 'Ops Shop', '127.0.0.3');
  const victim = await account('victim@slink.invalid', 'Victim Retail Store', '127.0.0.4');
  const staff = await account('staff@slink.invalid', 'Staff Own Shop', '127.0.0.5');

  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('UPDATE users SET email_verified_at = now()');
  await runtime.pool.query("INSERT INTO platform_admins(user_id, role) VALUES ($1, 'super'), ($2, 'ops')", [superAdmin.userId, opsAdmin.userId]);
  await verifyAdmin(superAdmin);
  await verifyAdmin(opsAdmin);

  // Create customer, supplier, product, order in victim's store
  const custRes = await app.inject({
    method: 'POST', url: `/api/stores/${victim.storeId}/customers`, headers: victim.headers, remoteAddress: victim.remoteAddress,
    payload: { name: 'Nguyễn Văn PII', phone: '0988777666', email: 'khach@example.invalid', shippingAddress: '123 Đường Riêng Tư' },
  });
  assert.equal(custRes.statusCode, 201, custRes.body);
  const cust = custRes.json().customer;
  const whVictim = (await app.inject({ url: `/api/stores/${victim.storeId}/warehouses?view=picker`, headers: victim.headers, remoteAddress: victim.remoteAddress })).json().warehouses.find((w) => w.is_default).id;
  const prodImport = await app.inject({
    method: 'POST', url: `/api/stores/${victim.storeId}/products/import`, headers: { ...victim.headers, 'idempotency-key': randomUUID() }, remoteAddress: victim.remoteAddress,
    payload: { items: [{ sku: 'SKU-PII', name: 'Sản phẩm Kế toán', salePriceVnd: 100000, costVnd: 50000, openingQuantity: '10' }] },
  });
  assert.equal(prodImport.statusCode, 201, prodImport.body);
  const prod = (await app.inject({ url: `/api/stores/${victim.storeId}/products?limit=10`, headers: victim.headers, remoteAddress: victim.remoteAddress })).json().products[0];
  const sale = await app.inject({
    method: 'POST', url: `/api/stores/${victim.storeId}/sales`, headers: { ...victim.headers, 'idempotency-key': randomUUID() }, remoteAddress: victim.remoteAddress,
    payload: {
      warehouseId: whVictim, customerId: cust.id,
      items: [{ productId: prod.id, quantity: 2 }],
      totalVnd: '200000', amountReceivedVnd: '200000', method: 'bank_transfer',
    },
  });
  assert.equal(sale.statusCode, 201, sale.body);

  // Submit store erasure & account erasure requests
  const storeEraseReq = (await app.inject({
    method: 'POST', url: '/api/privacy/requests', headers: victim.headers, remoteAddress: victim.remoteAddress,
    payload: { kind: 'erase-store', storeId: victim.storeId, key: randomUUID(), note: 'Xóa PII cửa hàng' },
  })).json();
  const acctEraseReq = (await app.inject({
    method: 'POST', url: '/api/privacy/requests', headers: staff.headers, remoteAddress: staff.remoteAddress,
    payload: { kind: 'erase-account', key: randomUUID(), note: 'Xóa tài khoản cá nhân' },
  })).json();

  // Review -> approved for both
  for (const reqItem of [storeEraseReq, acctEraseReq]) {
    const rev1 = await app.inject({
      method: 'POST', url: `/api/platform/privacy-requests/${reqItem.id}/review`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
      payload: { requestId: randomUUID(), reason: 'Tiếp nhận', confirmation: 'XAC NHAN', revision: reqItem.revision, status: 'reviewing' },
    });
    assert.equal(rev1.statusCode, 200);
    const rev2 = await app.inject({
      method: 'POST', url: `/api/platform/privacy-requests/${reqItem.id}/review`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
      payload: { requestId: randomUUID(), reason: 'Đủ điều kiện xóa', confirmation: 'XAC NHAN', revision: rev1.json().revision, status: 'approved' },
    });
    assert.equal(rev2.statusCode, 200);
  }

  // Ops cannot execute erasure
  assert.equal((await app.inject({
    method: 'POST', url: `/api/platform/privacy-requests/${storeEraseReq.id}/execute-erasure`, headers: opsAdmin.headers, remoteAddress: opsAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Thử xóa', confirmation: 'XAC NHAN', revision: 2, reply: 'Đã xóa xong', evidenceRef: 'DEL-2026-01' },
  })).statusCode, 403);

  // Super Admin executes store erasure
  const execStore = await app.inject({
    method: 'POST', url: `/api/platform/privacy-requests/${storeEraseReq.id}/execute-erasure`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: {
      requestId: randomUUID(), reason: 'Thực thi xóa PII cửa hàng và giữ sổ kế toán', confirmation: 'XAC NHAN',
      revision: 2, reply: 'Đã ẩn danh PII khách hàng và đóng cửa hàng. Sổ kế toán được giữ theo quy định.',
      evidenceRef: 'ERASURE-STORE-2026-01',
    },
  });
  assert.equal(execStore.statusCode, 200, execStore.body);
  assert.equal(execStore.json().state, 'fulfilled');
  assert.equal(execStore.json().erasedPii, true);

  // Super Admin executes account erasure on staff
  const execAccount = await app.inject({
    method: 'POST', url: `/api/platform/privacy-requests/${acctEraseReq.id}/execute-erasure`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: {
      requestId: randomUUID(), reason: 'Thực thi xóa PII tài khoản', confirmation: 'XAC NHAN',
      revision: 2, reply: 'Đã ẩn danh thông tin tài khoản và thu hồi toàn bộ phiên.',
      evidenceRef: 'ERASURE-ACCT-2026-01',
    },
  });
  assert.equal(execAccount.statusCode, 200, execAccount.body);
  assert.equal(execAccount.json().state, 'fulfilled');

  await runtime.pool.query('RESET ROLE');
  const erasedCustomer = (await runtime.pool.query('SELECT name, phone, email, shipping_address, status FROM customers WHERE id = $1', [cust.id])).rows[0];
  assert.equal(erasedCustomer.name, 'Khách hàng đã xóa');
  assert.equal(erasedCustomer.phone, null);
  assert.equal(erasedCustomer.email, null);
  assert.equal(erasedCustomer.shipping_address, '');
  assert.equal(erasedCustomer.status, 'archived');

  const preservedOrders = (await runtime.pool.query('SELECT count(*)::int AS c, sum(total_vnd)::text AS total FROM orders WHERE store_id = $1', [victim.storeId])).rows[0];
  assert.equal(preservedOrders.c, 1);
  assert.equal(preservedOrders.total, '200000');

  const erasedUser = (await runtime.pool.query('SELECT email, display_name, status FROM users WHERE id = $1', [staff.userId])).rows[0];
  assert.match(erasedUser.email, /@deleted\.slink\.invalid$/);
  assert.equal(erasedUser.display_name, 'Tài khoản đã xóa');
  assert.equal(erasedUser.status, 'disabled');
});

test('Soft downgrade enforces device sync limit with offline grace period and payOS applies referral rewards + cancel + same_device check', async (t) => {
  const key = 'completion-payos-checksum';
  const linkId = 'abcdefabcdefabcdefabcdefabcdef12';
  const signature = (data) => createHmac('sha256', key)
    .update(Object.keys(data).sort().map((k) => `${k}=${data[k]}`).join('&')).digest('hex');

  let linkCalls = 0;
  const { app, runtime, account, verifyAdmin } = await setupEnv(t, {
    env: {
      SLINK_PAYOS_SUBSCRIPTIONS_ENABLED: 'true',
      SLINK_PAYOS_CLIENT_ID: 'client',
      SLINK_PAYOS_API_KEY: 'api',
      SLINK_PAYOS_CHECKSUM_KEY: key,
    },
    subscriptionPayos: makePayosSubscriptions({
      PUBLIC_ORIGIN: 'https://slink.invalid',
      SLINK_PAYOS_CLIENT_ID: 'client',
      SLINK_PAYOS_API_KEY: 'api',
      SLINK_PAYOS_CHECKSUM_KEY: key,
    }, async (url, options) => {
      assert.equal(options.method, 'POST');
      linkCalls++;
      const req = JSON.parse(options.body);
      const lid = linkCalls === 1 ? linkId : '11112222333344445555666677778888';
      const data = { checkoutUrl: 'https://pay.payos.vn/web/' + lid, paymentLinkId: lid, orderCode: req.orderCode, currency: 'VND', amount: req.amount };
      return { ok: true, json: async () => ({ code: '00', data, signature: signature(data) }) };
    }),
  });

  const superAdmin = await account('super@slink.invalid', 'Admin Shop', '127.0.0.2');
  const referrer = await account('referrer@slink.invalid', 'Referrer Shop', '127.0.0.3');
  const inviteeSameDevice = await account('invitee1@slink.invalid', 'Invitee Same Device', '127.0.0.4');
  const inviteeClean = await account('invitee2@slink.invalid', 'Invitee Clean', '127.0.0.5');

  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('UPDATE users SET email_verified_at = now()');
  await runtime.pool.query("INSERT INTO platform_admins(user_id, role) VALUES ($1, 'super')", [superAdmin.userId]);
  await verifyAdmin(superAdmin);

  // Configure pricing with device sync limit & referral rules (1 shop needed -> 40% for 3 months)
  assert.equal((await app.inject({
    method: 'POST', url: '/api/platform/settings', headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: {
      requestId: randomUUID(), reason: 'Cấu hình giá và giới hạn thiết bị', confirmation: 'XAC NHAN',
      key: 'pricing', revision: 0,
      value: {
        plans: [{ months: 1, priceVnd: 100000, description: '' }, { months: 6, priceVnd: 500000, description: '' }, { months: 12, priceVnd: 900000, description: '' }],
        trialDays: 0, enforceAiQuota: false, enforceAccountingExport: false, enforceDeviceSyncLimit: true,
        trialAi: 30, proAi: 300, freeAi: 0, maxFreeDevices: 1, maxProDevices: 5, aiAnomalyCalls: 100, aiAnomalyCostVnd: 100000,
      },
    },
  })).statusCode, 200);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/platform/settings', headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: {
      requestId: randomUUID(), reason: 'Cấu hình chương trình giới thiệu', confirmation: 'XAC NHAN',
      key: 'referral', revision: 0, value: { shops: 1, percent: 40, months: 3 },
    },
  })).statusCode, 200);

  // Give referrer Pro for 2 days so we can test soft downgrade + device sync + offline grace
  const twoDaysLater = new Date(Date.now() + 2 * 86400_000).toISOString();
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('INSERT INTO platform_store_access(store_id, pro_until) VALUES($1, $2)', [referrer.storeId, twoDaysLater]);

  const refWh = (await app.inject({ url: `/api/stores/${referrer.storeId}/warehouses?view=picker`, headers: referrer.headers, remoteAddress: referrer.remoteAddress })).json().warehouses.find((w) => w.is_default).id;
  const refProdImp = await app.inject({
    method: 'POST', url: `/api/stores/${referrer.storeId}/products/import`, headers: { ...referrer.headers, 'idempotency-key': randomUUID() }, remoteAddress: referrer.remoteAddress,
    payload: { items: [{ sku: 'REF-1', name: 'Sản phẩm Sync', salePriceVnd: 50000, costVnd: 20000, openingQuantity: '20' }] },
  });
  assert.equal(refProdImp.statusCode, 201, refProdImp.body);
  const refProd = (await app.inject({ url: `/api/stores/${referrer.storeId}/products?limit=10`, headers: referrer.headers, remoteAddress: referrer.remoteAddress })).json().products[0];

  const dev1 = randomUUID();
  const dev2 = randomUUID();
  const dev3 = randomUUID();
  const postOfflineSale = (merchant, warehouseId, productId, deviceId, occurredAt) => app.inject({
    method: 'POST', url: `/api/stores/${merchant.storeId}/sales`, headers: { ...merchant.headers, 'idempotency-key': randomUUID() }, remoteAddress: merchant.remoteAddress,
    payload: {
      warehouseId,
      items: [{ productId, quantity: 1, expectedUnitPriceVnd: '50000' }],
      totalVnd: '50000', amountReceivedVnd: '50000', method: 'bank_transfer',
      offline: { actorUserId: merchant.userId, deviceId, occurredAt },
    },
  });

  // While Pro: dev1 and dev2 both allowed
  assert.equal((await postOfflineSale(referrer, refWh, refProd.id, dev1, new Date(Date.now() - 3 * 86400_000).toISOString())).statusCode, 201);
  assert.equal((await postOfflineSale(referrer, refWh, refProd.id, dev2, new Date(Date.now() - 2 * 86400_000).toISOString())).statusCode, 201);

  // Soft-downgrade: expire Pro 2 hours ago while keeping past Pro window before 2 hours ago
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query("UPDATE platform_store_access SET pro_until = now() - interval '2 hours' WHERE store_id = $1", [referrer.storeId]);

  // Existing device (dev1) still syncs after downgrade
  assert.equal((await postOfflineSale(referrer, refWh, refProd.id, dev1, new Date().toISOString())).statusCode, 201);
  // New device (dev3) with current timestamp after downgrade is blocked (free limit = 1, count already 2)
  const blockedSync = await postOfflineSale(referrer, refWh, refProd.id, dev3, new Date().toISOString());
  assert.equal(blockedSync.statusCode, 402, blockedSync.body);
  assert.equal(blockedSync.json().error.code, 'device_limit_reached');
  // Offline grace period: dev3 receipt created 5 hours ago (when Pro was still active!) IS allowed to sync
  assert.equal((await postOfflineSale(referrer, refWh, refProd.id, dev3, new Date(Date.now() - 5 * 3600_000).toISOString())).statusCode, 201);

  // Fraud check: same_device blocks referral approval
  const sameWh = (await app.inject({ url: `/api/stores/${inviteeSameDevice.storeId}/warehouses?view=picker`, headers: inviteeSameDevice.headers, remoteAddress: inviteeSameDevice.remoteAddress })).json().warehouses.find((w) => w.is_default).id;
  const sameProdImp = await app.inject({
    method: 'POST', url: `/api/stores/${inviteeSameDevice.storeId}/products/import`, headers: { ...inviteeSameDevice.headers, 'idempotency-key': randomUUID() }, remoteAddress: inviteeSameDevice.remoteAddress,
    payload: { items: [{ sku: 'SAME-1', name: 'SP Cùng Máy', salePriceVnd: 50000, costVnd: 20000, openingQuantity: '10' }] },
  });
  assert.equal(sameProdImp.statusCode, 201, sameProdImp.body);
  const sameProd = (await app.inject({ url: `/api/stores/${inviteeSameDevice.storeId}/products?limit=10`, headers: inviteeSameDevice.headers, remoteAddress: inviteeSameDevice.remoteAddress })).json().products[0];
  assert.equal((await postOfflineSale(inviteeSameDevice, sameWh, sameProd.id, dev1, new Date().toISOString())).statusCode, 201);

  await app.inject({
    method: 'POST', url: `/api/platform/stores/${inviteeSameDevice.storeId}/referral`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Gắn giới thiệu thử trùng thiết bị', confirmation: 'XAC NHAN', referrerId: referrer.storeId },
  });
  await app.inject({
    method: 'POST', url: `/api/platform/stores/${inviteeClean.storeId}/referral`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Gắn giới thiệu hợp lệ', confirmation: 'XAC NHAN', referrerId: referrer.storeId },
  });
  // Make both invitees look paid and 7-days active in DB to isolate same_device check
  await runtime.pool.query('RESET ROLE');
  for (const inv of [inviteeSameDevice, inviteeClean]) {
    await runtime.pool.query('INSERT INTO platform_subscription_payments(store_id, reference, amount_vnd, months, resulting_pro_until) VALUES($1, $2, 100000, 1, now())', [inv.storeId, 'INV-' + inv.storeId.slice(0, 8)]);
    const prodInv = (await runtime.pool.query('SELECT id FROM products WHERE store_id = $1 LIMIT 1', [inv.storeId])).rows[0];
    if (!prodInv) {
      await withStore(runtime.pool, inv.userId, inv.storeId, async (client) => {
        for (let d = 0; d < 7; d++) {
          await client.query(
            `INSERT INTO orders(store_id, order_number, cashier_id, subtotal_vnd, total_vnd, created_at)
             VALUES($1, $2, $3, 10000, 10000, now() + make_interval(days => $4))`,
            [inv.storeId, `ORD-${d}`, inv.userId, d + 1]
          );
        }
      });
    } else {
      await runtime.pool.query(
        `INSERT INTO orders(store_id, order_number, cashier_id, subtotal_vnd, total_vnd, created_at)
         SELECT $1, 'ORD-' || g, $2, 10000, 10000, now() + make_interval(days => g) FROM generate_series(1, 7) g`,
        [inv.storeId, inv.userId]
      );
    }
  }
  const refList = (await app.inject({ url: '/api/platform/referrals', headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress })).json().items;
  assert.equal(refList.find((r) => r.invitee_id === inviteeSameDevice.storeId).same_device, true);
  assert.equal(refList.find((r) => r.invitee_id === inviteeClean.storeId).same_device, false);

  // Approving same_device referral fails; approving clean referral succeeds & grants 40% / 3 months reward
  assert.equal((await app.inject({
    method: 'POST', url: `/api/platform/referrals/${inviteeSameDevice.storeId}/review`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Duyệt thử trùng thiết bị', confirmation: 'XAC NHAN', status: 'approved' },
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'POST', url: `/api/platform/referrals/${inviteeClean.storeId}/review`, headers: superAdmin.headers, remoteAddress: superAdmin.remoteAddress,
    payload: { requestId: randomUUID(), reason: 'Duyệt cửa hàng hợp lệ', confirmation: 'XAC NHAN', status: 'approved' },
  })).statusCode, 200);

  // Referrer GET subscription checkout sees reward & creates 1-month checkout at 60,000 VND (40% off 100,000)
  const billingGet = await app.inject({ url: `/api/stores/${referrer.storeId}/subscription-checkout`, headers: referrer.headers, remoteAddress: referrer.remoteAddress });
  assert.equal(billingGet.statusCode, 200);
  assert.deepEqual(billingGet.json().reward, { percent: 40, monthsLeft: 3 });

  const checkout1 = await app.inject({
    method: 'POST', url: `/api/stores/${referrer.storeId}/subscription-checkout`, headers: referrer.headers, remoteAddress: referrer.remoteAddress,
    payload: { requestId: randomUUID(), months: 1, expectedAmount: 60000 },
  });
  assert.equal(checkout1.statusCode, 200, checkout1.body);
  assert.equal(checkout1.json().amount, 60000);
  assert.equal(checkout1.json().discountPercent, 40);
  assert.equal(checkout1.json().discountMonths, 1);

  // Cancel pending 1-month checkout -> reward still has 3 months left!
  const cancelled = await app.inject({
    method: 'POST', url: `/api/stores/${referrer.storeId}/subscription-checkout/cancel`, headers: referrer.headers, remoteAddress: referrer.remoteAddress,
    payload: { orderCode: checkout1.json().orderCode },
  });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(cancelled.json().status, 'cancelled');

  // Create 6-month checkout with 3 months at 40% off: 500000 - round(500000 * 40 * 3 / (100 * 6)) = 400000 VND
  const checkout6 = await app.inject({
    method: 'POST', url: `/api/stores/${referrer.storeId}/subscription-checkout`, headers: referrer.headers, remoteAddress: referrer.remoteAddress,
    payload: { requestId: randomUUID(), months: 6, expectedAmount: 400000 },
  });
  assert.equal(checkout6.statusCode, 200, checkout6.body);
  assert.equal(checkout6.json().amount, 400000);

  // Settle via payOS webhook -> paid and reward monthsLeft becomes 0
  const whData = {
    orderCode: checkout6.json().orderCode, paymentLinkId: '11112222333344445555666677778888',
    reference: 'PAYOS-REWARD-01', amount: 400000, currency: 'VND', code: '00',
  };
  const wh = await app.inject({
    method: 'POST', url: '/api/webhooks/payos-subscriptions',
    payload: { code: '00', success: true, data: whData, signature: signature(whData) },
  });
  assert.equal(wh.statusCode, 200);
  assert.equal(wh.json().status, 'paid');

  const billingAfter = await app.inject({ url: `/api/stores/${referrer.storeId}/subscription-checkout`, headers: referrer.headers, remoteAddress: referrer.remoteAddress });
  assert.equal(billingAfter.json().reward, null);

  if (process.env.SLINK_ADMIN_BROWSER_TEST === 'true') {
    const { app: uiApp, runtime: uiRuntime, account: uiAccount, verifyAdmin: uiVerify } = await setupEnv(t, {
      env: { PUBLIC_ORIGIN: undefined, SLINK_PAYOS_SUBSCRIPTIONS_ENABLED: 'true', SLINK_PAYOS_CLIENT_ID: 'c', SLINK_PAYOS_API_KEY: 'a', SLINK_PAYOS_CHECKSUM_KEY: 'checksum-key-long-enough' },
      subscriptionPayos: {
        create: async () => ({
          linkId: 'aaaa1111bbbb2222cccc3333dddd4444',
          checkoutUrl: 'https://pay.payos.vn/web/aaaa1111bbbb2222cccc3333dddd4444',
        }),
        recover: async () => ({
          linkId: 'aaaa1111bbbb2222cccc3333dddd4444',
          checkoutUrl: 'https://pay.payos.vn/web/aaaa1111bbbb2222cccc3333dddd4444',
        }),
        webhook: () => null,
      },
    });
    const uiAdmin = await uiAccount('super@slink.invalid', 'Admin Shop UI', '127.0.0.2');
    const uiMerchant = await uiAccount('demo-ui@slink.invalid', 'Sandbox Shop UI', '127.0.0.3');
    await uiRuntime.pool.query('RESET ROLE');
    await uiRuntime.pool.query('UPDATE users SET email_verified_at = now()');
    await uiRuntime.pool.query("INSERT INTO platform_admins(user_id, role) VALUES ($1, 'super')", [uiAdmin.userId]);
    await uiRuntime.pool.query('UPDATE stores SET is_demo_sandbox = true WHERE id = $1', [uiMerchant.storeId]);
    await uiRuntime.pool.query("INSERT INTO platform_referral_rewards(store_id, percent, months_left) VALUES ($1, 40, 2)", [uiMerchant.storeId]);
    await uiRuntime.pool.query("INSERT INTO platform_config(key, value) VALUES ('pricing', $1::jsonb), ('flags', $2::jsonb)", [
      JSON.stringify({ plans: [{ months: 1, priceVnd: 100000 }], trialDays: 0, enforceAiQuota: false, aiAnomalyCalls: 50, aiAnomalyCostVnd: 100000 }),
      JSON.stringify({ orderAi: true, purchaseAi: true, channelAi: true, trainingSamples: true }),
    ]);
    await uiRuntime.pool.query(
      `INSERT INTO platform_ai_usage(store_id, day, task, calls, input_tokens, output_tokens) VALUES ($1, current_date, 'ai-invoice', 75, 1000, 1000)`,
      [uiMerchant.storeId]
    );
    await uiVerify(uiAdmin);

    const origin = await uiApp.listen({ host: '127.0.0.1', port: 0 });
    const { loadPlaywright, launchBrowser } = require('../../e2e/commercial-responsive');
    const browser = await launchBrowser(loadPlaywright().chromium);
    try {
      for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        const adminCtx = await browser.newContext({ viewport });
        await adminCtx.addCookies(uiAdmin.headers.cookie.split('; ').map((p) => { const i = p.indexOf('='); return { name: p.slice(0, i), value: p.slice(i + 1), url: origin }; }));
        const adminPage = await adminCtx.newPage();
        await adminPage.goto(`${origin}/quan-tri-noi-bo`);
        if (viewport.width === 390) await adminPage.locator('#sidebar-toggle').click();
        await adminPage.locator('[data-tab="settings"]').click();
        await adminPage.locator('#clear-cache').waitFor({ state: 'visible' });
        if (viewport.width === 390) await adminPage.locator('#sidebar-toggle').click();
        await adminPage.locator('[data-tab="stores"]').click();
        await adminPage.getByRole('button', { name: 'Reset Demo' }).waitFor({ state: 'visible' });
        if (viewport.width === 390) await adminPage.locator('#sidebar-toggle').click();
        await adminPage.locator('[data-tab="ai-usage"]').click();
        await adminPage.locator('.row.anomaly-alert .anomaly-badge').waitFor({ state: 'visible' });
        assert.equal(await adminPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await adminCtx.close();

        if (viewport.width === 390) {
          const ownerCtx = await browser.newContext({ viewport });
          await ownerCtx.addCookies(uiMerchant.headers.cookie.split('; ').map((p) => { const i = p.indexOf('='); return { name: p.slice(0, i), value: p.slice(i + 1), url: origin }; }));
          const samplePage = await ownerCtx.newPage();
          await samplePage.goto(`${origin}/mau-cai-thien-ai?store=${uiMerchant.storeId}`);
          await samplePage.locator('#sample-task').selectOption('ai-invoice');
          await samplePage.locator('#sample-photo').setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
          await samplePage.locator('#sample-message').getByText(/Chọn ảnh JPEG/).waitFor();
          assert.equal(await samplePage.locator('#sample-photo').evaluate((el) => el.value), '');
          await samplePage.locator('#sample-text').fill('Hóa đơn nhập 1 hộp bút bi');
          await samplePage.locator('input[name="name"]').first().fill('Bút bi');
          await samplePage.locator('#sample-consent').check();
          await samplePage.locator('#sample-submit').click();
          await samplePage.locator('#sample-message').getByText('Đã gửi mẫu.').waitFor();

          const subPage = await ownerCtx.newPage();
          await subPage.goto(`${origin}/goi-slink?store=${uiMerchant.storeId}`);
          await subPage.locator('#billing-notice').getByText(/40%/).waitFor();
          await subPage.locator('#billing-plans button').first().click();
          await subPage.locator('#summary-cta-row button', { hasText: /payOS/ }).click();
          await subPage.locator('#billing-cancel').waitFor({ state: 'visible' });
          await subPage.locator('#billing-cancel').click();
          await subPage.locator('#billing-state').getByText(/Đã hủy yêu cầu/).waitFor();
          assert.equal(await subPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
          await ownerCtx.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
});
