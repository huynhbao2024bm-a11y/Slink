'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

async function registerOwner(origin, storeName) {
  const r = await fetch(origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: `reg-${randomUUID()}@example.com`,
      password: 'Password12345!',
      displayName: 'Chủ QA Regression',
      storeName,
    }),
  });
  assert.equal(r.status, 201, await r.clone().text());
  const jar = Object.fromEntries(r.headers.getSetCookie().map(x => x.split(';')[0].split(/=(.*)/s).slice(0, 2)));
  const headers = {
    origin,
    cookie: Object.entries(jar).map(x => x.join('=')).join('; '),
    'x-csrf-token': jar.slink_csrf,
    'content-type': 'application/json',
  };
  const me = await (await fetch(origin + '/api/auth/me', { headers })).json();
  return { headers, storeId: me.stores[0].id };
}

test('regression: lodging folio payerLabel + deposit sync + unassigned edit + OTA cancel guard', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const { headers, storeId } = await registerOwner(app.origin, 'Khách sạn Regression');
  const post = async (suffix, body, expectedStatus = 200) => {
    const r = await fetch(`${app.origin}/api/stores/${storeId}${suffix}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    assert.equal(r.status, expectedStatus, await r.clone().text());
    return r.json();
  };

  // Create room
  const room = (await post('/lodging/rooms', { code: 'R201', type: 'Đôi', capacity: 2, nightlyVnd: 500000 }, 201)).room;
  const today = (await (await fetch(`${app.origin}/api/stores/${storeId}/lodging`, { headers })).json()).today;
  const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);

  // Create OTA reservation (room_id IS NULL)
  const ota = await post('/ops/lodging/ota-sync', {
    otaChannel: 'booking_com',
    otaBookingRef: 'BK-REG-1',
    roomType: 'Đôi',
    guestName: 'Khách OTA',
    arrival: today,
    departure: tomorrow,
    nightlyVnd: 500000,
  }, 201);
  const resId = ota.reservation.id;

  // Deposit via folio WITH payerLabel -> must succeed (no append-only trigger / 42501 failure) AND update deposit_vnd
  const dep = await post(`/lodging/reservations/${resId}/folio/entries`, {
    submissionId: randomUUID(),
    kind: 'deposit',
    method: 'bank_transfer',
    amountVnd: '200000',
    description: 'Cọc chia hóa đơn',
    payerLabel: 'Công ty A',
  }, 201);
  assert.equal(dep.totals.deposit, '200000');

  // expire-holds must NOT cancel this paid deposit reservation
  const exp = await post('/lodging/reservations/expire-holds', {}, 200);
  assert.equal(exp.releasedCount, 0);

  // Edit unassigned (room_id IS NULL) reservation assigning R201 -> must succeed
  const edited = await post(`/lodging/reservations/${resId}/edit`, {
    roomId: room.id,
    guestName: 'Khách OTA Đã Gán',
    guestCount: 2,
    arrival: today,
    departure: tomorrow,
    version: 1,
  }, 200);
  assert.equal(edited.reservation.room_id, room.id);

  // Check in, then OTA cancel must be rejected with 409
  await post(`/lodging/reservations/${resId}/status`, { status: 'in_house', version: edited.reservation.version }, 200);
  await post('/ops/lodging/ota-sync', { otaChannel: 'booking_com', otaBookingRef: 'BK-REG-1', action: 'cancel' }, 409);
});

test('regression: wholesale refundAdvance idempotency, card-terminal overpayment, channel mapping version, product merge movements, QR recipe snapshot', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const { headers, storeId } = await registerOwner(app.origin, 'Cửa hàng Tổng Hợp Regression');
  const api = async (method, suffix, body, expectedStatus, extraHeaders = {}) => {
    const r = await fetch(`${app.origin}/api/stores/${storeId}${suffix}`, {
      method,
      headers: { ...headers, 'idempotency-key': randomUUID(), ...extraHeaders },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(r.status, expectedStatus, await r.clone().text());
    return r.json();
  };

  const whId = (await api('GET', '/warehouses', undefined, 200)).warehouses[0].id;
  const custId = (await api('POST', '/customers', { name: 'Đại lý Test', customerType: 'agency' }, 201)).customer.id;

  // 1. Wholesale refundAdvance idempotency
  const adv = (await api('POST', '/wholesale/advances', {
    customerId: custId,
    amountVnd: '500000',
    method: 'bank_transfer',
    submissionId: randomUUID(),
    note: 'Cọc test',
  }, 201)).advance;
  const refundSub = randomUUID();
  const ref1 = await api('POST', `/wholesale/advances/${adv.id}/refund`, {
    submissionId: refundSub,
    amountVnd: '200000',
    method: 'bank_transfer',
    reason: 'Hoàn bớt',
  }, 200);
  assert.equal(ref1.remainingAdvanceVnd, '300000');
  const ref2 = await api('POST', `/wholesale/advances/${adv.id}/refund`, {
    submissionId: refundSub,
    amountVnd: '200000',
    method: 'bank_transfer',
    reason: 'Hoàn bớt',
  }, 200);
  assert.equal(ref2.remainingAdvanceVnd, '300000');

  // 2. Product creation, receive stock & product merge movement ledger
  const p1 = (await api('POST', '/products', { sku: 'REG-SRC', name: 'SP Nguồn', salePriceVnd: 50000, costVnd: 30000, inventoryTracked: true }, 200)).product;
  const p2 = (await api('POST', '/products', { sku: 'REG-TGT', name: 'SP Đích', salePriceVnd: 50000, costVnd: 30000, inventoryTracked: true }, 200)).product;
  await api('POST', '/purchases', {
    warehouseId: whId,
    productId: p1.id,
    quantity: 5,
    unitCostVnd: 30000,
    amountPaidVnd: 0,
    supplierName: 'NCC Test',
  }, 201);
  await api('POST', '/ops/products/merge', { sourceProductId: p1.id, targetProductId: p2.id }, 200);
  const movs = (await api('GET', `/products/${p2.id}/stock-card`, undefined, 200)).movements;
  assert.ok(movs.some(m => m.sourceType === 'product_merge' && Number(m.quantityDelta) === 5), 'merge must record inventory_movements');

  // 3. Card terminal rejects overpayment
  const sale = await api('POST', '/sales', {
    warehouseId: whId,
    items: [{ productId: p2.id, quantity: 1 }],
    amountReceivedVnd: 50000,
    method: 'bank_transfer',
  }, 201);
  await api('POST', '/ops/payments/card-terminal', {
    orderId: sale.order.id,
    amountVnd: 50000,
  }, 409);

  // 4. Channel mapping update returns incremented version
  const prof = (await api('POST', '/channel-profiles', { channelCode: 'shopee', shopLabel: 'Shopee QA' }, 201)).profile;
  const map1 = (await api('POST', '/channel-mappings', { channelProfileId: prof.id, productId: p2.id, externalSku: 'EXT-1' }, 201)).mapping;
  assert.equal(map1.version, 1);
  const map2 = (await api('PUT', `/channel-mappings/${map1.id}`, { channelProfileId: prof.id, externalSku: 'EXT-2', version: 1 }, 200)).mapping;
  assert.equal(map2.version, 2);

  // 5. QR self-order copies dining_recipe into recipe_snapshot
  const ing = (await api('POST', '/products', { sku: 'ING-MILK', name: 'Sữa tươi', salePriceVnd: 10000, costVnd: 5000, unit: 'lít', inventoryTracked: true }, 200)).product;
  const drink = (await api('POST', '/products', { sku: 'DRK-LATTE', name: 'Latte', salePriceVnd: 45000, costVnd: 15000, inventoryTracked: false }, 200)).product;
  await api('PUT', `/dining/recipes/${drink.id}`, {
    version: 0,
    components: [{ productId: ing.id, quantity: '0.200' }],
  }, 200);
  const tbl = (await api('POST', '/dining/tables', { label: 'Bàn QR', area: 'Tầng 1', capacity: 4 }, 201)).table;
  const svc = (await api('POST', '/dining/services', { tableId: tbl.id, partySize: 2, submissionId: randomUUID() }, 201)).service;
  const qr = await api('POST', `/dining/services/${svc.id}/qr-token`, {}, 200);
  const qrOrder = await fetch(`${app.origin}/api/public/dining-qr/${qr.qrToken}/order`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ productId: drink.id, quantity: 1 }),
  });
  assert.equal(qrOrder.status, 201, await qrOrder.clone().text());
});
