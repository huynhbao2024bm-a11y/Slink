'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { buildServer } = require('../index');
const { createPGlitePool } = require('../pglite-test-pool');

const migrationsDirectory = path.join(__dirname, '..', 'migrations');
const origin = 'http://slink.test';

function cookiesFrom(response) {
  const values = Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']];
  return Object.fromEntries(values.map((value) => {
    const pair = value.split(';')[0];
    const separator = pair.indexOf('=');
    return [pair.slice(0, separator), pair.slice(separator + 1)];
  }));
}

async function setupApp(t) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  const migrations = (await readdir(migrationsDirectory)).filter((name) => name.endsWith('.sql')).sort();
  for (const migration of migrations) await db.exec(await readFile(path.join(migrationsDirectory, migration), 'utf8'));
  await db.exec(`
    CREATE ROLE slink_app NOLOGIN;
    GRANT USAGE ON SCHEMA public TO slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO slink_app;
    REVOKE UPDATE, DELETE ON public.user_security_events FROM slink_app;
    REVOKE ALL ON public.order_internal_notes, public.order_tag_events FROM slink_app;
    GRANT SELECT, INSERT ON public.order_internal_notes, public.order_tag_events TO slink_app;
    REVOKE ALL ON public.customer_tag_events FROM slink_app;
    GRANT SELECT, INSERT ON public.customer_tag_events TO slink_app;
    REVOKE ALL ON public.product_sale_price_history FROM slink_app;
    GRANT SELECT, INSERT ON public.product_sale_price_history TO slink_app;
    REVOKE DELETE, TRUNCATE ON public.cash_categories FROM slink_app;
    GRANT SELECT, INSERT, UPDATE ON public.cash_categories TO slink_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO slink_app;
    REVOKE UPDATE ON SEQUENCE public.customer_tag_events_id_seq FROM slink_app;
    REVOKE UPDATE ON SEQUENCE public.product_sale_price_history_id_seq FROM slink_app;
  `);
  const pool = createPGlitePool(db);
  const app = await buildServer({ pool, logger: false, env: { NODE_ENV: 'test', PUBLIC_ORIGIN: origin } });
  t.after(() => app.close());
  return { app, db };
}

async function createVerifiedUserAndStore(app, email, storeName) {
  const password = 'correct horse battery staple 89';
  const reg = await app.inject({
    method: 'POST', url: '/api/auth/register', headers: { origin },
    payload: { email, displayName: 'Chủ Shop Test', storeName, password },
  });
  assert.equal(reg.statusCode, 201, reg.body);
  const vTok = new URLSearchParams(new URL(reg.json().developmentVerificationUrl).hash.slice(1)).get('token');
  await app.inject({ method: 'POST', url: '/api/auth/verify-email', headers: { origin }, payload: { token: vTok } });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin }, payload: { email, password } });
  const cookies = cookiesFrom(login);
  return {
    storeId: login.json().stores[0].id,
    userId: login.json().user.id,
    headers: {
      cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
      origin,
      'x-csrf-token': cookies.slink_csrf,
    },
  };
}

test('U02/U09/U05/U07: analytics cash vs bank split + shift variance, accent-insensitive Vietnamese search, and variant matrix opening stock', async (t) => {
  const { app } = await setupApp(t);
  const owner = await createVerifiedUserAndStore(app, 'ux-regression@slink.test', 'Shop Kiểm Định');

  // 1. U07: Create variant group with warehouseId & per-variant openingQuantity
  const whRes = await app.inject({ method: 'GET', url: `/api/stores/${owner.storeId}/warehouses`, headers: owner.headers });
  assert.equal(whRes.statusCode, 200, whRes.body);
  const defaultWhId = whRes.json().warehouses[0].id;

  const variantRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${owner.storeId}/products/variants`,
    headers: { ...owner.headers, 'idempotency-key': `variant-open-${randomUUID()}` },
    payload: {
      name: 'Cà phê đen',
      category: 'Đồ uống',
      unit: 'ly',
      warehouseId: defaultWhId,
      variants: [
        { sku: 'CF-M', attributes: [{ name: 'Size', value: 'M' }], salePriceVnd: 25000, costVnd: 10000, openingQuantity: '5', lowStockThreshold: 1, inventoryTracked: true },
        { sku: 'CF-L', attributes: [{ name: 'Size', value: 'L' }], salePriceVnd: 30000, costVnd: 12000, openingQuantity: '0', lowStockThreshold: 1, inventoryTracked: true },
      ],
    },
  });
  assert.equal(variantRes.statusCode, 201, variantRes.body);
  const createdVariants = variantRes.json().products;
  assert.equal(createdVariants.length, 2);
  assert.equal(createdVariants.find((p) => p.sku === 'CF-M').on_hand, '5');
  assert.equal(createdVariants.find((p) => p.sku === 'CF-L').on_hand, '0');

  // Reject openingQuantity > 0 when inventoryTracked is false
  const invalidUntracked = await app.inject({
    method: 'POST',
    url: `/api/stores/${owner.storeId}/products/variants`,
    headers: { ...owner.headers, 'idempotency-key': `variant-untracked-${randomUUID()}` },
    payload: {
      name: 'Dịch vụ',
      variants: [
        { sku: 'DV-1', attributes: [{ name: 'Loại', value: 'A' }], salePriceVnd: 10000, openingQuantity: '2', inventoryTracked: false },
        { sku: 'DV-2', attributes: [{ name: 'Loại', value: 'B' }], salePriceVnd: 20000, openingQuantity: '0', inventoryTracked: false },
      ],
    },
  });
  assert.equal(invalidUntracked.statusCode, 400);

  // 2. U05: Accent-insensitive Vietnamese + đ/d search
  const searchNoAccent = await app.inject({
    method: 'GET',
    url: `/api/stores/${owner.storeId}/products?q=${encodeURIComponent('ca phe den')}`,
    headers: owner.headers,
  });
  assert.equal(searchNoAccent.statusCode, 200, searchNoAccent.body);
  assert.equal(searchNoAccent.json().products.length, 2);

  const searchCategoryD = await app.inject({
    method: 'GET',
    url: `/api/stores/${owner.storeId}/products?q=${encodeURIComponent('do uong')}`,
    headers: owner.headers,
  });
  assert.equal(searchCategoryD.statusCode, 200, searchCategoryD.body);
  assert.equal(searchCategoryD.json().products.length, 2);

  // 3. U02 & U09: Cash vs Bank outflow separation and closed shift variance in analytics
  const openShift = await app.inject({
    method: 'POST',
    url: `/api/stores/${owner.storeId}/cash-register/open`,
    headers: { ...owner.headers, 'idempotency-key': `open-shift-${randomUUID()}` },
    payload: { openingFloatVnd: '300000' },
  });
  assert.equal(openShift.statusCode, 201, openShift.body);
  const shiftId = openShift.json().session.id;

  // Cash sale +25,000 VND
  const prodM = createdVariants.find((p) => p.sku === 'CF-M');
  const saleRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${owner.storeId}/sales`,
    headers: { ...owner.headers, 'idempotency-key': `sale-${randomUUID()}` },
    payload: {
      warehouseId: defaultWhId,
      items: [{ productId: prodM.id, quantity: 1 }],
      tenders: [{ method: 'cash', amountReceivedVnd: '25000' }],
    },
  });
  assert.equal(saleRes.statusCode, 201, saleRes.body);

  // Cash outflow -2,000 VND and Bank transfer outflow -10,000 VND
  const cashOutRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${owner.storeId}/cash-movements`,
    headers: { ...owner.headers, 'idempotency-key': `cash-out-${randomUUID()}` },
    payload: { direction: 'out', amountVnd: '2000', method: 'cash', category: 'Chi vận hành', note: 'Chi tiền mặt test' },
  });
  assert.equal(cashOutRes.statusCode, 201, cashOutRes.body);

  const bankOutRes = await app.inject({
    method: 'POST',
    url: `/api/stores/${owner.storeId}/cash-movements`,
    headers: { ...owner.headers, 'idempotency-key': `bank-out-${randomUUID()}` },
    payload: { direction: 'out', amountVnd: '10000', method: 'bank_transfer', category: 'Chi nhà cung cấp', note: 'Chi chuyển khoản test' },
  });
  assert.equal(bankOutRes.statusCode, 201, bankOutRes.body);

  // Close shift: expected cash = 300000 + 25000 - 2000 = 323000; counted = 321000 -> variance = -2000
  const closeShift = await app.inject({
    method: 'POST',
    url: `/api/stores/${owner.storeId}/cash-register/${shiftId}/close`,
    headers: { ...owner.headers, 'idempotency-key': `close-shift-${randomUUID()}` },
    payload: { countedCashVnd: '321000', note: 'Thiếu 2k lẻ' },
  });
  assert.equal(closeShift.statusCode, 201, closeShift.body);

  const analyticsRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${owner.storeId}/analytics?days=7`,
    headers: owner.headers,
  });
  assert.equal(analyticsRes.statusCode, 200, analyticsRes.body);
  const eod = analyticsRes.json().endOfDay;
  assert.equal(eod.cashOnlyInflowVnd, '25000');
  // 2000 manual cash outflow + 2000 cash_session_reconciliation adjustment on close
  assert.equal(eod.cashOnlyOutflowVnd, '4000');
  assert.equal(eod.bankOutflowVnd, '10000');
  assert.equal(eod.totalOutflowVnd, '14000');
  assert.equal(eod.closedShiftCount, 1);
  assert.equal(eod.shiftVarianceVnd, '-2000');
});
