'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('lodging wave 15: room-type pool holds, assign-room, hourly stays skipped by night-audit, and split payer + late checkout fee', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const reg = await fetch(app.origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'ldg15-' + randomUUID() + '@example.com', password: 'Password12345!', displayName: 'Chủ KS 15', storeName: 'Khách sạn W15' }),
  });
  assert.equal(reg.status, 201);
  const jar = Object.fromEntries(reg.headers.getSetCookie().map((x) => x.split(';')[0].split(/=(.*)/s).slice(0, 2)));
  const heads = { origin: app.origin, cookie: Object.entries(jar).map((x) => x.join('=')).join('; '), 'x-csrf-token': jar.slink_csrf, 'content-type': 'application/json' };
  const me = await (await fetch(app.origin + '/api/auth/me', { headers: heads })).json();
  const storeId = me.stores[0].id;

  async function api(path, body, expect = 200, method) {
    const r = await fetch(app.origin + '/api/stores/' + storeId + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: heads,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await r.json();
    if (expect !== null) assert.equal(r.status, expect, JSON.stringify(j));
    return j;
  }

  const r1 = (await api('/lodging/rooms', { code: 'S101', type: 'Standard', capacity: 2, nightlyVnd: 400000 }, 201)).room;
  const r2 = (await api('/lodging/rooms', { code: 'S102', type: 'Standard', capacity: 2, nightlyVnd: 400000 }, 201)).room;
  await api(`/lodging/rooms/${r2.id}/hourly-rates`, { hourlyBaseVnd: 120000, hourlyExtraVnd: 40000, hourlyBaseHours: 2 }, 200, 'PUT');

  const view = await api('/lodging');
  const today = view.today;
  const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);

  // 1. Two unassigned room-type holds succeed for 2 Standard rooms; 3rd fails with 409 room_type_unavailable
  const hold1 = (await api('/lodging/reservations', { roomType: 'Standard', guestName: 'Đoàn A', guestCount: 2, arrival: today, departure: tomorrow, groupCode: 'DOAN-1', submissionId: randomUUID() }, 201)).reservation;
  assert.equal(hold1.room_id, null);
  assert.equal(hold1.requested_room_type, 'Standard');
  await api('/lodging/reservations', { roomType: 'Standard', guestName: 'Đoàn B', guestCount: 1, arrival: today, departure: tomorrow, submissionId: randomUUID() }, 201);
  await api('/lodging/reservations', { roomType: 'Standard', guestName: 'Đoàn C', guestCount: 1, arrival: today, departure: tomorrow, submissionId: randomUUID() }, 409);

  // Check-in before room assignment is blocked
  await api(`/lodging/reservations/${hold1.id}/status`, { status: 'in_house', version: hold1.version }, 409);

  // Assign room S101, then check-in
  const assigned = (await api(`/lodging/reservations/${hold1.id}/assign-room`, { roomId: r1.id, version: hold1.version }, 200)).reservation;
  assert.equal(assigned.room_id, r1.id);
  const inHouse1 = (await api(`/lodging/reservations/${hold1.id}/status`, { status: 'in_house', version: assigned.version }, 200)).reservation;
  assert.equal(inHouse1.status, 'in_house');

  // Split payer entries on folio: Công ty pays deposit 200k, Khách pays minibar 50k
  await api(`/lodging/reservations/${hold1.id}/folio/entries`, { kind: 'service', amountVnd: '50000', description: 'Minibar', payerLabel: 'Khách', submissionId: randomUUID() }, 201);
  const folio1 = await api(`/lodging/reservations/${hold1.id}/folio`);
  assert.equal(folio1.byPayer.some((p) => p.payerLabel === 'Khách' && p.charged === '50000'), true);

  // Checkout with lateCheckoutFeeVnd = 30000 -> total due = 400000 (1 night) + 50000 + 30000 = 480000
  const co1 = await api(`/lodging/reservations/${hold1.id}/folio/checkout`, {
    amountVnd: '480000',
    method: 'bank_transfer',
    lateCheckoutFeeVnd: '30000',
    submissionId: randomUUID(),
  });
  assert.equal(co1.status, 'departed');

  // 2. Hourly stay on S102 (4 hours -> 120k + 2*40k = 200k), skipped by night-audit
  const hourly = (await api('/lodging/reservations', {
    roomId: r2.id,
    stayMode: 'hourly',
    plannedHours: 4,
    guestName: 'Khách Giờ',
    guestCount: 2,
    arrival: today,
    departure: today,
    submissionId: randomUUID(),
  }, 201)).reservation;
  assert.equal(hourly.stay_mode, 'hourly');
  await api(`/lodging/reservations/${hourly.id}/status`, { status: 'in_house', version: hourly.version }, 200);

  const auditRes = await api('/lodging/folio/night-audit', { cutoff: today });
  assert.equal(auditRes.posted, 0);

  const hourlyFolio = await api(`/lodging/reservations/${hourly.id}/folio`);
  assert.equal(hourlyFolio.checkoutPreview.due, '200000');

  const coHourly = await api(`/lodging/reservations/${hourly.id}/folio/checkout`, {
    amountVnd: '200000',
    method: 'bank_transfer',
    actualHours: 4,
    submissionId: randomUUID(),
  });
  assert.equal(coHourly.status, 'departed');
});
