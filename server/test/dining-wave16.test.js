'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('dining wave 16: takeaway, split-preview, auto-86 and paid-line refund', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const reg = await fetch(app.origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'dining-w16-' + randomUUID() + '@example.com',
      password: 'Password12345!',
      displayName: 'Chủ F&B',
      storeName: 'Quán W16'
    })
  });
  assert.equal(reg.status, 201, await reg.clone().text());
  const jar = Object.fromEntries(reg.headers.getSetCookie().map(x => x.split(';')[0].split(/=(.*)/s).slice(0, 2)));
  const h = {
    origin: app.origin,
    cookie: Object.entries(jar).map(x => x.join('=')).join('; '),
    'x-csrf-token': jar.slink_csrf,
    'content-type': 'application/json'
  };
  const s = (await (await fetch(app.origin + '/api/auth/me', { headers: h })).json()).stores[0].id;

  async function api(route, b, exp = 200, key = randomUUID()) {
    const r = await fetch(app.origin + '/api/stores/' + s + route, {
      method: b !== undefined ? (route.startsWith('/dining/recipes/') ? 'PUT' : 'POST') : 'GET',
      headers: { ...h, 'idempotency-key': key },
      body: b !== undefined ? JSON.stringify(b) : undefined
    });
    const j = await r.json();
    if (exp !== null) assert.equal(r.status, exp, JSON.stringify(j));
    return { status: r.status, j };
  }

  const warehouse = (await api('/warehouses')).j.warehouses[0].id;
  await api('/cash-register/open', { openingFloatVnd: 100000 }, 201);

  const milk = (await api('/products', { sku: 'NL-MILK', name: 'Sữa tươi', unit: 'lít', inventoryTracked: true, salePriceVnd: 20000, costVnd: 10000 })).j.product;
  const tea = (await api('/products', { sku: 'TEA-01', name: 'Trà sữa', unit: 'ly', inventoryTracked: false, salePriceVnd: 35000, costVnd: 10000 })).j.product;
  const cake = (await api('/products', { sku: 'CAKE-01', name: 'Bánh ngọt', unit: 'phần', inventoryTracked: false, salePriceVnd: 65000, costVnd: 20000 })).j.product;

  await api('/dining/recipes/' + tea.id, { version: 0, components: [{ productId: milk.id, quantity: '0.100' }] });

  // 1. Open takeaway service (no tableId)
  const svc = (await api('/dining/services', { serviceKind: 'takeaway', counterLabel: 'Quầy mang đi 1', partySize: 2 }, 201)).j.service;
  assert.equal(svc.service_kind, 'takeaway');
  assert.equal(svc.table_id, null);

  // 2. Auto-86: 0 stock on recipe ingredient blocks adding tea
  const blockedRecipe = await api('/dining/services/' + svc.id + '/lines', {
    submissionId: randomUUID(),
    productId: tea.id,
    quantity: 1,
    station: 'bar',
    seatLabel: 'Ghế 1'
  }, 409);
  assert.equal(blockedRecipe.j.error.code, 'dining_item_unavailable');

  // Top up milk -> tea succeeds
  await api('/purchases', {
    warehouseId: warehouse,
    supplierName: 'NCC',
    items: [{ productId: milk.id, quantity: 0.5, unitCostVnd: 10000 }],
    amountPaidVnd: 0,
    method: 'bank_transfer'
  }, 201);

  const l1 = (await api('/dining/services/' + svc.id + '/lines', {
    submissionId: randomUUID(),
    productId: tea.id,
    quantity: 1,
    station: 'bar',
    seatLabel: 'Ghế 1'
  }, 201)).j.line;
  const l2 = (await api('/dining/services/' + svc.id + '/lines', {
    submissionId: randomUUID(),
    productId: cake.id,
    quantity: 1,
    station: 'kitchen',
    seatLabel: 'Ghế 2'
  }, 201)).j.line;

  // Manual 86 toggle blocks adding cake
  await api('/dining/menu/' + cake.id + '/availability', { unavailable: true }, 200);
  const diningState = (await api('/dining')).j;
  assert.ok(diningState.unavailableProductIds.includes(cake.id));
  const blockedManual = await api('/dining/services/' + svc.id + '/lines', {
    submissionId: randomUUID(),
    productId: cake.id,
    quantity: 1,
    station: 'kitchen'
  }, 409);
  assert.equal(blockedManual.j.error.code, 'dining_item_unavailable');
  await api('/dining/menu/' + cake.id + '/availability', { unavailable: false }, 200);

  // 3. Split preview (35,000 + 65,000 = 100,000 / 3 ways = [33334, 33333, 33333])
  const split = (await api('/dining/services/' + svc.id + '/split-preview?ways=3')).j;
  assert.equal(split.unpaidTotalVnd, '100000');
  assert.deepEqual(split.equalShares, ['33334', '33333', '33333']);
  assert.deepEqual(split.bySeat.map(x => ({ seatLabel: x.seatLabel, totalVnd: x.totalVnd })), [
    { seatLabel: 'Ghế 1', totalVnd: '35000' },
    { seatLabel: 'Ghế 2', totalVnd: '65000' }
  ]);

  // 4. Send, serve, pay all, then refund 1 paid line
  await api('/dining/services/' + svc.id + '/send', {});
  for (const id of [l1.id, l2.id]) {
    await api('/dining/services/' + svc.id + '/lines/' + id + '/status', { state: 'preparing', attempt: 0 });
    await api('/dining/services/' + svc.id + '/lines/' + id + '/status', { state: 'ready', attempt: 0 });
    await api('/dining/services/' + svc.id + '/lines/' + id + '/status', { state: 'served', attempt: 0 });
  }
  const latestSvc = (await api('/dining')).j.services.find(x => x.id === svc.id);
  await api('/sales', {
    items: [{ productId: tea.id, quantity: 1 }, { productId: cake.id, quantity: 1 }],
    diningServiceId: svc.id,
    diningAllocation: { version: latestSvc.version, lines: [{ id: l1.id, quantity: 1 }, { id: l2.id, quantity: 1 }] },
    warehouseId: warehouse,
    tenders: [{ method: 'cash', amountReceivedVnd: 100000 }, { method: 'bank_transfer', amountReceivedVnd: 0 }]
  }, 201);

  assert.equal((await api('/cash-register')).j.session.expectedCashVnd, '200000');

  const refund = (await api('/dining/services/' + svc.id + '/lines/' + l1.id + '/refund-paid', {
    quantity: 1,
    reason: 'Khách đổi ý',
    method: 'cash'
  }, 200)).j;
  assert.equal(refund.refundVnd, '35000');
  assert.equal(refund.refundedQuantity, 1);
  assert.equal((await api('/cash-register')).j.session.expectedCashVnd, '165000');

  // Over-refund must be rejected
  const overRefund = await api('/dining/services/' + svc.id + '/lines/' + l1.id + '/refund-paid', {
    quantity: 1,
    reason: 'Hoàn dư',
    method: 'cash'
  }, 409);
  assert.equal(overRefund.j.error.code, 'dining_refund_exceeds_paid');
});
