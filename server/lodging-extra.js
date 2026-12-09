'use strict';

const { randomUUID } = require('node:crypto');
const { ApiError } = require('./auth');
const { UUID_PATTERN } = require('./db');
const { queueRoom } = require('./lodging-housekeeping');

function fail(status, code, message) {
  throw new ApiError(status, code, message);
}

function bad(message) {
  fail(400, 'validation_error', message);
}

function parseId(v) {
  if (typeof v !== 'string' || !UUID_PATTERN.test(v)) bad('Mã bản ghi không hợp lệ.');
  return v.toLowerCase();
}

function text(v, max, title, min = 1) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max || /[\x00-\x1f\x7f]/.test(s)) bad(title + ' không hợp lệ.');
  return s;
}

function vnd(v, label, allowZero = true) {
  const s = String(v ?? '').trim();
  const re = allowZero ? /^(?:0|[1-9]\d{0,11})$/ : /^[1-9]\d{0,11}$/;
  if (!re.test(s)) bad(label + ' không hợp lệ.');
  return s;
}

function intRange(v, lo, hi, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) bad(label + ' không hợp lệ.');
  return n;
}

function registerLodgingExtraRoutes(app, { add, lockRoom, audit, today, nights }) {
  add('POST', '/reservations/:id/deposit', async (c, s, u, req, m) => {
    const bid = parseId(req.params.id), b = req.body || {};
    const amountVnd = vnd(b.amountVnd, 'Tiền cọc', false);
    const method = b.method === 'bank_transfer' ? 'bank_transfer' : 'cash';
    const payerLabel = text(b.payerLabel || '', 80, 'Bên thanh toán', 0);
    const note = text(b.description || 'Đặt cọc lưu trú', 160, 'Nội dung');
    const res = await c.query('SELECT id, status, guest_name, deposit_vnd::text FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, bid]);
    if (!res.rowCount) fail(404, 'reservation_not_found', 'Không tìm thấy đặt phòng.');
    if (['cancelled', 'no_show', 'departed'].includes(res.rows[0].status)) fail(409, 'invalid_transition', 'Đặt phòng đã đóng, không thể nhận thêm cọc.');
    const shift = method === 'cash'
      ? await c.query("SELECT id FROM cash_register_sessions WHERE store_id=$1 AND status='open' FOR UPDATE", [s])
      : { rows: [] };
    const cm = await c.query(
      `INSERT INTO cash_movements(store_id, direction, category, amount_vnd, method, source_type, source_id, note, actor_user_id, cash_session_id)
       VALUES($1,'in','Cọc lưu trú',$2::bigint,$3,'lodging_deposit',$4,$5,$6,$7) RETURNING id`,
      [s, amountVnd, method, bid, `${res.rows[0].guest_name}: ${note}`, u, shift.rows[0]?.id || null]
    );
    const day = await today(c, m.timezone);
    const entry = await c.query(
      `INSERT INTO lodging_folio_entries(store_id, reservation_id, kind, business_day, amount_vnd, description, method, cash_movement_id, actor_user_id, payer_label)
       VALUES($1,$2,'deposit',$3::date,$4::bigint,$5,$6,$7,$8,$9) RETURNING id, amount_vnd::text`,
      [s, bid, day, amountVnd, note, method, cm.rows[0].id, u, payerLabel]
    );
    const upd = await c.query(
      `UPDATE lodging_reservations SET deposit_vnd=deposit_vnd+$3::bigint, version=version+1 WHERE store_id=$1 AND id=$2 RETURNING id, deposit_vnd::text, version`,
      [s, bid, amountVnd]
    );
    await audit(c, s, u, 'lodging.deposit_recorded', 'lodging_reservation', bid);
    return { code: 201, data: { reservation: upd.rows[0], entry: entry.rows[0] } };
  });

  add('POST', '/reservations/:id/card-auth', async (c, s, u, req) => {
    const bid = parseId(req.params.id), b = req.body || {};
    const amountVnd = vnd(b.amountVnd, 'Số tiền tạm ứng / giữ thẻ', false);
    const ref = text(b.reference || 'AUTH-LOCAL', 80, 'Mã chuẩn chi / giữ thẻ');
    const q = await c.query(
      `UPDATE lodging_reservations SET card_auth_vnd=$3::bigint, card_auth_ref=$4, version=version+1
       WHERE store_id=$1 AND id=$2 AND status IN ('reserved','in_house')
       RETURNING id, card_auth_vnd::text, card_auth_ref, version`,
      [s, bid, amountVnd, ref]
    );
    if (!q.rowCount) fail(404, 'reservation_not_found', 'Không tìm thấy đặt phòng đang mở.');
    await audit(c, s, u, 'lodging.card_auth', 'lodging_reservation', bid);
    return { data: { reservation: q.rows[0] } };
  });

  add('POST', '/reservations/expire-holds', async (c, s, u) => {
    const expired = (await c.query(
      `SELECT id FROM lodging_reservations
       WHERE store_id=$1 AND status='reserved' AND hold_expires_at IS NOT NULL AND hold_expires_at <= now() AND deposit_vnd = 0 FOR UPDATE`,
      [s]
    )).rows;
    const ids = expired.map(x => x.id);
    if (ids.length) {
      await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=ANY($2::uuid[])', [s, ids]);
      await c.query(
        `UPDATE lodging_reservations SET status='cancelled', reason='Hết hạn giữ chỗ không cọc', version=version+1
         WHERE store_id=$1 AND id=ANY($2::uuid[])`,
        [s, ids]
      );
      await audit(c, s, u, 'lodging.holds_expired', 'lodging_store', s);
    }
    return { data: { releasedCount: ids.length, releasedIds: ids } };
  });

  add('GET', '/reservations/:id/guests', async (c, s, u, req) => {
    const bid = parseId(req.params.id);
    const guests = (await c.query(
      `SELECT id, full_name, id_number, nationality, phone, permanent_address, is_primary, created_at
       FROM lodging_guests WHERE store_id=$1 AND reservation_id=$2 ORDER BY is_primary DESC, created_at`,
      [s, bid]
    )).rows;
    return { data: { guests } };
  });

  add('POST', '/reservations/:id/guests', async (c, s, u, req) => {
    const bid = parseId(req.params.id), b = req.body || {};
    const exists = await c.query('SELECT id FROM lodging_reservations WHERE store_id=$1 AND id=$2', [s, bid]);
    if (!exists.rowCount) fail(404, 'reservation_not_found', 'Không tìm thấy đặt phòng.');
    const fullName = text(b.fullName, 100, 'Họ tên khách');
    const idNumber = text(b.idNumber || '', 40, 'Số CCCD/Hộ chiếu', 0);
    const nationality = text(b.nationality || 'VN', 40, 'Quốc tịch');
    const phone = text(b.phone || '', 30, 'Số điện thoại', 0);
    const permanentAddress = text(b.permanentAddress || '', 200, 'Địa chỉ thường trú', 0);
    const q = await c.query(
      `INSERT INTO lodging_guests(store_id, reservation_id, full_name, id_number, nationality, phone, permanent_address, is_primary)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, full_name, id_number, nationality, phone, permanent_address, is_primary`,
      [s, bid, fullName, idNumber, nationality, phone, permanentAddress, Boolean(b.isPrimary)]
    );
    await audit(c, s, u, 'lodging.guest_added', 'lodging_reservation', bid);
    return { code: 201, data: { guest: q.rows[0] } };
  });

  add('GET', '/residence-report', async (c, s) => {
    const rows = (await c.query(
      `SELECT r.id AS reservation_id, rm.room_code, r.guest_name AS booking_guest, r.arrival::text, r.departure::text,
              g.full_name, g.id_number, g.nationality, g.permanent_address
       FROM lodging_reservations r
       LEFT JOIN lodging_rooms rm ON rm.store_id=r.store_id AND rm.id=r.room_id
       LEFT JOIN lodging_guests g ON g.store_id=r.store_id AND g.reservation_id=r.id
       WHERE r.store_id=$1 AND r.status='in_house' ORDER BY rm.room_code, g.is_primary DESC`,
      [s]
    )).rows;
    return { data: { entries: rows } };
  });

  add('POST', '/rooms/:id/assign-housekeeper', async (c, s, u, req) => {
    const rid = parseId(req.params.id);
    const keeper = text(req.body?.housekeeper || '', 80, 'Nhân viên buồng', 0);
    await lockRoom(c, s, rid);
    const q = await c.query(
      `UPDATE lodging_rooms SET assigned_housekeeper=$3, version=version+1
       WHERE store_id=$1 AND id=$2 RETURNING id, room_code, assigned_housekeeper, version`,
      [s, rid, keeper]
    );
    await audit(c, s, u, 'lodging.housekeeper_assigned', 'lodging_room', rid);
    return { data: { room: q.rows[0] } };
  });

  add('GET', '/rate-plans', async (c, s) => {
    const plans = (await c.query(
      `SELECT id, code, name, room_type, nightly_vnd::text, cancellation_policy, breakfast_included, active
       FROM lodging_rate_plans WHERE store_id=$1 ORDER BY room_type, code`,
      [s]
    )).rows;
    return { data: { ratePlans: plans } };
  });

  add('POST', '/rate-plans', async (c, s, u, req) => {
    const b = req.body || {};
    const code = text(b.code, 40, 'Mã gói giá').toUpperCase();
    const name = text(b.name, 80, 'Tên gói giá');
    const roomType = text(b.roomType, 80, 'Loại phòng');
    const nightlyVnd = vnd(b.nightlyVnd, 'Giá đêm gói');
    const policy = text(b.cancellationPolicy || 'Linh hoạt', 160, 'Điều kiện hủy');
    const q = await c.query(
      `INSERT INTO lodging_rate_plans(store_id, code, name, room_type, nightly_vnd, cancellation_policy, breakfast_included)
       VALUES($1,$2,$3,$4,$5::bigint,$6,$7)
       ON CONFLICT (store_id, code) DO UPDATE SET name=EXCLUDED.name, nightly_vnd=EXCLUDED.nightly_vnd, cancellation_policy=EXCLUDED.cancellation_policy, breakfast_included=EXCLUDED.breakfast_included
       RETURNING id, code, name, room_type, nightly_vnd::text, cancellation_policy, breakfast_included`,
      [s, code, name, roomType, nightlyVnd, policy, Boolean(b.breakfastIncluded)]
    );
    await audit(c, s, u, 'lodging.rate_plan_saved', 'lodging_rate_plan', q.rows[0].id);
    return { code: 201, data: { ratePlan: q.rows[0] } };
  });

  add('POST', '/group-blocks', async (c, s, u, req) => {
    const b = req.body || {};
    const groupCode = text(b.groupCode, 40, 'Mã đoàn');
    const roomType = text(b.roomType, 80, 'Loại phòng');
    const roomCount = intRange(b.roomCount, 1, 50, 'Số lượng phòng đoàn');
    const guestName = text(b.guestName || groupCode, 120, 'Trưởng đoàn / công ty');
    const arrival = text(b.arrival, 10, 'Ngày nhận'), departure = text(b.departure, 10, 'Ngày trả');
    nights(arrival, departure, 90);
    const created = [];
    for (let i = 0; i < roomCount; i++) {
      const rate = b.nightlyVnd !== undefined ? vnd(b.nightlyVnd, 'Giá đoàn') : '0';
      const ins = await c.query(
        `INSERT INTO lodging_reservations(store_id, room_id, requested_room_type, stay_mode, group_code, payer_name, submission_id, guest_name, guest_count, arrival, departure, nightly_vnd, channel_source)
         VALUES($1,NULL,$2,'nightly',$3,$4,$5,$4,1,$6::date,$7::date,$8::bigint,$9)
         RETURNING id, requested_room_type, group_code, arrival::text, departure::text, status`,
        [s, roomType, groupCode, guestName, randomUUID(), arrival, departure, rate, text(b.channelSource || 'group', 40, 'Nguồn đặt')]
      );
      created.push(ins.rows[0]);
    }
    await audit(c, s, u, 'lodging.group_block_created', 'lodging_store', s);
    return { code: 201, data: { groupCode, count: created.length, reservations: created } };
  });

  add('POST', '/reservations/:id/checkout-debt', async (c, s, u, req, m) => {
    const bid = parseId(req.params.id), b = req.body || {};
    const reason = text(b.reason || 'Trả phòng ghi nợ công ty/khách', 240, 'Lý do ghi nợ');
    const r = (await c.query('SELECT * FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, bid])).rows[0];
    if (!r) fail(404, 'reservation_not_found', 'Không tìm thấy đặt phòng.');
    if (r.status !== 'in_house') fail(409, 'invalid_transition', 'Chỉ trả phòng ghi nợ khi khách đang ở.');
    if (r.room_id) await lockRoom(c, s, r.room_id);
    const entries = (await c.query('SELECT kind, amount_vnd::text FROM lodging_folio_entries WHERE store_id=$1 AND reservation_id=$2', [s, bid])).rows;
    let charges = 0n, credits = 0n;
    for (const e of entries) {
      if (e.kind === 'night' || e.kind === 'service') charges += BigInt(e.amount_vnd);
      else if (e.kind === 'deposit' || e.kind === 'settlement') credits += BigInt(e.amount_vnd);
      else if (e.kind === 'refund') credits -= BigInt(e.amount_vnd);
    }
    const debtVnd = charges > credits ? charges - credits : 0n;
    const d = await today(c, m.timezone);
    if (r.room_id) {
      await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2 AND night >= $3::date', [s, bid, d]);
      await c.query("UPDATE lodging_rooms SET condition='dirty', version=version+1 WHERE store_id=$1 AND id=$2", [s, r.room_id]);
      await queueRoom(c, s, u, r.room_id, 'checkout');
    }
    const upd = await c.query(
      `UPDATE lodging_reservations SET status='departed', checked_out_day=$3::date, checkout_debt_vnd=$4::bigint, reason=$5, version=version+1
       WHERE store_id=$1 AND id=$2 RETURNING id, status, checked_out_day::text, checkout_debt_vnd::text, version`,
      [s, bid, d, debtVnd.toString(), reason]
    );
    await audit(c, s, u, 'lodging.checkout_with_debt', 'lodging_reservation', bid);
    return { data: { reservation: upd.rows[0], outstandingDebtVnd: debtVnd.toString() } };
  });

  add('GET', '/kpi', async (c, s, u, req, m) => {
    const d = await today(c, m.timezone);
    const roomsTotal = (await c.query("SELECT COUNT(*)::int AS n FROM lodging_rooms WHERE store_id=$1 AND condition<>'out_of_service'", [s])).rows[0].n;
    const occupied = (await c.query("SELECT COUNT(*)::int AS n FROM lodging_reservations WHERE store_id=$1 AND status='in_house'", [s])).rows[0].n;
    const revRow = (await c.query(
      `SELECT COALESCE(SUM(amount_vnd), 0)::text AS rev FROM lodging_folio_entries
       WHERE store_id=$1 AND kind IN ('night','service') AND business_day = $2::date`,
      [s, d]
    )).rows[0];
    const rev = BigInt(revRow.rev);
    const occRateBps = roomsTotal > 0 ? Math.round((occupied * 10000) / roomsTotal) : 0;
    const adrVnd = occupied > 0 ? (rev / BigInt(occupied)).toString() : '0';
    const revParVnd = roomsTotal > 0 ? (rev / BigInt(roomsTotal)).toString() : '0';
    const ota = (await c.query(
      `SELECT channel_source, COUNT(*)::int AS bookings, COALESCE(SUM(nightly_vnd * GREATEST(1, departure - arrival)), 0)::text AS gross_vnd,
              COALESCE(SUM((nightly_vnd * GREATEST(1, departure - arrival) * commission_bps) / 10000), 0)::text AS commission_vnd
       FROM lodging_reservations WHERE store_id=$1 AND status<>'cancelled' GROUP BY channel_source ORDER BY channel_source`,
      [s]
    )).rows;
    return { data: { businessDay: d, roomsTotal, occupiedRooms: occupied, occupancyBps: occRateBps, roomRevenueTodayVnd: rev.toString(), adrVnd, revParVnd, byChannel: ota } };
  });

  add('GET', '/tickets', async (c, s) => {
    const tickets = (await c.query(
      `SELECT t.id, t.room_id, rm.room_code, t.ticket_kind, t.title, t.description, t.status, t.assigned_to, t.created_at, t.resolved_at
       FROM lodging_tickets t LEFT JOIN lodging_rooms rm ON rm.store_id=t.store_id AND rm.id=t.room_id
       WHERE t.store_id=$1 ORDER BY t.created_at DESC LIMIT 100`,
      [s]
    )).rows;
    return { data: { tickets } };
  });

  add('POST', '/tickets', async (c, s, u, req) => {
    const b = req.body || {};
    const kind = b.ticketKind === 'lost_found' ? 'lost_found' : 'maintenance';
    const roomId = b.roomId ? parseId(b.roomId) : null;
    const title = text(b.title, 120, 'Tiêu đề phiếu');
    const description = text(b.description || '', 300, 'Mô tả', 0);
    const assignedTo = text(b.assignedTo || '', 80, 'Người phụ trách', 0);
    const q = await c.query(
      `INSERT INTO lodging_tickets(store_id, room_id, ticket_kind, title, description, assigned_to)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id, room_id, ticket_kind, title, status, assigned_to`,
      [s, roomId, kind, title, description, assignedTo]
    );
    await audit(c, s, u, 'lodging.ticket_created', 'lodging_ticket', q.rows[0].id);
    return { code: 201, data: { ticket: q.rows[0] } };
  });

  add('PATCH', '/tickets/:id', async (c, s, u, req) => {
    const tid = parseId(req.params.id), b = req.body || {};
    const status = ['open', 'in_progress', 'resolved', 'returned'].includes(b.status) ? b.status : 'resolved';
    const q = await c.query(
      `UPDATE lodging_tickets SET status=$3, resolved_at=CASE WHEN $3 IN ('resolved','returned') THEN now() ELSE resolved_at END
       WHERE store_id=$1 AND id=$2 RETURNING id, status, resolved_at`,
      [s, tid, status]
    );
    if (!q.rowCount) fail(404, 'ticket_not_found', 'Không tìm thấy phiếu.');
    await audit(c, s, u, 'lodging.ticket_updated', 'lodging_ticket', tid);
    return { data: { ticket: q.rows[0] } };
  });
}

module.exports = { registerLodgingExtraRoutes };
