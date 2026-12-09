'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('dining wave 17: queue numbers, allergy/course/weight, proforma, reprint, reservations, schedules, prep batches and QR', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const reg = await fetch(app.origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'dining-w17-' + randomUUID() + '@example.com',
      password: 'Password12345!',
      displayName: 'Chủ Bếp',
      storeName: 'Quán W17'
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

  async function api(route, b, exp = 200, method) {
    const m = method || (b !== undefined ? 'POST' : 'GET');
    const r = await fetch(app.origin + '/api/stores/' + s + route, {
      method: m,
      headers: { ...h, 'idempotency-key': randomUUID() },
      body: b !== undefined ? JSON.stringify(b) : undefined
    });
    const j = await r.json();
    if (exp !== null) assert.equal(r.status, exp, JSON.stringify(j));
    return j;
  }

  await api('/cash-register/open', { openingFloatVnd: 50000 }, 201);
  const crab = (await api('/products', { sku: 'CRAB-KG', name: 'Cua biển', unit: 'kg', inventoryTracked: false, salePriceVnd: 500000, costVnd: 300000 })).product;
  const coffee = (await api('/products', { sku: 'CF-SUA', name: 'Cà phê sữa', unit: 'ly', inventoryTracked: false, salePriceVnd: 30000, costVnd: 10000 })).product;

  // 1. Takeaway queue numbers auto increment
  const tw1 = (await api('/dining/services', { serviceKind: 'takeaway', counterLabel: 'Quầy A' }, 201)).service;
  const tw2 = (await api('/dining/services', { serviceKind: 'takeaway', counterLabel: 'Quầy A' }, 201)).service;
  assert.equal(tw1.queue_number, 1);
  assert.equal(tw2.queue_number, 2);

  // 2. Reservation with deposit into cash drawer -> seat to table
  const tbl = (await api('/dining/tables', { area: 'Sảnh', label: 'B1', capacity: 6 }, 201)).table;
  const resv = (await api('/dining/reservations', {
    tableId: tbl.id,
    customerName: 'Anh Minh',
    customerPhone: '0909123456',
    partySize: 4,
    depositVnd: '200000',
    depositMethod: 'cash'
  }, 201)).reservation;
  assert.equal(resv.status, 'booked');
  assert.equal((await api('/cash-register')).session.expectedCashVnd, '250000');

  const seated = (await api('/dining/reservations/' + resv.id, { status: 'seated' }, 200, 'PATCH')).reservation;
  assert.equal(seated.status, 'seated');
  assert.ok(seated.service_id);
  const sid = seated.service_id;

  // 3. Weighted line (600g at 500,000/kg = 300,000) + allergyNote + courseName + fees + proforma + reprint
  const l1 = (await api('/dining/services/' + sid + '/lines', {
    submissionId: randomUUID(),
    productId: crab.id,
    quantity: 1,
    station: 'kitchen',
    courseName: 'starter',
    allergyNote: 'Không hành',
    weightGrams: 600
  }, 201)).line;
  const l2 = (await api('/dining/services/' + sid + '/lines', {
    submissionId: randomUUID(),
    productId: coffee.id,
    quantity: 2,
    station: 'bar',
    courseName: 'drink'
  }, 201)).line;
  assert.ok(l1.id && l2.id);

  await api('/dining/services/' + sid + '/send', {});
  await api('/dining/services/' + sid + '/fees', { serviceFeeVnd: '25000', packagingFeeVnd: '5000' });

  const proforma = (await api('/dining/services/' + sid + '/proforma')).proforma;
  assert.equal(proforma.fiscal, false);
  assert.equal(proforma.itemsSubtotalVnd, '360000');
  assert.equal(proforma.serviceFeeVnd, '25000');
  assert.equal(proforma.packagingFeeVnd, '5000');
  assert.equal(proforma.totalVnd, '390000');

  const reprint = await api('/dining/services/' + sid + '/reprint-ticket', { station: 'bar' });
  assert.equal(reprint.reprinted, true);
  assert.equal(reprint.lines.length, 1);
  assert.equal(reprint.lines[0].item_name, 'Cà phê sữa');

  // 4. Menu schedules + Prep batches
  const sched = (await api('/dining/menu-schedules', { productId: coffee.id, label: 'Sáng', startMinute: 360, endMinute: 660 }, 201)).schedule;
  assert.equal(sched.start_minute, 360);
  const batch = (await api('/dining/prep-batches', { productId: coffee.id, batchCode: 'ME-SANG-01', yieldQuantity: 5 }, 201)).prepBatch;
  assert.equal(batch.yield_milli, '5000');

  // 5. Public QR menu & self-order (works cleanly with PG RLS tenant isolation)
  const qr = await api('/dining/services/' + sid + '/qr-token', {});
  assert.ok(qr.qrToken.includes('.'));
  const pubMenuRes = await fetch(app.origin + qr.publicPath);
  assert.equal(pubMenuRes.status, 200);
  const pubMenu = await pubMenuRes.json();
  assert.ok(pubMenu.menu.some(m => m.id === coffee.id));

  const pubOrderRes = await fetch(app.origin + qr.publicPath + '/order', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ productId: coffee.id, quantity: 1, station: 'bar', note: 'Ít đá' })
  });
  assert.equal(pubOrderRes.status, 201, await pubOrderRes.clone().text());
  const pubOrder = await pubOrderRes.json();
  assert.equal(pubOrder.ordered, true);
});
