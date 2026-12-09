'use strict';

const { randomBytes, randomUUID } = require('node:crypto');
const { ApiError } = require('./auth');
const { UUID_PATTERN } = require('./db');

function fail(status, code, message) {
  throw new ApiError(status, code, message);
}

function bad(message) {
  fail(400, 'validation_error', message);
}

function txt(v, min, max, label) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max || /[\x00-\x1f\x7f]/.test(s)) bad(label + ' không hợp lệ.');
  return s;
}

function vnd(v, label) {
  const s = String(v ?? '0').trim();
  if (!/^(?:0|[1-9]\d{0,11})$/.test(s)) bad(label + ' phải là số nguyên VND >= 0.');
  return s;
}

function count(v, max, label) {
  const s = String(v ?? '');
  if (!/^[1-9]\d{0,3}$/.test(s) || Number(s) > max) bad(label + ' không hợp lệ.');
  return Number(s);
}

function parseId(v) {
  if (typeof v !== 'string' || !UUID_PATTERN.test(v)) bad('Mã không hợp lệ.');
  return v.toLowerCase();
}

function parseQrToken(token) {
  const raw = typeof token === 'string' ? token.trim() : '';
  const dot = raw.indexOf('.');
  if (dot <= 0) fail(404, 'dining_qr_not_found', 'Mã QR bàn không hợp lệ.');
  const storeId = raw.slice(0, dot).toLowerCase();
  if (!UUID_PATTERN.test(storeId) || raw.length > 96) fail(404, 'dining_qr_not_found', 'Mã QR bàn không hợp lệ.');
  return { storeId, token: raw };
}

async function withPublicStore(pool, storeId, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.store_id', $1, true)", [storeId]);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function buildProforma(c, s, sid) {
  const svc = await c.query(
    `SELECT ds.id, ds.table_id, ds.service_kind, ds.counter_label, ds.queue_number, ds.party_size,
            ds.service_fee_vnd::text, ds.packaging_fee_vnd::text, ds.state, dt.area, dt.label AS table_label
     FROM dining_services ds
     LEFT JOIN dining_tables dt ON dt.store_id = ds.store_id AND dt.id = ds.table_id
     WHERE ds.store_id = $1 AND ds.id = $2`,
    [s, sid]
  );
  if (!svc.rowCount) fail(404, 'dining_service_not_found', 'Không tìm thấy phiên bàn.');
  const lines = (await c.query(
    `SELECT id, item_name, quantity, paid_quantity, unit_vnd::text, course_name, allergy_note, seat_label
     FROM dining_service_lines WHERE store_id = $1 AND service_id = $2 AND state <> 'cancelled' ORDER BY created_at, id`,
    [s, sid]
  )).rows;
  let itemsSubtotal = 0n;
  const formattedLines = [];
  for (const l of lines) {
    const unpaid = Math.max(0, l.quantity - l.paid_quantity);
    if (unpaid <= 0) continue;
    const lineTotal = BigInt(unpaid) * BigInt(l.unit_vnd);
    itemsSubtotal += lineTotal;
    formattedLines.push({
      id: l.id,
      itemName: l.item_name,
      quantity: unpaid,
      unitVnd: l.unit_vnd,
      lineTotalVnd: lineTotal.toString(),
      courseName: l.course_name,
      allergyNote: l.allergy_note,
      seatLabel: l.seat_label,
    });
  }
  const row = svc.rows[0];
  const serviceFee = BigInt(row.service_fee_vnd || 0);
  const packagingFee = BigInt(row.packaging_fee_vnd || 0);
  const grandTotal = itemsSubtotal + serviceFee + packagingFee;
  return {
    fiscal: false,
    title: 'PHIẾU TẠM TÍNH (KHÔNG PHẢI HÓA ĐƠN)',
    serviceId: row.id,
    place: row.table_label ? `${row.area} · ${row.table_label}` : (row.counter_label || 'Mang đi'),
    queueNumber: row.queue_number,
    lines: formattedLines,
    itemsSubtotalVnd: itemsSubtotal.toString(),
    serviceFeeVnd: serviceFee.toString(),
    packagingFeeVnd: packagingFee.toString(),
    totalVnd: grandTotal.toString(),
  };
}

function registerDiningExtraRoutes(app, { pool, add, lockService, bump, audit }) {
  add('GET', '/services/:id/proforma', async (c, s, u, req) => {
    const sid = parseId(req.params.id);
    const proforma = await buildProforma(c, s, sid);
    return { data: { proforma } };
  });

  add('POST', '/services/:id/reprint-ticket', async (c, s, u, req) => {
    const sid = parseId(req.params.id);
    const station = ['bar', 'kitchen', 'all'].includes(req.body?.station) ? req.body.station : 'bar';
    const svc = await c.query('SELECT id, table_id, counter_label, queue_number FROM dining_services WHERE store_id=$1 AND id=$2', [s, sid]);
    if (!svc.rowCount) fail(404, 'dining_service_not_found', 'Không tìm thấy phiên bàn.');
    const lines = (await c.query(
      `SELECT id, item_name, quantity, station, note, allergy_note, course_name
       FROM dining_service_lines WHERE store_id=$1 AND service_id=$2 AND state IN ('sent','preparing','ready')
       AND ($3 = 'all' OR station = $3) ORDER BY created_at, id`,
      [s, sid, station]
    )).rows;
    await audit(c, s, u, 'reprint_ticket', 'dining_service', sid);
    return { data: { reprinted: true, station, queueNumber: svc.rows[0].queue_number, lines } };
  });

  add('POST', '/services/:id/fees', async (c, s, u, req) => {
    const sid = parseId(req.params.id);
    await lockService(c, s, sid);
    const serviceFeeVnd = vnd(req.body?.serviceFeeVnd ?? 0, 'Phụ thu dịch vụ / phòng riêng');
    const packagingFeeVnd = vnd(req.body?.packagingFeeVnd ?? 0, 'Phí bao bì / cốc');
    const q = await c.query(
      `UPDATE dining_services SET service_fee_vnd=$3::bigint, packaging_fee_vnd=$4::bigint, version=version+1
       WHERE store_id=$1 AND id=$2 RETURNING id, service_fee_vnd::text, packaging_fee_vnd::text, version`,
      [s, sid, serviceFeeVnd, packagingFeeVnd]
    );
    await audit(c, s, u, 'fees_updated', 'dining_service', sid);
    return { data: { service: q.rows[0] } };
  });

  add('POST', '/services/:id/qr-token', async (c, s, u, req) => {
    const sid = parseId(req.params.id);
    await lockService(c, s, sid);
    const token = `${s}.${randomBytes(16).toString('hex')}`;
    await c.query('UPDATE dining_services SET qr_token=$3, version=version+1 WHERE store_id=$1 AND id=$2', [s, sid, token]);
    await audit(c, s, u, 'qr_token_issued', 'dining_service', sid);
    return { data: { qrToken: token, publicPath: '/api/public/dining-qr/' + token } };
  });

  add('GET', '/reservations', async (c, s) => {
    const reservations = (await c.query(
      `SELECT r.id, r.table_id, r.customer_name, r.customer_phone, r.party_size, r.reserved_for,
              r.status, r.deposit_vnd::text, r.deposit_method, r.deposit_applied, r.service_id, r.notes,
              dt.area, dt.label AS table_label
       FROM dining_reservations r
       LEFT JOIN dining_tables dt ON dt.store_id = r.store_id AND dt.id = r.table_id
       WHERE r.store_id = $1 ORDER BY r.reserved_for DESC LIMIT 100`,
      [s]
    )).rows;
    const schedules = (await c.query(
      `SELECT ms.id, ms.product_id, ms.label, ms.start_minute, ms.end_minute, ms.active, p.name AS product_name
       FROM dining_menu_schedules ms JOIN products p ON p.store_id = ms.store_id AND p.id = ms.product_id
       WHERE ms.store_id = $1 ORDER BY ms.start_minute`,
      [s]
    )).rows;
    const prepBatches = (await c.query(
      `SELECT pb.id, pb.product_id, pb.batch_code, pb.yield_milli::text, pb.consumed_milli::text, pb.expires_at, p.name AS product_name
       FROM dining_prep_batches pb JOIN products p ON p.store_id = pb.store_id AND p.id = pb.product_id
       WHERE pb.store_id = $1 ORDER BY pb.created_at DESC LIMIT 50`,
      [s]
    )).rows;
    return { data: { reservations, schedules, prepBatches } };
  });

  add('POST', '/reservations', async (c, s, u, req) => {
    const b = req.body || {};
    const customerName = txt(b.customerName, 1, 80, 'Tên khách đặt bàn');
    const customerPhone = txt(b.customerPhone || '', 0, 30, 'Số điện thoại');
    const partySize = count(b.partySize ?? 2, 100, 'Số khách');
    const reservedFor = txt(b.reservedFor || new Date(Date.now() + 3600000).toISOString(), 8, 40, 'Giờ đặt bàn');
    if (Number.isNaN(Date.parse(reservedFor))) bad('Giờ đặt bàn không hợp lệ.');
    const tableId = b.tableId ? parseId(b.tableId) : null;
    const status = b.status === 'waitlist' ? 'waitlist' : 'booked';
    const depositVnd = vnd(b.depositVnd ?? 0, 'Tiền cọc đặt bàn');
    const depositMethod = b.depositMethod === 'bank_transfer' ? 'bank_transfer' : 'cash';
    const notes = txt(b.notes || '', 0, 240, 'Ghi chú');
    if (tableId) {
      const t = await c.query('SELECT capacity FROM dining_tables WHERE store_id=$1 AND id=$2', [s, tableId]);
      if (!t.rowCount) fail(404, 'dining_table_not_found', 'Không tìm thấy bàn.');
      if (partySize > t.rows[0].capacity) bad('Số khách vượt sức chứa bàn.');
    }
    const q = await c.query(
      `INSERT INTO dining_reservations
       (store_id, table_id, customer_name, customer_phone, party_size, reserved_for, status, deposit_vnd, deposit_method, notes)
       VALUES($1,$2,$3,$4,$5,$6::timestamptz,$7,$8::bigint,$9,$10)
       RETURNING id, table_id, customer_name, party_size, reserved_for, status, deposit_vnd::text, deposit_method`,
      [s, tableId, customerName, customerPhone, partySize, reservedFor, status, depositVnd, depositMethod, notes]
    );
    if (BigInt(depositVnd) > 0n) {
      const shift = await c.query("SELECT id FROM cash_register_sessions WHERE store_id=$1 AND status='open' FOR UPDATE", [s]);
      await c.query(
        `INSERT INTO cash_movements(store_id, direction, category, amount_vnd, method, source_type, source_id, note, actor_user_id, cash_session_id)
         VALUES($1,'in','Cọc đặt bàn',$2::bigint,$3,'dining_reservation_deposit',$4,$5,$6,$7)`,
        [s, depositVnd, depositMethod, q.rows[0].id, `Cọc đặt bàn: ${customerName}`, u, shift.rows[0]?.id || null]
      );
    }
    await audit(c, s, u, 'reservation_created', 'dining_reservation', q.rows[0].id);
    return { code: 201, data: { reservation: q.rows[0] } };
  });

  add('PATCH', '/reservations/:id', async (c, s, u, req) => {
    const rid = parseId(req.params.id), b = req.body || {};
    const cur = await c.query('SELECT * FROM dining_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, rid]);
    if (!cur.rowCount) fail(404, 'dining_reservation_not_found', 'Không tìm thấy lịch đặt bàn.');
    const r = cur.rows[0];
    if (['cancelled', 'no_show', 'seated'].includes(r.status) && b.status && b.status !== r.status) {
      fail(409, 'dining_reservation_locked', 'Lịch đặt bàn đã kết thúc hoặc đã vào bàn.');
    }
    const nextStatus = ['booked', 'waitlist', 'seated', 'cancelled', 'no_show'].includes(b.status) ? b.status : r.status;
    const nextReservedFor = b.reservedFor ? txt(b.reservedFor, 8, 40, 'Giờ đặt bàn') : r.reserved_for;
    const nextTableId = b.tableId !== undefined ? (b.tableId ? parseId(b.tableId) : null) : r.table_id;
    let serviceId = r.service_id;
    if (nextStatus === 'seated' && !serviceId) {
      if (!nextTableId) bad('Cần chọn bàn để nhận khách vào bàn.');
      const svc = await c.query(
        `INSERT INTO dining_services(store_id, table_id, service_kind, party_size)
         VALUES($1,$2,'dine_in',$3) ON CONFLICT DO NOTHING RETURNING id`,
        [s, nextTableId, r.party_size]
      );
      if (!svc.rowCount) fail(409, 'dining_table_busy', 'Bàn đã có phiên đang mở.');
      serviceId = svc.rows[0].id;
    }
    const upd = await c.query(
      `UPDATE dining_reservations SET status=$3, reserved_for=$4::timestamptz, table_id=$5, service_id=$6, updated_at=now()
       WHERE store_id=$1 AND id=$2 RETURNING id, table_id, status, reserved_for, service_id, deposit_vnd::text`,
      [s, rid, nextStatus, nextReservedFor, nextTableId, serviceId]
    );
    await audit(c, s, u, 'reservation_' + nextStatus, 'dining_reservation', rid);
    return { data: { reservation: upd.rows[0] } };
  });

  add('POST', '/menu-schedules', async (c, s, u, req) => {
    const b = req.body || {};
    const productId = parseId(b.productId);
    const label = txt(b.label || 'Khung giờ bán', 1, 60, 'Nhãn khung giờ');
    const startMinute = Number(b.startMinute ?? 0);
    const endMinute = Number(b.endMinute ?? 1440);
    if (!Number.isInteger(startMinute) || !Number.isInteger(endMinute) || startMinute < 0 || endMinute > 1440 || endMinute <= startMinute) {
      bad('Khung giờ (phút trong ngày) không hợp lệ.');
    }
    const q = await c.query(
      `INSERT INTO dining_menu_schedules(store_id, product_id, label, start_minute, end_minute, active)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id, product_id, label, start_minute, end_minute, active`,
      [s, productId, label, startMinute, endMinute, b.active !== false]
    );
    await audit(c, s, u, 'menu_schedule_created', 'product', productId);
    return { code: 201, data: { schedule: q.rows[0] } };
  });

  add('POST', '/prep-batches', async (c, s, u, req) => {
    const b = req.body || {};
    const productId = parseId(b.productId);
    const batchCode = txt(b.batchCode, 1, 40, 'Mã mẻ sơ chế');
    const yieldQty = Number(b.yieldQuantity ?? 1);
    if (!Number.isFinite(yieldQty) || yieldQty <= 0) bad('Sản lượng mẻ phải > 0.');
    const yieldMilli = Math.round(yieldQty * 1000).toString();
    const expiresAt = b.expiresAt ? txt(b.expiresAt, 8, 40, 'Hạn dùng mẻ') : null;
    const q = await c.query(
      `INSERT INTO dining_prep_batches(store_id, product_id, batch_code, yield_milli, expires_at)
       VALUES($1,$2,$3,$4::bigint,$5::timestamptz)
       RETURNING id, product_id, batch_code, yield_milli::text, consumed_milli::text, expires_at`,
      [s, productId, batchCode, yieldMilli, expiresAt]
    );
    await audit(c, s, u, 'prep_batch_created', 'dining_prep_batch', q.rows[0].id);
    return { code: 201, data: { prepBatch: q.rows[0] } };
  });

  app.get('/api/public/dining-qr/:token', async (req, res) => {
    const { storeId, token } = parseQrToken(req.params.token);
    res.header('cache-control', 'no-store');
    const data = await withPublicStore(pool, storeId, async (c) => {
      const svc = await c.query(
        `SELECT ds.id, ds.party_size, ds.state, dt.area, dt.label AS table_label, ds.counter_label
         FROM dining_services ds LEFT JOIN dining_tables dt ON dt.store_id = ds.store_id AND dt.id = ds.table_id
         WHERE ds.store_id = $1 AND ds.qr_token = $2 AND ds.state = 'open'`,
        [storeId, token]
      );
      if (!svc.rowCount) fail(404, 'dining_qr_not_found', 'Phiên bàn QR đã đóng hoặc không tồn tại.');
      const menu = (await c.query(
        `SELECT id, name, unit, sale_price_vnd::text, dining_unavailable
         FROM products WHERE store_id = $1 AND status = 'active' ORDER BY name LIMIT 200`,
        [storeId]
      )).rows;
      return { service: svc.rows[0], menu };
    });
    return res.send(data);
  });

  app.post('/api/public/dining-qr/:token/order', async (req, res) => {
    const { storeId, token } = parseQrToken(req.params.token);
    const b = req.body || {};
    const productId = parseId(b.productId);
    const quantity = count(b.quantity ?? 1, 99, 'Số lượng');
    const station = ['bar', 'kitchen'].includes(b.station) ? b.station : 'kitchen';
    const note = txt(b.note || '', 0, 240, 'Ghi chú');
    const allergyNote = txt(b.allergyNote || '', 0, 160, 'Dị ứng');
    res.header('cache-control', 'no-store');
    const data = await withPublicStore(pool, storeId, async (c) => {
      const svc = await c.query(
        `SELECT id FROM dining_services WHERE store_id=$1 AND qr_token=$2 AND state='open' FOR UPDATE`,
        [storeId, token]
      );
      if (!svc.rowCount) fail(404, 'dining_qr_not_found', 'Phiên bàn QR đã đóng hoặc không tồn tại.');
      const sid = svc.rows[0].id;
      const prod = await c.query(
        `SELECT id, name, sale_price_vnd::text, dining_unavailable, dining_recipe, dining_recipe_version
         FROM products WHERE store_id=$1 AND id=$2 AND status='active'`,
        [storeId, productId]
      );
      if (!prod.rowCount) fail(404, 'product_not_found', 'Không tìm thấy món.');
      if (prod.rows[0].dining_unavailable) fail(409, 'dining_item_unavailable', 'Món tạm hết.');
      const recipeSnapshot = Array.isArray(prod.rows[0].dining_recipe) ? prod.rows[0].dining_recipe : [];
      const recipeVersion = Number(prod.rows[0].dining_recipe_version) || 1;
      const line = await c.query(
        `INSERT INTO dining_service_lines
         (store_id, service_id, product_id, submission_id, item_name, quantity, unit_vnd, station, note, allergy_note, recipe_snapshot, recipe_version, state)
         VALUES($1,$2,$3,$4,$5,$6,$7::bigint,$8,$9,$10,$11::jsonb,$12,'sent')
         RETURNING id, item_name, quantity, unit_vnd::text, station, state`,
        [storeId, sid, productId, randomUUID(), prod.rows[0].name, quantity, prod.rows[0].sale_price_vnd, station, note, allergyNote, JSON.stringify(recipeSnapshot), recipeVersion]
      );
      await bump(c, storeId, sid);
      return { ordered: true, line: line.rows[0] };
    });
    return res.code(201).send(data);
  });
}

module.exports = { registerDiningExtraRoutes };
