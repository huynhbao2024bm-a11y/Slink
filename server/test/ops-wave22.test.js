'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('ops wave 22: holds/alterations, product dedupe/merge, escpos/drawer, bank/card POS, einvoice xml, channel webhook and ota sync', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const reg = await fetch(app.origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'ops-w22-' + randomUUID() + '@example.com',
      password: 'Password12345!',
      displayName: 'Chủ W22',
      storeName: 'Shop W22'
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

  async function api(route, b, exp = 200) {
    const r = await fetch(app.origin + '/api/stores/' + s + route, {
      method: b !== undefined ? 'POST' : 'GET',
      headers: { ...h, 'idempotency-key': randomUUID() },
      body: b !== undefined ? JSON.stringify(b) : undefined
    });
    const j = await r.json();
    if (exp !== null) assert.equal(r.status, exp, JSON.stringify(j));
    return j;
  }

  await api('/cash-register/open', { openingFloatVnd: 100000 }, 201);
  const warehouse = (await api('/warehouses')).warehouses[0].id;

  const p1 = (await api('/products', { sku: 'JEAN-30-A', name: 'Quần Jean Đen', unit: 'cái', inventoryTracked: true, salePriceVnd: 400000, costVnd: 200000 })).product;
  const p2 = (await api('/products', { sku: 'JEAN-30-DUP', name: 'quần jean đen ', unit: 'cái', inventoryTracked: true, salePriceVnd: 400000, costVnd: 200000 })).product;
  await api('/purchases', {
    warehouseId: warehouse,
    supplierName: 'Xưởng Jean',
    items: [
      { productId: p1.id, quantity: 5, unitCostVnd: 200000 },
      { productId: p2.id, quantity: 3, unitCostVnd: 200000 }
    ],
    amountPaidVnd: 0,
    method: 'bank_transfer'
  }, 201);

  // 1. Cụm 49 (TT-21): Hold / Garment alteration with deposit -> complete releases reserve
  const hold = (await api('/ops/holds', {
    warehouseId: warehouse,
    productId: p1.id,
    quantity: 1,
    holdKind: 'alteration',
    depositVnd: '100000',
    depositMethod: 'cash',
    notes: 'Lên lai 2cm'
  }, 201)).hold;
  assert.equal(hold.hold_kind, 'alteration');
  assert.equal((await api('/cash-register')).session.expectedCashVnd, '200000');
  const closedHold = (await api('/ops/holds/' + hold.id + '/status', { status: 'completed' })).hold;
  assert.equal(closedHold.status, 'completed');

  // 2. Cụm 66 (HH-19, HH-22): Detect duplicates, rename SKU, and merge p2 -> p1
  const dups = await api('/ops/products/duplicates');
  assert.equal(dups.duplicateNameGroups.length, 1);
  const renamed = (await api('/ops/products/' + p2.id + '/rename-sku', { sku: 'JEAN-30-OLD' })).product;
  assert.equal(renamed.sku, 'JEAN-30-OLD');
  const merged = await api('/ops/products/merge', { sourceProductId: p2.id, targetProductId: p1.id });
  assert.equal(merged.merged, true);
  const p1Stock = (await api('/products?warehouseId=' + warehouse)).products.find(x => x.id === p1.id).on_hand;
  assert.equal(Number(p1Stock), 8);

  // 3. Cụm 62 (BH-19), Cụm 71 (BH-05, BH-06) & Cụm 17 (BH-31/32 transmit XML)
  const hw = (await api('/ops/hardware/profiles', { stationName: 'Quầy Thu Ngân 1', printerType: 'escpos_80mm', printerTarget: '192.168.1.50:9100', openDrawerOnCash: true }, 201)).profile;
  assert.equal(hw.printer_type, 'escpos_80mm');

  const cust = (await api('/customers', { name: 'Khách Thanh Toán Chuyển Khoản', phone: '0909888777' }, 201)).customer;
  const sale = await api('/sales', {
    warehouseId: warehouse,
    customerId: cust.id,
    tenders: [{ method: 'bank_transfer', amountReceivedVnd: 0 }],
    items: [{ productId: p1.id, quantity: 1 }],
    allowPartialPayment: true
  }, 201);

  const esc = await api('/ops/hardware/escpos-receipt', { orderId: sale.order.id, openDrawer: true });
  assert.equal(esc.drawerKickIncluded, true);
  assert.ok(esc.escposBase64.length > 20);

  // Bank credit webhook auto-match & duplicate check
  const wh = await api('/ops/payments/bank-credit-ingest', {
    bankTxId: 'VCB-998877',
    amountVnd: '400000',
    transferContent: 'Thanh toan ' + sale.order.number
  }, 201);
  assert.equal(wh.matched, true);
  const whDup = await api('/ops/payments/bank-credit-ingest', {
    bankTxId: 'VCB-998877',
    amountVnd: '400000',
    transferContent: 'Thanh toan ' + sale.order.number
  }, 200);
  assert.equal(whDup.webhook.status, 'duplicate');

  // Card terminal POS payment + E-invoice XML sandbox transmit
  const cardSale = await api('/sales', {
    warehouseId: warehouse,
    customerId: cust.id,
    tenders: [{ method: 'bank_transfer', amountReceivedVnd: 0 }],
    items: [{ productId: p1.id, quantity: 1 }],
    allowPartialPayment: true
  }, 201);
  const card = (await api('/ops/payments/card-terminal', { orderId: cardSale.order.id, terminalId: 'MPOS-01', amountVnd: '400000', authCode: '881234', last4: '9988' }, 201)).intent;
  assert.equal(card.status, 'approved');

  const einv = (await api('/ops/einvoices', { orderId: cardSale.order.id, docKind: 'issue', taxRateBps: 800, buyerName: 'Công ty ABC' }, 201)).einvoice;
  const transmitted = (await api('/ops/einvoices/' + einv.id + '/transmit', { providerName: 'slink_mtt_sandbox' })).einvoice;
  assert.equal(transmitted.tax_authority_status, 'transmitted_sandbox');
  assert.ok(transmitted.xml_payload.includes('<HDon>'));

  // 4. Cụm 74 (CA-31/TT-22/BH-28): Omnichannel inbound webhook dedupe & SKU resolve
  const ch1 = await api('/ops/channels/webhook-ingest', {
    channelCode: 'grabfood',
    externalOrderId: 'GF-2026-001',
    items: [{ externalSku: 'JEAN-30-A', quantity: 1 }]
  }, 201);
  assert.equal(ch1.webhook.status, 'ingested');
  const chDup = await api('/ops/channels/webhook-ingest', {
    channelCode: 'grabfood',
    externalOrderId: 'GF-2026-001',
    items: [{ externalSku: 'JEAN-30-A', quantity: 1 }]
  }, 200);
  assert.equal(chDup.deduplicated, true);

  // 5. Cụm 76 (KS-13): Lodging OTA sync + dedupe + cancel
  await api('/lodging/rooms', { code: '301', type: 'Suite', capacity: 2, nightlyVnd: 900000 }, 201);
  const today = (await api('/lodging')).today;
  const next = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const ota1 = await api('/ops/lodging/ota-sync', {
    otaChannel: 'agoda',
    otaBookingRef: 'AGD-776655',
    roomType: 'Suite',
    guestName: 'Khách Agoda',
    arrival: today,
    departure: next,
    nightlyVnd: '900000',
    commissionBps: 1800
  }, 201);
  assert.equal(ota1.status, 'synced');
  const otaDup = await api('/ops/lodging/ota-sync', { otaChannel: 'agoda', otaBookingRef: 'AGD-776655' }, 200);
  assert.equal(otaDup.deduplicated, true);
  const otaCancel = await api('/ops/lodging/ota-sync', { otaChannel: 'agoda', otaBookingRef: 'AGD-776655', action: 'cancel' }, 200);
  assert.equal(otaCancel.status, 'cancelled');
});
