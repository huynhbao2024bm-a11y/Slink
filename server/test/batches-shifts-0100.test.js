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

function extractCookies(res) {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const jar = {};
  for (const line of list) {
    const first = line.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) jar[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
  }
  return jar;
}

function makeAuthHeaders(jar) {
  const cookieHeader = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  return {
    origin: 'http://127.0.0.1:3000',
    cookie: cookieHeader,
    'x-csrf-token': jar.slink_csrf || '',
  };
}

test('0.10.0: product batches FEFO deduction, expiring dashboard alert, bulk archive, and staff shifts', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-0100-'));
  const runtime = await openPGliteRuntime({
    dataDirectory: dir,
    migrationsDirectory: path.join(__dirname, '..', 'migrations'),
  });
  const app = await buildServer({ pool: runtime.pool, env: { NODE_ENV: 'test', SESSION_SECRET: '0123456789abcdef0123456789abcdef', DISABLE_CAPTCHA_FOR_TESTS: 'true', DEMO_DISABLE_EMAIL_VERIFICATION: 'true' } });
  await app.ready();
  t.after(async () => { await app.close(); await runtime.pool.end(); await fs.rm(dir, { recursive: true, force: true }); });

  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { origin: 'http://127.0.0.1:3000' },
    payload: { email: `owner-${randomUUID().slice(0, 8)}@example.com`, password: 'Password123!', displayName: 'Owner Test', storeName: 'Apex Test' },
  });
  assert.equal(reg.statusCode, 201);
  const headers = makeAuthHeaders(extractCookies(reg));
  const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers });
  const meBody = JSON.parse(me.body);
  const storeId = meBody.stores[0].id;
  const userId = meBody.user.id;

  // 1. Create batch-tracked product & 2 extra products for bulk archive
  const p1Res = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/products`, headers,
    payload: { name: 'Nước tăng lực Sport', sku: 'NL-01', category: 'Đồ uống', unit: 'chai', salePriceVnd: 25000, costVnd: 12000, lowStockThreshold: 5, inventoryTracked: true, batchTracked: true },
  });
  assert.equal(p1Res.statusCode, 200);
  const p1 = JSON.parse(p1Res.body).product;
  assert.equal(p1.batch_tracked, true);

  const p2Res = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/products`, headers,
    payload: { name: 'Old Item 1', sku: 'OLD-1', category: 'Khác', unit: 'cái', salePriceVnd: 10000, costVnd: 5000, lowStockThreshold: 0, inventoryTracked: true },
  });
  const p3Res = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/products`, headers,
    payload: { name: 'Old Item 2', sku: 'OLD-2', category: 'Khác', unit: 'cái', salePriceVnd: 10000, costVnd: 5000, lowStockThreshold: 0, inventoryTracked: true },
  });
  const p2Id = JSON.parse(p2Res.body).product.id;
  const p3Id = JSON.parse(p3Res.body).product.id;

  // Bulk archive 2 old products
  const bulkArch = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/products/bulk-archive`, headers,
    payload: { productIds: [p2Id, p3Id] },
  });
  assert.equal(bulkArch.statusCode, 200);
  assert.equal(JSON.parse(bulkArch.body).archivedCount, 2);

  // 2. Receive 2 batches with different expiry dates (soonest within 10 days, later in 120 days)
  const soonDate = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  const lateDate = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);

  const b1 = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/products/${p1.id}/batches`, headers: { ...headers, 'idempotency-key': randomUUID() },
    payload: { batchCode: 'LO-SOON', expiryDate: soonDate, quantity: '3' },
  });
  assert.equal(b1.statusCode, 200);

  const b2 = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/products/${p1.id}/batches`, headers: { ...headers, 'idempotency-key': randomUUID() },
    payload: { batchCode: 'LO-LATE', expiryDate: lateDate, quantity: '5' },
  });
  assert.equal(b2.statusCode, 200);

  // Dashboard should report 1 expiring batch
  const dash = await app.inject({ method: 'GET', url: `/api/stores/${storeId}/dashboard`, headers });
  assert.equal(dash.statusCode, 200);
  assert.equal(JSON.parse(dash.body).actionItems.expiringBatchesCount, 1);

  // 3. Sell 4 units via POS (FEFO should take all 3 from LO-SOON and 1 from LO-LATE)
  const sale = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/sales`,
    headers: { ...headers, 'idempotency-key': randomUUID() },
    payload: {
      items: [{ productId: p1.id, quantity: 4, expectedUnitPriceVnd: '25000' }],
      tenders: [{ method: 'bank_transfer', amountReceivedVnd: '100000' }],
    },
  });
  assert.ok([200, 201].includes(sale.statusCode));

  const batchesAfter = await app.inject({ method: 'GET', url: `/api/stores/${storeId}/batches?productId=${p1.id}&includeEmpty=true`, headers });
  const batchList = JSON.parse(batchesAfter.body).batches;
  const soonAfter = batchList.find(b => b.batch_code === 'LO-SOON');
  const lateAfter = batchList.find(b => b.batch_code === 'LO-LATE');
  assert.equal(Number(soonAfter.quantity), 0);
  assert.equal(Number(lateAfter.quantity), 4);

  // A selected later batch overrides FEFO, and changing that selection is a new payload.
  const b3 = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/products/${p1.id}/batches`, headers: { ...headers, 'idempotency-key': randomUUID() },
    payload: { batchCode: 'LO-PRIOR', expiryDate: soonDate, quantity: '2' },
  });
  assert.equal(b3.statusCode, 200, b3.body);
  const selectedKey = randomUUID();
  const selectedPayload = {
    items: [{ productId: p1.id, quantity: 1, batchId: lateAfter.id, expectedUnitPriceVnd: '25000' }],
    tenders: [{ method: 'bank_transfer', amountReceivedVnd: '25000' }],
  };
  const selectedSale = () => app.inject({
    method: 'POST', url: `/api/stores/${storeId}/sales`,
    headers: { ...headers, 'idempotency-key': selectedKey }, payload: selectedPayload,
  });
  const selected = await selectedSale();
  assert.ok([200, 201].includes(selected.statusCode), selected.body);
  const replayed = await selectedSale();
  assert.ok([200, 201].includes(replayed.statusCode), replayed.body);
  const selectedStock = await app.inject({ method: 'GET', url: `/api/stores/${storeId}/batches?productId=${p1.id}`, headers });
  const remaining = selectedStock.json().batches;
  assert.equal(Number(remaining.find(b => b.batch_code === 'LO-LATE').quantity), 3);
  const prior = remaining.find(b => b.batch_code === 'LO-PRIOR');
  assert.equal(Number(prior.quantity), 2);
  selectedPayload.items[0].batchId = prior.id;
  const changedSelection = await selectedSale();
  assert.equal(changedSelection.statusCode, 409, changedSelection.body);

  const post = (path, payload, key = randomUUID()) => app.inject({
    method: 'POST', url: `/api/stores/${storeId}${path}`, headers: { ...headers, 'idempotency-key': key }, payload,
  });
  const batchesPath = `/products/${p1.id}/batches`;
  const lot = { batchCode: 'LO-OLD', expiryDate: '2020-01-02', quantity: '6' };
  const receiptKey = randomUUID();
  const older = await post(batchesPath, lot, receiptKey);
  assert.equal(older.statusCode, 200, older.body);
  assert.equal((await post(batchesPath, lot, receiptKey)).headers['idempotent-replayed'], 'true');
  assert.equal((await post(batchesPath, { ...lot, quantity: '8' }, receiptKey)).statusCode, 409);
  assert.equal((await post(batchesPath, { ...lot, expiryDate: lateDate })).statusCode, 409);
  const quarantine = await post(`/ops/batches/${prior.id}/quarantine`, { quarantined: true, reason: 'Kiểm tra' });
  assert.equal(quarantine.statusCode, 200, quarantine.body);
  const readLots = async (query = '') => (await app.inject({
    method: 'GET', url: `/api/stores/${storeId}/batches?productId=${p1.id}&includeEmpty=true${query}`, headers,
  })).json().batches;
  assert.deepEqual((await readLots('&sellableOnly=true')).map(b => b.id), [lateAfter.id]);
  const sell = (quantity, batchId) => post('/sales', {
    items: [{ productId: p1.id, quantity, batchId }],
    tenders: [{ method: 'bank_transfer', amountReceivedVnd: String(quantity * 25000) }],
  });
  const totals = () => withStore(runtime.pool, userId, storeId, async client => (await client.query(
    `SELECT (SELECT count(*)::int FROM orders WHERE store_id=$1) AS sales,
      (SELECT count(*)::int FROM cash_movements WHERE store_id=$1) AS payments,
      (SELECT count(*)::int FROM inventory_movements WHERE store_id=$1) AS postings,
      (SELECT sum(on_hand)::text FROM inventory_balances WHERE store_id=$1 AND product_id=$2) AS stock`,
    [storeId, p1.id]
  )).rows[0]);
  const before = await totals();
  assert.equal(Number(before.stock), 11);
  const card = await app.inject({ method: 'GET', url: `/api/stores/${storeId}/products/${p1.id}/stock-card`, headers });
  assert.equal(card.statusCode, 200, card.body);
  const split = card.json().movements.find(m => m.sourceId === sale.json().order.id);
  assert.deepEqual(split.batchAllocations.map(b => [b.code, Number(b.quantity)]), [['LO-SOON', 3], ['LO-LATE', 1]]);
  const missingKey = await app.inject({ method: 'POST', url: `/api/stores/${storeId}${batchesPath}`, headers, payload: lot });
  assert.equal(missingKey.json().error.code, 'client_update_required');
  for (const bad of [older.json().batch.id, prior.id]) {
    const rejected = await sell(1, bad);
    assert.equal(rejected.statusCode, 409, rejected.body);
    assert.equal(rejected.json().error.code, 'batch_unavailable');
  }
  assert.equal((await sell(1, 'not-a-batch')).statusCode, 400);
  const short = await sell(4);
  assert.equal(short.statusCode, 409, short.body);
  assert.equal(short.json().error.code, 'insufficient_batch_stock');
  assert.deepEqual(await totals(), before);
  assert.equal(Number((await readLots()).find(b => b.id === lateAfter.id).quantity), 3);
  const auto = await sell(2);
  assert.equal(auto.statusCode, 201, auto.body);
  assert.equal(Number((await readLots()).find(b => b.id === lateAfter.id).quantity), 1);
  const paidPath = `/orders/${auto.json().order.id}`;
  const denied = await post(paidPath + '/void', {
    reason: 'Khách chưa nhận hàng', stockConfirmed: true, warehouseId: prior.warehouse_id,
  });
  assert.equal(denied.json().error.code, 'payment_must_be_refunded');
  const detail = await app.inject({ method: 'GET', url: `/api/stores/${storeId}${paidPath}`, headers });
  const returned = await post(paidPath + '/returns', {
    items: [{ orderLineId: detail.json().order.items[0].id, quantity: 2 }],
    reason: 'Khách đổi ý', restockPolicy: 'restock', restockWarehouseId: prior.warehouse_id, refundMethod: 'bank_transfer',
  });
  assert.equal(returned.statusCode, 201, returned.body);
  assert.equal(Number((await readLots()).find(b => b.id === lateAfter.id).quantity), 3);
  const customer = await post('/customers', { name: 'Khách thử nghiệm' });
  const credit = await post('/sales', {
    customerId: customer.json().customer.id, items: [{ productId: p1.id, quantity: 1 }], tenders: [],
  });
  assert.equal(credit.statusCode, 201, credit.body);
  const voided = await post(`/orders/${credit.json().order.id}/void`, {
    reason: 'Khách chưa nhận hàng', stockConfirmed: true, warehouseId: prior.warehouse_id,
  });
  assert.equal(voided.statusCode, 200, voided.body);
  assert.equal(Number((await readLots()).find(b => b.id === lateAfter.id).quantity), 3);
  assert.equal((await totals()).stock, before.stock);

  // 4. Staff shifts: assign -> list -> check-in -> check-out -> delete
  const workDate = new Date().toISOString().slice(0, 10);
  const assign = await app.inject({
    method: 'POST', url: `/api/stores/${storeId}/shifts`, headers,
    payload: { userId, workDate, shiftType: 'morning', note: 'Trực quầy' },
  });
  assert.equal(assign.statusCode, 200);
  const shiftId = JSON.parse(assign.body).shifts[0].id;

  const listShifts = await app.inject({ method: 'GET', url: `/api/stores/${storeId}/shifts?month=${workDate.slice(0, 7)}`, headers });
  assert.equal(listShifts.statusCode, 200);
  assert.equal(JSON.parse(listShifts.body).shifts.length, 1);

  const checkIn = await app.inject({ method: 'POST', url: `/api/stores/${storeId}/shifts/${shiftId}/check-in`, headers, payload: {} });
  assert.equal(checkIn.statusCode, 200);
  assert.ok(['checked_in', 'late'].includes(JSON.parse(checkIn.body).shift.status));

  const checkOut = await app.inject({ method: 'POST', url: `/api/stores/${storeId}/shifts/${shiftId}/check-out`, headers, payload: {} });
  assert.equal(checkOut.statusCode, 200);
  assert.equal(JSON.parse(checkOut.body).shift.status, 'completed');

  const delShift = await app.inject({ method: 'DELETE', url: `/api/stores/${storeId}/shifts/${shiftId}`, headers });
  assert.equal(delShift.statusCode, 200);
});
