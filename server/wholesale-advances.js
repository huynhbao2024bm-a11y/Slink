'use strict';

const { createHash } = require('node:crypto');
const { ApiError } = require('./auth');
const { UUID_PATTERN } = require('./db');
const { canAccessWarehouse } = require('./warehouse-access');

const METHODS = new Set(['cash', 'bank_transfer', 'bank_qr', 'card', 'other']);
const REFUND_METHODS = new Set(['credit', 'cash', 'bank_transfer']);

function err(status, code, message) { throw new ApiError(status, code, message); }
function id(v, label = 'Mã bản ghi') {
  if (typeof v !== 'string' || !UUID_PATTERN.test(v)) err(400, 'validation_error', `${label} không hợp lệ.`);
  return v.toLowerCase();
}
function amountStr(v, label = 'Số tiền') {
  const s = String(v ?? '').trim();
  if (!/^[1-9]\d{0,11}$/.test(s)) err(400, 'validation_error', `${label} phải là số nguyên dương VND.`);
  return s;
}
function cleanText(v, min, max, label) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max || /[\x00-\x1f\x7f]/.test(s)) err(400, 'validation_error', `${label} không hợp lệ.`);
  return s;
}

async function computeSaleOrderDueVnd(c, storeId, orderId) {
  const res = await c.query(
    `SELECT o.id, o.customer_id, o.total_vnd::text, o.status,
            GREATEST(0, o.total_vnd
              - COALESCE((SELECT SUM(p.amount_vnd) FROM payments p WHERE p.store_id = o.store_id AND p.order_id = o.id AND p.status = 'succeeded'), 0)
              - COALESCE((SELECT SUM(r.refund_total_vnd) FROM returns r WHERE r.store_id = o.store_id AND r.order_id = o.id AND r.status = 'completed'), 0)
              + COALESCE((SELECT SUM(f.amount_vnd) FROM refunds f JOIN returns r ON r.store_id = f.store_id AND r.id = f.return_id
                          WHERE r.store_id = o.store_id AND r.order_id = o.id AND r.status = 'completed' AND f.status = 'succeeded'), 0)
              - COALESCE((SELECT SUM(wr.credit_applied_vnd) FROM wholesale_returns wr WHERE wr.store_id = o.store_id AND wr.sale_order_id = o.id), 0)
            )::text AS due_vnd
     FROM orders o WHERE o.store_id = $1 AND o.id = $2 FOR UPDATE`,
    [storeId, orderId]
  );
  if (!res.rowCount) err(404, 'order_not_found', 'Không tìm thấy đơn bán hàng.');
  return res.rows[0];
}

async function createAdvance(c, s, u, body) {
  const b = body || {};
  const customerId = id(b.customerId, 'Khách hàng');
  const submissionId = id(b.submissionId, 'Mã gửi');
  const amt = amountStr(b.amountVnd, 'Số tiền cọc');
  const method = METHODS.has(b.method) ? b.method : 'bank_transfer';
  const note = cleanText(b.note || '', 0, 240, 'Ghi chú');
  const quoteId = b.quoteId ? id(b.quoteId, 'Báo giá') : null;

  const existing = await c.query(
    `SELECT id, customer_id, quote_id, amount_vnd::text, applied_vnd::text, refunded_vnd::text, method, note, status, created_at
     FROM wholesale_customer_advances WHERE store_id = $1 AND submission_id = $2`,
    [s, submissionId]
  );
  if (existing.rowCount) {
    const row = existing.rows[0];
    if (row.customer_id !== customerId || row.amount_vnd !== amt || row.method !== method) {
      err(409, 'wholesale_submission_conflict', 'Mã gửi cọc đã dùng cho dữ liệu khác.');
    }
    return { data: { advance: row, replayed: true } };
  }

  const cust = await c.query(
    `SELECT id FROM customers WHERE store_id = $1 AND id = $2 AND status = 'active' AND customer_type IN ('agency', 'wholesale')`,
    [s, customerId]
  );
  if (!cust.rowCount) err(400, 'validation_error', 'Chỉ ghi nhận tiền cọc cho khách sỉ hoặc đại lý đang hoạt động.');
  if (quoteId) {
    const q = await c.query(`SELECT id, customer_id FROM wholesale_quotes WHERE store_id = $1 AND id = $2`, [s, quoteId]);
    if (!q.rowCount || q.rows[0].customer_id !== customerId) err(400, 'validation_error', 'Báo giá không khớp khách hàng.');
  }

  let cashSessionId = null;
  if (method === 'cash') {
    const shift = await c.query(`SELECT id FROM cash_register_sessions WHERE store_id = $1 AND status = 'open' FOR UPDATE`, [s]);
    if (shift.rowCount) cashSessionId = shift.rows[0].id;
  }

  const adv = await c.query(
    `INSERT INTO wholesale_customer_advances (store_id, customer_id, quote_id, submission_id, amount_vnd, method, note, created_by)
     VALUES ($1, $2, $3, $4, $5::bigint, $6, $7, $8)
     RETURNING id, customer_id, quote_id, amount_vnd::text, applied_vnd::text, refunded_vnd::text, method, note, status, created_at`,
    [s, customerId, quoteId, submissionId, amt, method, note, u]
  );
  const row = adv.rows[0];
  await c.query(
    `INSERT INTO cash_movements (store_id, direction, category, amount_vnd, method, source_type, source_id, note, actor_user_id, cash_session_id)
     VALUES ($1, 'in', 'Khách sỉ ứng trước', $2::bigint, $3, 'wholesale_advance', $4, $5, $6, $7)`,
    [s, amt, method, row.id, note || 'Tiền ứng trước khách sỉ', u, cashSessionId]
  );
  await c.query(
    `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason)
     VALUES ($1, $2, 'wholesale.advance_received', 'wholesale_advance', $3, $4)`,
    [s, u, row.id, `${amt} VND (${method})`]
  );
  return { status: 201, data: { advance: row } };
}

async function applyAdvance(c, s, u, advIdRaw, body) {
  const advId = id(advIdRaw, 'Khoản cọc');
  const b = body || {};
  const saleOrderId = id(b.saleOrderId, 'Đơn bán sỉ');
  const submissionId = id(b.submissionId, 'Mã gửi');
  const amt = amountStr(b.amountVnd, 'Số tiền cấn trừ');

  const existing = await c.query(
    `SELECT id, advance_id, sale_order_id, amount_vnd::text FROM wholesale_advance_applications WHERE store_id = $1 AND submission_id = $2`,
    [s, submissionId]
  );
  if (existing.rowCount) return { data: { application: existing.rows[0], replayed: true } };

  const advRes = await c.query(
    `SELECT id, customer_id, amount_vnd::text, applied_vnd::text, refunded_vnd::text, method, status
     FROM wholesale_customer_advances WHERE store_id = $1 AND id = $2 FOR UPDATE`,
    [s, advId]
  );
  if (!advRes.rowCount) err(404, 'wholesale_advance_not_found', 'Không tìm thấy khoản cọc.');
  const adv = advRes.rows[0];
  const remainingAdv = BigInt(adv.amount_vnd) - BigInt(adv.applied_vnd) - BigInt(adv.refunded_vnd);
  if (BigInt(amt) > remainingAdv) err(409, 'wholesale_advance_insufficient', 'Số tiền cấn trừ vượt số dư cọc còn lại.');

  const order = await computeSaleOrderDueVnd(c, s, saleOrderId);
  if (order.status === 'voided') err(409, 'order_voided', 'Đơn bán đã hủy, không thể cấn trừ cọc.');
  if (order.customer_id !== adv.customer_id) err(400, 'validation_error', 'Đơn bán không thuộc cùng khách hàng.');
  if (BigInt(amt) > BigInt(order.due_vnd)) err(409, 'wholesale_overpayment', 'Số tiền cấn trừ vượt công nợ còn lại của đơn.');

  const appRow = (await c.query(
    `INSERT INTO wholesale_advance_applications (store_id, advance_id, sale_order_id, submission_id, amount_vnd, applied_by)
     VALUES ($1, $2, $3, $4, $5::bigint, $6)
     RETURNING id, advance_id, sale_order_id, amount_vnd::text, applied_at`,
    [s, advId, saleOrderId, submissionId, amt, u]
  )).rows[0];

  await c.query(
    `INSERT INTO payments (store_id, order_id, method, status, amount_vnd, recorded_by)
     VALUES ($1, $2, $3, 'succeeded', $4::bigint, $5)`,
    [s, saleOrderId, adv.method, amt, u]
  );
  await c.query(
    `INSERT INTO customer_ledger_entries (store_id, customer_id, entry_type, credit_vnd, source_type, source_id, note, actor_user_id)
     VALUES ($1, $2, 'payment_credit', $3::bigint, 'wholesale_advance_application', $4, 'Cấn trừ tiền cọc khách sỉ', $5)`,
    [s, adv.customer_id, amt, appRow.id, u]
  );

  const nextApplied = BigInt(adv.applied_vnd) + BigInt(amt);
  const nextStatus = nextApplied + BigInt(adv.refunded_vnd) === BigInt(adv.amount_vnd) ? 'settled' : 'partial';
  await c.query(
    `UPDATE wholesale_customer_advances SET applied_vnd = $3::bigint, status = $4 WHERE store_id = $1 AND id = $2`,
    [s, advId, nextApplied.toString(), nextStatus]
  );
  await c.query(
    `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason)
     VALUES ($1, $2, 'wholesale.advance_applied', 'wholesale_advance', $3, $4)`,
    [s, u, advId, `${amt} VND -> ${saleOrderId}`]
  );
  return { status: 201, data: { application: appRow, remainingAdvanceVnd: (remainingAdv - BigInt(amt)).toString() } };
}

async function assertCashDrawerBalance(c, s, amtStr, errorMsg) {
  const bal = await c.query(
    `SELECT COALESCE(SUM(CASE WHEN COALESCE(orig.direction, c.direction) = 'in' THEN (CASE WHEN c.movement_kind = 'reversal' THEN -c.amount_vnd ELSE c.amount_vnd END)
                              ELSE -(CASE WHEN c.movement_kind = 'reversal' THEN -c.amount_vnd ELSE c.amount_vnd END) END), 0)::text AS cash_balance
     FROM cash_movements c LEFT JOIN cash_movements orig ON orig.store_id = c.store_id AND orig.id = c.reverses_movement_id
     WHERE c.store_id = $1 AND COALESCE(orig.method, c.method) = 'cash'`,
    [s]
  );
  if (BigInt(bal.rows[0].cash_balance) < BigInt(amtStr)) err(409, 'insufficient_cash_drawer', errorMsg);
}

async function refundAdvance(c, s, u, advIdRaw, body) {
  const advId = id(advIdRaw, 'Khoản cọc');
  const b = body || {};
  const submissionId = id(b.submissionId, 'Mã gửi');
  const amt = amountStr(b.amountVnd, 'Số tiền hoàn cọc');
  const method = ['cash', 'bank_transfer'].includes(b.method) ? b.method : 'bank_transfer';
  const reason = cleanText(b.reason, 2, 240, 'Lý do hoàn cọc');

  const requestHash = createHash('sha256').update(JSON.stringify({ op: 'wholesale.advance.refund', advId, amt, method, reason })).digest();
  const idem = await c.query(
    `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
    [s, u, submissionId, requestHash]
  );
  if (!idem.rowCount) {
    const prior = (await c.query(
      `SELECT request_hash, response_status, response_body FROM idempotency_records
       WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
      [s, u, submissionId]
    )).rows[0];
    if (!prior || !Buffer.from(prior.request_hash).equals(requestHash)) {
      err(409, 'idempotency_conflict', 'Mã gửi hoàn cọc đã dùng cho nội dung khác.');
    }
    if (!prior.response_body) err(409, 'request_in_progress', 'Yêu cầu hoàn cọc đang được xử lý.');
    return { status: prior.response_status || 200, data: prior.response_body };
  }

  const advRes = await c.query(
    `SELECT id, amount_vnd::text, applied_vnd::text, refunded_vnd::text, status
     FROM wholesale_customer_advances WHERE store_id = $1 AND id = $2 FOR UPDATE`,
    [s, advId]
  );
  if (!advRes.rowCount) err(404, 'wholesale_advance_not_found', 'Không tìm thấy khoản cọc.');
  const adv = advRes.rows[0];
  const remainingAdv = BigInt(adv.amount_vnd) - BigInt(adv.applied_vnd) - BigInt(adv.refunded_vnd);
  if (BigInt(amt) > remainingAdv) err(409, 'wholesale_advance_insufficient', 'Số tiền hoàn vượt số dư cọc chưa cấn trừ.');

  let cashSessionId = null;
  if (method === 'cash') {
    await assertCashDrawerBalance(c, s, amt, 'Quỹ tiền mặt không đủ để hoàn cọc.');
    const shift = await c.query(`SELECT id FROM cash_register_sessions WHERE store_id = $1 AND status = 'open' FOR UPDATE`, [s]);
    if (shift.rowCount) cashSessionId = shift.rows[0].id;
  }

  const nextRefunded = BigInt(adv.refunded_vnd) + BigInt(amt);
  const nextStatus = BigInt(adv.applied_vnd) + nextRefunded === BigInt(adv.amount_vnd)
    ? (BigInt(adv.applied_vnd) === 0n ? 'refunded' : 'settled')
    : 'partial';
  await c.query(
    `UPDATE wholesale_customer_advances SET refunded_vnd = $3::bigint, status = $4 WHERE store_id = $1 AND id = $2`,
    [s, advId, nextRefunded.toString(), nextStatus]
  );
  await c.query(
    `INSERT INTO cash_movements (store_id, direction, category, amount_vnd, method, source_type, source_id, note, actor_user_id, cash_session_id)
     VALUES ($1, 'out', 'Hoàn cọc khách sỉ', $2::bigint, $3, 'wholesale_advance_refund', $4, $5, $6, $7)`,
    [s, amt, method, advId, reason, u, cashSessionId]
  );
  await c.query(
    `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason)
     VALUES ($1, $2, 'wholesale.advance_refunded', 'wholesale_advance', $3, $4)`,
    [s, u, advId, `${amt} VND: ${reason}`]
  );
  const resData = { refunded: true, status: nextStatus, remainingAdvanceVnd: (remainingAdv - BigInt(amt)).toString() };
  await c.query(
    `UPDATE idempotency_records SET response_status = 200, response_body = $4::jsonb, completed_at = now()
     WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
    [s, u, submissionId, JSON.stringify(resData)]
  );
  return { data: resData };
}

async function returnWholesaleDelivery(c, s, u, m, orderIdRaw, body) {
  const orderId = id(orderIdRaw, 'Đơn sỉ');
  const b = body || {};
  const deliveryId = id(b.deliveryId, 'Phiếu giao');
  const submissionId = id(b.submissionId, 'Mã gửi');
  const reason = cleanText(b.reason, 2, 240, 'Lý do trả hàng');
  const refundMethod = REFUND_METHODS.has(b.refundMethod) ? b.refundMethod : 'credit';

  const existing = await c.query(
    `SELECT id, total_refund_vnd::text, refund_method, cash_refund_vnd::text, credit_applied_vnd::text
     FROM wholesale_returns WHERE store_id = $1 AND submission_id = $2`,
    [s, submissionId]
  );
  if (existing.rowCount) return { data: { wholesaleReturn: existing.rows[0], replayed: true } };

  const ordRes = await c.query(
    `SELECT o.id, o.quote_id, q.customer_id, q.warehouse_id
     FROM wholesale_orders o JOIN wholesale_quotes q ON q.store_id = o.store_id AND q.id = o.quote_id
     WHERE o.store_id = $1 AND o.id = $2 FOR UPDATE OF o`,
    [s, orderId]
  );
  if (!ordRes.rowCount) err(404, 'wholesale_order_not_found', 'Không tìm thấy đơn sỉ.');
  const wo = ordRes.rows[0];
  if (!canAccessWarehouse(m, wo.warehouse_id)) err(403, 'forbidden', 'Không có quyền thao tác kho của đơn sỉ này.');

  const delRes = await c.query(
    `SELECT id, sale_order_id FROM wholesale_deliveries WHERE store_id = $1 AND id = $2 AND wholesale_order_id = $3 FOR UPDATE`,
    [s, deliveryId, orderId]
  );
  if (!delRes.rowCount) err(404, 'wholesale_delivery_not_found', 'Không tìm thấy phiếu giao thuộc đơn sỉ.');
  const saleOrderId = delRes.rows[0].sale_order_id;
  const saleOrder = await computeSaleOrderDueVnd(c, s, saleOrderId);
  if (saleOrder.status === 'voided') err(409, 'order_voided', 'Đơn bán đã hủy, không thể trả hàng.');

  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) err(400, 'validation_error', 'Chọn ít nhất 1 mặt hàng cần trả.');
  const delLines = await c.query(
    `SELECT dl.product_id, dl.quantity, ql.unit_vnd::text,
            COALESCE((SELECT SUM(wrl.quantity) FROM wholesale_returns wr JOIN wholesale_return_lines wrl
                      ON wrl.store_id = wr.store_id AND wrl.wholesale_return_id = wr.id
                      WHERE wr.store_id = dl.store_id AND wr.delivery_id = dl.delivery_id AND wrl.product_id = dl.product_id), 0)::int AS returned_qty
     FROM wholesale_delivery_lines dl
     JOIN wholesale_quote_lines ql ON ql.store_id = dl.store_id AND ql.quote_id = $3 AND ql.product_id = dl.product_id
     WHERE dl.store_id = $1 AND dl.delivery_id = $2`,
    [s, deliveryId, wo.quote_id]
  );
  const lineMap = new Map(delLines.rows.map((r) => [r.product_id, r]));

  let totalRefund = 0n;
  const parsedLines = [];
  const seen = new Set();
  for (const item of b.items) {
    const pid = id(item?.productId, 'Sản phẩm');
    if (seen.has(pid)) err(400, 'validation_error', 'Không lặp sản phẩm trong cùng phiếu trả sỉ.');
    seen.add(pid);
    const qty = Number(item?.quantity);
    if (!Number.isInteger(qty) || qty < 1) err(400, 'validation_error', 'Số lượng trả sỉ phải là số nguyên dương.');
    const src = lineMap.get(pid);
    if (!src || qty > src.quantity - src.returned_qty) {
      err(409, 'wholesale_return_exceeds_delivered', 'Số lượng trả vượt quá phần đã giao chưa trả.');
    }
    const lineRefund = BigInt(qty) * BigInt(src.unit_vnd);
    totalRefund += lineRefund;
    parsedLines.push({ productId: pid, quantity: qty, unitVnd: src.unit_vnd, lineRefundVnd: lineRefund.toString() });
  }
  if (totalRefund <= 0n) err(400, 'validation_error', 'Tổng giá trị trả phải lớn hơn 0.');

  const currentDue = BigInt(saleOrder.due_vnd);
  const creditApplied = totalRefund <= currentDue ? totalRefund : currentDue;
  const excessRefund = totalRefund - creditApplied;
  if (excessRefund > 0n && refundMethod === 'credit') {
    err(409, 'wholesale_refund_method_required', 'Giá trị trả vượt phần nợ còn lại; chọn hoàn tiền mặt hoặc chuyển khoản cho phần chênh lệch.');
  }

  let cashSessionId = null;
  if (excessRefund > 0n && refundMethod === 'cash') {
    await assertCashDrawerBalance(c, s, excessRefund.toString(), 'Quỹ tiền mặt không đủ để hoàn tiền trả hàng sỉ.');
    const shift = await c.query(`SELECT id FROM cash_register_sessions WHERE store_id = $1 AND status = 'open' FOR UPDATE`, [s]);
    if (shift.rowCount) cashSessionId = shift.rows[0].id;
  }

  const wr = (await c.query(
    `INSERT INTO wholesale_returns (store_id, wholesale_order_id, delivery_id, sale_order_id, submission_id, reason, total_refund_vnd, refund_method, cash_refund_vnd, credit_applied_vnd, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7::bigint, $8, $9::bigint, $10::bigint, $11)
     RETURNING id, total_refund_vnd::text, refund_method, cash_refund_vnd::text, credit_applied_vnd::text, created_at`,
    [s, orderId, deliveryId, saleOrderId, submissionId, reason, totalRefund.toString(), refundMethod, excessRefund.toString(), creditApplied.toString(), u]
  )).rows[0];

  for (const l of parsedLines.sort((a, b2) => a.productId.localeCompare(b2.productId))) {
    await c.query(
      `INSERT INTO wholesale_return_lines (store_id, wholesale_return_id, product_id, quantity, unit_vnd, line_refund_vnd)
       VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint)`,
      [s, wr.id, l.productId, l.quantity, l.unitVnd, l.lineRefundVnd]
    );
    const inv = await c.query(
      `UPDATE inventory_balances SET on_hand = on_hand + $4::numeric, version = version + 1, updated_at = now()
       WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3 RETURNING on_hand::text`,
      [s, wo.warehouse_id, l.productId, l.quantity]
    );
    await c.query(
      `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id, warehouse_id)
       VALUES ($1, $2, 'return', $3::numeric, $4::numeric, $5, 'wholesale_return', $6, $7, $8)`,
      [s, l.productId, l.quantity, inv.rows[0].on_hand, reason, wr.id, u, wo.warehouse_id]
    );
  }

  if (creditApplied > 0n) {
    await c.query(
      `INSERT INTO customer_ledger_entries (store_id, customer_id, entry_type, credit_vnd, source_type, source_id, note, actor_user_id)
       VALUES ($1, $2, 'return_credit', $3::bigint, 'wholesale_return', $4, $5, $6)`,
      [s, wo.customer_id, creditApplied.toString(), wr.id, `Trả hàng bán sỉ: ${reason}`, u]
    );
  }
  if (excessRefund > 0n) {
    await c.query(
      `INSERT INTO cash_movements (store_id, direction, category, amount_vnd, method, source_type, source_id, note, actor_user_id, cash_session_id)
       VALUES ($1, 'out', 'Hoàn tiền trả hàng bán sỉ', $2::bigint, $3, 'wholesale_return', $4, $5, $6, $7)`,
      [s, excessRefund.toString(), refundMethod, wr.id, reason, u, cashSessionId]
    );
  }
  await c.query(
    `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason)
     VALUES ($1, $2, 'wholesale.return_completed', 'wholesale_return', $3, $4)`,
    [s, u, wr.id, `${totalRefund.toString()} VND: ${reason}`]
  );
  return { status: 201, data: { wholesaleReturn: wr } };
}

module.exports = { createAdvance, applyAdvance, refundAdvance, returnWholesaleDelivery };
