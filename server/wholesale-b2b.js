'use strict';

const { randomUUID } = require('node:crypto');
const { canAccessWarehouse } = require('./warehouse-access');

function registerWholesaleB2bRoutes(app, { add, id, text, number, date, audit, err, conflict }) {
  add('GET', '/buyers', async (c, s, u, req) => {
    const cid = req.query?.customerId ? id(req.query.customerId) : null;
    const rows = (await c.query(
      `SELECT b.id, b.customer_id, c2.name AS customer_name, b.buyer_name, b.buyer_phone, b.delivery_location, b.sales_route, b.sales_rep_user_id, b.active
       FROM wholesale_buyers b JOIN customers c2 ON c2.store_id=b.store_id AND c2.id=b.customer_id
       WHERE b.store_id=$1 AND ($2::uuid IS NULL OR b.customer_id=$2) ORDER BY c2.name, b.buyer_name`,
      [s, cid]
    )).rows;
    return { data: { buyers: rows } };
  });

  add('POST', '/buyers', async (c, s, u, req) => {
    const b = req.body || {};
    const customerId = id(b.customerId);
    const buyerName = text(b.buyerName, 1, 80, 'Người mua / nhận');
    const buyerPhone = text(b.buyerPhone || '', 0, 30, 'SĐT người nhận');
    const deliveryLocation = text(b.deliveryLocation, 1, 200, 'Điểm giao hàng');
    const salesRoute = text(b.salesRoute || '', 0, 60, 'Tuyến bán');
    const salesRep = b.salesRepUserId ? id(b.salesRepUserId) : u;
    const q = await c.query(
      `INSERT INTO wholesale_buyers(store_id, customer_id, buyer_name, buyer_phone, delivery_location, sales_route, sales_rep_user_id)
       VALUES($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, customer_id, buyer_name, buyer_phone, delivery_location, sales_route, sales_rep_user_id, active`,
      [s, customerId, buyerName, buyerPhone, deliveryLocation, salesRoute, salesRep]
    );
    await audit(c, s, u, 'buyer_created', 'wholesale_buyer', q.rows[0].id);
    return { status: 201, data: { buyer: q.rows[0] } };
  });

  add('GET', '/contracts', async (c, s) => {
    const contracts = (await c.query(
      `SELECT bc.id, bc.customer_id, cust.name AS customer_name, bc.contract_code, bc.title,
              bc.valid_from::text, bc.valid_to::text, bc.committed_vnd::text, bc.called_off_vnd::text, bc.status
       FROM wholesale_blanket_contracts bc JOIN customers cust ON cust.store_id=bc.store_id AND cust.id=bc.customer_id
       WHERE bc.store_id=$1 ORDER BY bc.created_at DESC`,
      [s]
    )).rows;
    return { data: { contracts } };
  });

  add('POST', '/contracts', async (c, s, u, req) => {
    const b = req.body || {};
    const customerId = id(b.customerId);
    const contractCode = text(b.contractCode, 1, 40, 'Mã hợp đồng').toUpperCase();
    const title = text(b.title, 1, 120, 'Tên hợp đồng khung');
    const validFrom = date(b.validFrom), validTo = date(b.validTo);
    if (validTo < validFrom) err(400, 'validation_error', 'Ngày kết thúc hợp đồng phải >= ngày bắt đầu.');
    const committedVnd = String(number(b.committedVnd, 1, 999999999999, 'Giá trị hợp đồng cam kết'));
    const q = await c.query(
      `INSERT INTO wholesale_blanket_contracts(store_id, customer_id, contract_code, title, valid_from, valid_to, committed_vnd)
       VALUES($1,$2,$3,$4,$5::date,$6::date,$7::bigint)
       RETURNING id, customer_id, contract_code, title, valid_from::text, valid_to::text, committed_vnd::text, called_off_vnd::text, status`,
      [s, customerId, contractCode, title, validFrom, validTo, committedVnd]
    );
    await audit(c, s, u, 'contract_created', 'wholesale_contract', q.rows[0].id, contractCode);
    return { status: 201, data: { contract: q.rows[0] } };
  });

  add('POST', '/contracts/:id/call-off', async (c, s, u, req) => {
    const cid = id(req.params.id);
    const callOffVnd = BigInt(number(req.body?.amountVnd, 1, 999999999999, 'Giá trị gọi hàng'));
    const cur = await c.query('SELECT * FROM wholesale_blanket_contracts WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, cid]);
    if (!cur.rowCount) err(404, 'wholesale_contract_not_found', 'Không tìm thấy hợp đồng khung.');
    const row = cur.rows[0];
    if (row.status !== 'active') conflict('wholesale_contract_closed', 'Hợp đồng khung đã hoàn thành hoặc hủy.');
    const nextCalled = BigInt(row.called_off_vnd) + callOffVnd;
    if (nextCalled > BigInt(row.committed_vnd)) conflict('wholesale_contract_exceeded', 'Vượt giá trị cam kết của hợp đồng khung.');
    const nextStatus = nextCalled === BigInt(row.committed_vnd) ? 'completed' : 'active';
    const upd = await c.query(
      `UPDATE wholesale_blanket_contracts SET called_off_vnd=$3::bigint, status=$4
       WHERE store_id=$1 AND id=$2 RETURNING id, contract_code, committed_vnd::text, called_off_vnd::text, status`,
      [s, cid, nextCalled.toString(), nextStatus]
    );
    await audit(c, s, u, 'contract_call_off', 'wholesale_contract', cid);
    return { data: { contract: upd.rows[0] } };
  });

  add('POST', '/orders/:id/picking-status', async (c, s, u, req) => {
    const oid = id(req.params.id);
    const next = req.body?.pickingStatus;
    if (!['pending', 'picking', 'packed', 'handed_over'].includes(next)) err(400, 'validation_error', 'Trạng thái soạn/đóng gói không hợp lệ.');
    const q = await c.query(
      `UPDATE wholesale_orders SET picking_status=$3 WHERE store_id=$1 AND id=$2
       RETURNING id, state, picking_status`,
      [s, oid, next]
    );
    if (!q.rowCount) err(404, 'wholesale_order_not_found', 'Không tìm thấy đơn bán sỉ.');
    await audit(c, s, u, 'picking_' + next, 'wholesale_order', oid);
    return { data: { order: q.rows[0] } };
  });

  add('POST', '/orders/:id/approve-override', async (c, s, u, req, m) => {
    if (m.role !== 'owner') err(403, 'forbidden', 'Chỉ chủ cửa hàng được duyệt ngoại lệ giá/chiết khấu.');
    const oid = id(req.params.id);
    const reason = text(req.body?.reason, 2, 240, 'Lý do duyệt ngoại lệ giá');
    const q = await c.query(
      `UPDATE wholesale_orders SET price_override_approved_by=$3, price_override_reason=$4
       WHERE store_id=$1 AND id=$2 RETURNING id, price_override_approved_by, price_override_reason`,
      [s, oid, u, reason]
    );
    if (!q.rowCount) err(404, 'wholesale_order_not_found', 'Không tìm thấy đơn bán sỉ.');
    await audit(c, s, u, 'price_override_approved', 'wholesale_order', oid, reason);
    return { data: { order: q.rows[0] } };
  });

  add('POST', '/deliveries/:id/status', async (c, s, u, req, m) => {
    const did = id(req.params.id), b = req.body || {};
    const status = b.deliveryStatus;
    if (!['dispatched', 'delivered', 'failed_retry', 'returned'].includes(status)) err(400, 'validation_error', 'Trạng thái giao hàng không hợp lệ.');
    const address = b.deliveryAddress !== undefined ? text(b.deliveryAddress, 0, 200, 'Địa chỉ giao') : undefined;
    const failedReason = b.failedReason !== undefined ? text(b.failedReason, 0, 240, 'Lý do giao thất bại') : '';
    const whId = b.warehouseId ? id(b.warehouseId) : undefined;
    if (whId && !canAccessWarehouse(m, whId)) err(403, 'warehouse_forbidden', 'Bạn không có quyền thao tác trên kho này.');
    const cur = await c.query('SELECT warehouse_id FROM wholesale_deliveries WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, did]);
    if (!cur.rowCount) err(404, 'wholesale_delivery_not_found', 'Không tìm thấy phiếu giao sỉ.');
    if (cur.rows[0].warehouse_id && !canAccessWarehouse(m, cur.rows[0].warehouse_id)) {
      err(403, 'warehouse_forbidden', 'Bạn không có quyền thao tác trên kho của phiếu giao này.');
    }
    const q = await c.query(
      `UPDATE wholesale_deliveries
       SET delivery_status=$3,
           delivery_address=COALESCE($4, delivery_address),
           failed_reason=$5,
           warehouse_id=COALESCE($6, warehouse_id)
       WHERE store_id=$1 AND id=$2
       RETURNING id, reference, delivery_status, delivery_address, failed_reason, warehouse_id`,
      [s, did, status, address ?? null, failedReason, whId ?? null]
    );
    await audit(c, s, u, 'delivery_status_' + status, 'wholesale_delivery', did, failedReason);
    return { data: { delivery: q.rows[0] } };
  });

  add('GET', '/ar-statement/:customerId', async (c, s, u, req) => {
    const cid = id(req.params.customerId);
    const cust = await c.query('SELECT id, name, customer_type FROM customers WHERE store_id=$1 AND id=$2', [s, cid]);
    if (!cust.rowCount) err(404, 'customer_not_found', 'Không tìm thấy đại lý/khách hàng.');
    const lines = (await c.query(
      `SELECT d.reference AS doc_ref, d.delivered_at AS occurred_at, o.id AS order_id, o.order_number,
              o.total_vnd::text AS billed_vnd,
              COALESCE((SELECT SUM(p.amount_vnd) FROM payments p WHERE p.store_id=o.store_id AND p.order_id=o.id AND p.status='succeeded'),0)::text AS paid_vnd,
              COALESCE((SELECT SUM(wr.credit_applied_vnd) FROM wholesale_returns wr WHERE wr.store_id=o.store_id AND wr.sale_order_id=o.id),0)::text AS credited_vnd
       FROM wholesale_deliveries d
       JOIN wholesale_orders wo ON wo.store_id=d.store_id AND wo.id=d.wholesale_order_id
       JOIN wholesale_quotes wq ON wq.store_id=wo.store_id AND wq.id=wo.quote_id
       JOIN orders o ON o.store_id=d.store_id AND o.id=d.sale_order_id
       WHERE d.store_id=$1 AND wq.customer_id=$2 AND o.status<>'voided' ORDER BY d.delivered_at`,
      [s, cid]
    )).rows;
    let totalBilled = 0n, totalSettled = 0n;
    const entries = lines.map(x => {
      const b = BigInt(x.billed_vnd), p = BigInt(x.paid_vnd) + BigInt(x.credited_vnd);
      totalBilled += b; totalSettled += p;
      return { ...x, balanceVnd: (b > p ? b - p : 0n).toString() };
    });
    const unappliedAdv = (await c.query(
      `SELECT COALESCE(SUM(amount_vnd - applied_vnd - refunded_vnd), 0)::text AS rem
       FROM wholesale_customer_advances WHERE store_id=$1 AND customer_id=$2`,
      [s, cid]
    )).rows[0].rem;
    const closingAr = totalBilled > totalSettled ? totalBilled - totalSettled : 0n;
    return {
      data: {
        customer: cust.rows[0],
        entries,
        totalBilledVnd: totalBilled.toString(),
        totalSettledVnd: totalSettled.toString(),
        unappliedAdvancesVnd: unappliedAdv,
        closingReceivableVnd: closingAr.toString()
      }
    };
  });

  add('GET', '/rebates', async (c, s) => {
    const rules = (await c.query('SELECT id, name, customer_group, min_revenue_vnd::text, rebate_bps, commission_bps, active FROM wholesale_rebate_rules WHERE store_id=$1 ORDER BY min_revenue_vnd', [s])).rows;
    return { data: { rebates: rules } };
  });

  add('POST', '/rebates', async (c, s, u, req, m) => {
    if (m.role !== 'owner') err(403, 'forbidden', 'Chỉ chủ cửa hàng cấu hình thưởng doanh số / hoa hồng.');
    const b = req.body || {};
    const name = text(b.name, 1, 80, 'Tên mức thưởng');
    const customerGroup = ['all', 'agency', 'wholesale'].includes(b.customerGroup) ? b.customerGroup : 'all';
    const minRev = String(number(b.minRevenueVnd ?? 0, 0, 999999999999, 'Doanh số tối thiểu'));
    const rebateBps = number(b.rebateBps ?? 0, 0, 5000, 'Tỷ lệ chiết khấu cuối kỳ (bps)');
    const commissionBps = number(b.commissionBps ?? 0, 0, 5000, 'Hoa hồng nhân viên (bps)');
    const q = await c.query(
      `INSERT INTO wholesale_rebate_rules(store_id, name, customer_group, min_revenue_vnd, rebate_bps, commission_bps)
       VALUES($1,$2,$3,$4::bigint,$5,$6)
       RETURNING id, name, customer_group, min_revenue_vnd::text, rebate_bps, commission_bps, active`,
      [s, name, customerGroup, minRev, rebateBps, commissionBps]
    );
    await audit(c, s, u, 'rebate_rule_created', 'wholesale_rebate_rule', q.rows[0].id);
    return { status: 201, data: { rebate: q.rows[0] } };
  });

  add('GET', '/reports', async (c, s) => {
    const salesByAgency = (await c.query(
      `SELECT cust.id AS customer_id, cust.name AS customer_name, cust.customer_type,
              COALESCE(SUM(o.total_vnd), 0)::text AS revenue_vnd, COUNT(DISTINCT d.id)::int AS delivery_count
       FROM customers cust
       LEFT JOIN wholesale_quotes q ON q.store_id=cust.store_id AND q.customer_id=cust.id
       LEFT JOIN wholesale_orders wo ON wo.store_id=q.store_id AND wo.quote_id=q.id
       LEFT JOIN wholesale_deliveries d ON d.store_id=wo.store_id AND d.wholesale_order_id=wo.id
       LEFT JOIN orders o ON o.store_id=d.store_id AND o.id=d.sale_order_id AND o.status<>'voided'
       WHERE cust.store_id=$1 AND cust.customer_type IN ('agency','wholesale')
       GROUP BY cust.id, cust.name, cust.customer_type ORDER BY COALESCE(SUM(o.total_vnd), 0) DESC`,
      [s]
    )).rows;
    const rules = (await c.query('SELECT customer_group, min_revenue_vnd::text, rebate_bps, commission_bps FROM wholesale_rebate_rules WHERE store_id=$1 AND active=true ORDER BY min_revenue_vnd DESC', [s])).rows;
    const enriched = salesByAgency.map(row => {
      const rev = BigInt(row.revenue_vnd || 0);
      const matched = rules.find(r => (r.customer_group === 'all' || r.customer_group === row.customer_type) && rev >= BigInt(r.min_revenue_vnd));
      const rebateVnd = matched ? (rev * BigInt(matched.rebate_bps)) / 10000n : 0n;
      const commissionVnd = matched ? (rev * BigInt(matched.commission_bps)) / 10000n : 0n;
      return { ...row, rebateVnd: rebateVnd.toString(), commissionVnd: commissionVnd.toString() };
    });
    return { data: { agencies: enriched } };
  });

  add('POST', '/bulk-import', async (c, s, u, req, m) => {
    const b = req.body || {};
    const customerId = id(b.customerId), warehouseId = id(b.warehouseId);
    if (!canAccessWarehouse(m, warehouseId)) err(403, 'warehouse_forbidden', 'Bạn không có quyền nhập đơn vào kho này.');
    const validUntil = date(b.validUntil), items = b.items;
    if (!Array.isArray(items) || !items.length || items.length > 50) err(400, 'validation_error', 'Danh sách nhập đơn sỉ cần từ 1 đến 50 dòng.');
    const ref = text(b.reference || 'B2B-' + randomUUID().slice(0, 6).toUpperCase(), 1, 40, 'Mã báo giá hàng loạt');
    const q = await c.query(
      `INSERT INTO wholesale_quotes(store_id, customer_id, warehouse_id, reference, valid_until, submission_id, note)
       VALUES($1,$2,$3,$4,$5::date,$6,'Nhập từ cổng B2B') RETURNING id, reference`,
      [s, customerId, warehouseId, ref, validUntil, randomUUID()]
    );
    for (const line of items) {
      const pid = id(line.productId), qty = number(line.quantity, 1, 1000000, 'Số lượng'), unit = String(number(line.unitVnd, 0, 999999999999, 'Đơn giá'));
      const pr = await c.query('SELECT name FROM products WHERE store_id=$1 AND id=$2', [s, pid]);
      if (!pr.rowCount) err(404, 'product_not_found', 'Không tìm thấy sản phẩm trong đơn nhập.');
      await c.query(
        `INSERT INTO wholesale_quote_lines(store_id, quote_id, product_id, product_name, quantity, unit_vnd, pricing_snapshot)
         VALUES($1,$2,$3,$4,$5,$6::bigint,'{}'::jsonb)`,
        [s, q.rows[0].id, pid, pr.rows[0].name, qty, unit]
      );
    }
    await audit(c, s, u, 'bulk_imported', 'wholesale_quote', q.rows[0].id, ref);
    return { status: 201, data: { quote: q.rows[0], lineCount: items.length } };
  });
}

module.exports = { registerWholesaleB2bRoutes };
