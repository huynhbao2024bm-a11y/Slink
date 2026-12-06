'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

test('lodging wave 18: deposits, card auth, expire holds, guests/residence, housekeeper, rate plans, group blocks, checkout debt, KPI and tickets', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const reg = await fetch(app.origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'lodging-w18-' + randomUUID() + '@example.com',
      password: 'Password12345!',
      displayName: 'Chủ Khách Sạn',
      storeName: 'Khách Sạn W18'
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

  await api('/cash-register/open', { openingFloatVnd: 100000 }, 201);
  const view = await api('/lodging');
  const d0 = view.today;
  const d1 = new Date(Date.parse(d0 + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const d2 = new Date(Date.parse(d0 + 'T00:00:00Z') + 2 * 86400000).toISOString().slice(0, 10);

  const r1 = (await api('/lodging/rooms', { code: '101', type: 'Deluxe', capacity: 3, nightlyVnd: 500000 }, 201)).room;
  const r2 = (await api('/lodging/rooms', { code: '102', type: 'Deluxe', capacity: 3, nightlyVnd: 500000 }, 201)).room;

  // Assign housekeeper & create maintenance ticket
  const hk = (await api('/lodging/rooms/' + r1.id + '/assign-housekeeper', { housekeeper: 'Cô Lan' })).room;
  assert.equal(hk.assigned_housekeeper, 'Cô Lan');
  const ticket = (await api('/lodging/tickets', { roomId: r2.id, ticketKind: 'lost_found', title: 'Quên sạc iPhone', description: 'Ở đầu giường' }, 201)).ticket;
  const resolved = (await api('/lodging/tickets/' + ticket.id, { status: 'returned' }, 200, 'PATCH')).ticket;
  assert.equal(resolved.status, 'returned');

  // Rate plan & group block
  const plan = (await api('/lodging/rate-plans', { code: 'CORP2026', name: 'Gói doanh nghiệp', roomType: 'Deluxe', nightlyVnd: '450000', breakfastIncluded: true }, 201)).ratePlan;
  assert.equal(plan.code, 'CORP2026');
  const block = await api('/lodging/group-blocks', { groupCode: 'DOAN-HCM', roomType: 'Deluxe', roomCount: 2, arrival: d1, departure: d2, nightlyVnd: '450000' }, 201);
  assert.equal(block.count, 2);

  // Expire unconfirmed hold with past holdExpiresAt and 0 deposit
  const holdRes = (await api('/lodging/reservations', {
    submissionId: randomUUID(),
    roomId: r2.id,
    guestName: 'Khách Giữ Hết Hạn',
    guestCount: 1,
    arrival: d1,
    departure: d2,
    holdExpiresAt: '2025-01-01T00:00:00Z'
  }, 201)).reservation;
  const expired = await api('/lodging/reservations/expire-holds', {});
  assert.equal(expired.releasedCount, 1);
  assert.equal(expired.releasedIds[0], holdRes.id);

  // OTA reservation with deposit, card auth, check-in, companion guest, charge & checkout with debt
  const res = (await api('/lodging/reservations', {
    submissionId: randomUUID(),
    roomId: r1.id,
    guestName: 'Nguyễn Văn A',
    guestCount: 2,
    arrival: d0,
    departure: d2,
    channelSource: 'booking_com',
    commissionBps: 1500
  }, 201)).reservation;

  await api('/lodging/reservations/' + res.id + '/deposit', { amountVnd: '300000', method: 'cash', description: 'Cọc 1 phần' }, 201);
  assert.equal((await api('/cash-register')).session.expectedCashVnd, '400000');
  const auth = (await api('/lodging/reservations/' + res.id + '/card-auth', { amountVnd: '500000', reference: 'VISA-9911' })).reservation;
  assert.equal(auth.card_auth_vnd, '500000');

  // Check-in via /status so checked_in_day is recorded
  await api('/lodging/reservations/' + res.id + '/status', { status: 'in_house', version: auth.version });
  await api('/lodging/reservations/' + res.id + '/guests', { fullName: 'Trần Thị B', idNumber: '079099001122', nationality: 'VN', permanentAddress: 'Quận 1 TP.HCM', isPrimary: false }, 201);
  const residence = (await api('/lodging/residence-report')).entries;
  assert.ok(residence.some(x => x.full_name === 'Trần Thị B'));

  // Post 2 service charges today (500k + 150k = 650k charges vs 300k deposit = 350k debt)
  await api('/lodging/reservations/' + res.id + '/folio/entries', {
    kind: 'service',
    description: 'Phụ thu phòng & minibar',
    amountVnd: '500000',
    businessDay: d0,
    submissionId: randomUUID()
  }, 201);
  await api('/lodging/reservations/' + res.id + '/folio/entries', {
    kind: 'service',
    description: 'Giặt ủi VIP',
    amountVnd: '150000',
    businessDay: d0,
    submissionId: randomUUID()
  }, 201);

  const kpi = await api('/lodging/kpi');
  assert.equal(kpi.occupiedRooms, 1);
  assert.equal(kpi.roomsTotal, 2);
  assert.equal(kpi.occupancyBps, 5000);
  assert.equal(kpi.roomRevenueTodayVnd, '650000');
  assert.ok(kpi.byChannel.some(c => c.channel_source === 'booking_com' && c.commission_vnd !== '0'));

  const debtOut = await api('/lodging/reservations/' + res.id + '/checkout-debt', { reason: 'Công ty đối soát cuối tháng' });
  assert.equal(debtOut.outstandingDebtVnd, '350000');
  assert.equal(debtOut.reservation.status, 'departed');
});
