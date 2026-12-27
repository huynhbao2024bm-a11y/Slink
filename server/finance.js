'use strict';
const { storeRevision } = require('./store-sync');
const { normalizeOffline, beginOffline, recordOffline } = require('./offline-operations');

const { createHash, randomUUID } = require('node:crypto');
const { ApiError, authenticate, requireCsrf } = require('./auth');
const { UUID_PATTERN, withStore } = require('./db');
const { allowedWarehouseIds } = require('./warehouse-access');
const { lockActiveCashSession } = require('./cash-register');
const { insertCashMovement } = require('./cashbook-ledger');
const { assertPeriodOpen } = require('./finance-period-lock');
const { registerFinanceVoucherRoutes } = require('./finance-vouchers');
const { hasPermission, requirePermission } = require('./rbac');

const FINANCE_PAGE_ROLES = new Set(['owner', 'manager', 'accountant', 'cashier', 'stockkeeper']);
const METHODS = new Set(['cash', 'bank_transfer', 'bank_qr', 'card', 'other']);
const MAX_BIGINT = 9223372036854775807n;
const PARTY_LOOKUP = {
  customer: "SELECT id, name, COALESCE(phone, '') AS detail FROM customers WHERE store_id = $1 AND status = 'active'",
  supplier: "SELECT id, name, '' AS detail FROM suppliers WHERE store_id = $1 AND status = 'active'",
  staff: "SELECT m.user_id AS id, u.display_name AS name, '' AS detail FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.store_id = $1 AND m.status = 'active'",
};

function validPartyKind(kind) { return typeof kind === 'string' && Object.hasOwn(PARTY_LOOKUP, kind); }

function positiveAmount(value) {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== 'string' && typeof text !== 'number') throw new ApiError(400, 'validation_error', 'Số tiền không hợp lệ.');
  if (!/^[1-9]\d{0,18}$/.test(String(text))) throw new ApiError(400, 'validation_error', 'Số tiền phải là VND nguyên dương.');
  const parsed = BigInt(text);
  if (parsed > 9223372036854775807n) throw new ApiError(400, 'validation_error', 'Số tiền vượt giới hạn lưu trữ.');
  return parsed;
}

function nonNegativeAmount(value, label) {
  if (value === undefined || value === null || value === '') return 0n;
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(text)) throw new ApiError(400, 'validation_error', `${label} phải là VND nguyên không âm.`);
  const parsed = BigInt(text);
  if (parsed > MAX_BIGINT) throw new ApiError(400, 'validation_error', `${label} vượt giới hạn lưu trữ.`);
  return parsed;
}

function recentPurchases(client, storeId, warehouseIds, supplierId = null, limit = 50, canViewCost = true) {
  return client.query(
    `SELECT p.id, p.purchase_number, p.status, p.note,
            CASE WHEN $6::boolean THEN p.total_vnd::text ELSE NULL END AS total_vnd,
            p.received_at, p.supplier_id, po.purchase_order_number, COALESCE(s.name, '') AS supplier_name,
            COALESCE((
              SELECT json_agg(json_build_object(
                'productName', l.product_name_snapshot,
                'sku', l.sku_snapshot,
                'unit', l.unit_snapshot,
                'quantity', l.quantity_received::text,
                'pack', CASE WHEN $6::boolean THEN l.purchase_pack ELSE NULL END,
                'unitCostVnd', CASE WHEN $6::boolean THEN l.unit_cost_vnd::text ELSE NULL END,
                'totalVnd', CASE WHEN $6::boolean THEN l.line_total_vnd::text ELSE NULL END
              ) ORDER BY l.id)
              FROM purchase_lines l WHERE l.store_id = p.store_id AND l.purchase_id = p.id
            ), '[]'::json) AS lines
     FROM purchases p LEFT JOIN suppliers s ON s.store_id = p.store_id AND s.id = p.supplier_id
     LEFT JOIN purchase_orders po ON po.store_id = p.store_id AND po.id = p.purchase_order_id
     WHERE p.store_id = $1 AND ($2::boolean = false OR p.warehouse_id = ANY($3::uuid[]))
       AND ($4::uuid IS NULL OR p.supplier_id = $4)
     ORDER BY p.received_at DESC, p.id DESC LIMIT $5`,
    [storeId, warehouseIds !== null, warehouseIds || [], supplierId, limit, Boolean(canViewCost)],
  );
}

function recentPurchaseOrders(client, storeId, warehouseIds, supplierId = null, limit = 100, canViewCost = true) {
  return client.query(
    `SELECT po.id, po.purchase_order_number, po.status, po.note, po.version, po.warehouse_id,
            CASE WHEN $6::boolean THEN po.total_vnd::text ELSE NULL END AS total_vnd,
            po.created_at, po.ordered_at, po.completed_at, po.cancelled_at,
            s.id AS supplier_id, s.name AS supplier_name, w.name AS warehouse_name,
            COALESCE((
              SELECT json_agg(json_build_object(
                'id', l.id,
                'productId', l.product_id,
                'productName', l.product_name_snapshot,
                'sku', l.sku_snapshot,
                'unit', l.unit_snapshot,
                'quantityOrdered', l.quantity_ordered::text,
                'quantityReceived', l.quantity_received::text,
                'unitCostVnd', CASE WHEN $6::boolean THEN l.unit_cost_vnd::text ELSE NULL END,
                'totalVnd', CASE WHEN $6::boolean THEN l.line_total_vnd::text ELSE NULL END
              ) ORDER BY l.id)
              FROM purchase_order_lines l WHERE l.store_id = po.store_id AND l.purchase_order_id = po.id
            ), '[]'::json) AS lines
     FROM purchase_orders po JOIN suppliers s ON s.store_id = po.store_id AND s.id = po.supplier_id
     JOIN warehouses w ON w.store_id = po.store_id AND w.id = po.warehouse_id
     WHERE po.store_id = $1 AND ($2::boolean = false OR po.warehouse_id = ANY($3::uuid[]))
       AND ($4::uuid IS NULL OR po.supplier_id = $4)
     ORDER BY po.created_at DESC, po.id DESC LIMIT $5`,
    [storeId, warehouseIds !== null, warehouseIds || [], supplierId, limit, Boolean(canViewCost)],
  );
}

function registerFinanceRoutes(app, { pool, env }) {
  app.get('/api/stores/:storeId/finance/people', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    const kind = request.query?.kind;
    const search = typeof request.query?.q === 'string' ? request.query.q.trim() : '';
    if (!UUID_PATTERN.test(storeId) || !validPartyKind(kind) || search.length > 120) throw new ApiError(400, 'validation_error', 'Thông tin tìm người nộp hoặc nhận tiền không hợp lệ.');
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      requirePermission(membership, 'record_cashbook', 'Tài khoản này không có quyền ghi phiếu thu chi.');
      const result = await client.query(
        `SELECT id, name, detail FROM (${PARTY_LOOKUP[kind]}) person
         WHERE name ILIKE '%' || $2 || '%' OR detail ILIKE '%' || $2 || '%'
         ORDER BY name, id LIMIT 20`, [storeId, search],
      );
      return { people: result.rows };
    });
  });

  app.get('/api/stores/:storeId/finance', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!FINANCE_PAGE_ROLES.has(membership.role)) throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền xem tài chính.');
      const canRecordCashbook = hasPermission(membership, 'record_cashbook');
      const canViewReports = hasPermission(membership, 'view_reports');
      const canEditProducts = hasPermission(membership, 'edit_products');
      const canViewCost = hasPermission(membership, 'view_cost_price');
      const fullFinanceAccess = canRecordCashbook || canViewReports;
      const syncRevision = await storeRevision(client, storeId, membership);
      const cashbookAccess = fullFinanceAccess || membership.role === 'cashier';
      const purchaseAccess = fullFinanceAccess || canEditProducts;
      const warehouseIds = allowedWarehouseIds(membership);
      const queries = [
        () => cashbookAccess ? client.query(
          `SELECT c.id AS movement_id, c.voucher_number, c.direction, c.category, c.amount_vnd::text AS amount_vnd,
                  c.method, c.fund_type, c.movement_kind, c.transfer_group_id, c.reverses_movement_id,
                  c.include_in_pnl, c.source_type, c.source_id, c.void_reason,
                  c.cash_session_id, s.opened_at AS cash_session_opened_at,
                  c.note, c.occurred_at, u.display_name AS actor_name, o.id AS order_id, o.order_number,
                  rev.id AS reversed_by_movement_id,
                  COALESCE(
                    CASE WHEN NULLIF(c.counterparty_name, '') IS NOT NULL
                      THEN jsonb_build_object('kind', COALESCE(c.counterparty_kind, 'other'), 'id', c.counterparty_id, 'name', c.counterparty_name)
                    END,
                    a.metadata->'counterparty'
                  ) AS counterparty,
                  COUNT(*) OVER()::int AS total_count
           FROM cash_movements c
           JOIN users u ON u.id = c.actor_user_id
           LEFT JOIN cash_register_sessions s ON s.store_id = c.store_id AND s.id = c.cash_session_id
           LEFT JOIN payments p ON p.store_id = c.store_id AND p.id = c.source_id AND c.source_type = 'order_payment'
           LEFT JOIN orders o ON o.store_id = c.store_id AND o.id = COALESCE(p.order_id, c.source_id)
             AND c.source_type IN ('order_payment', 'order_change')
           LEFT JOIN cash_movements rev ON rev.store_id = c.store_id AND rev.reverses_movement_id = c.id
           LEFT JOIN LATERAL (
             SELECT metadata FROM audit_events a WHERE $2::boolean AND c.source_type = 'manual_cash_movement'
               AND a.store_id = c.store_id AND a.entity_id = c.source_id AND a.entity_type = 'cash_movement' AND a.action = 'cash_movement.created'
             ORDER BY a.occurred_at DESC LIMIT 1
           ) a ON true
           WHERE c.store_id = $1
             AND ($2::boolean OR c.cash_session_id IN (
               SELECT own.id FROM cash_register_sessions own
               WHERE own.store_id = $1 AND (own.opened_by = $3 OR own.status = 'open')
             ))
           ORDER BY c.occurred_at DESC, c.source_id DESC LIMIT 100`,
          [storeId, fullFinanceAccess, auth.userId]
        ) : Promise.resolve({ rows: [] }),
        () => fullFinanceAccess ? client.query(
          `SELECT s.id, s.name, COALESCE(s.code, '') AS code, COALESCE(s.phone, '') AS phone,
                  COALESCE(s.email, '') AS email, COALESCE(s.tax_code, '') AS tax_code,
                  COALESCE(s.address, '') AS address, COALESCE(s.contact_name, '') AS contact_name,
                  COALESCE(s.group_name, '') AS group_name, COALESCE(s.note, '') AS note,
                  COALESCE(SUM(l.increases_payable_vnd) - SUM(l.decreases_payable_vnd), 0)::text AS balance_vnd,
                  MAX(l.occurred_at) AS last_activity_at
           FROM suppliers s LEFT JOIN supplier_ledger_entries l ON l.store_id = s.store_id AND l.supplier_id = s.id
           WHERE s.store_id = $1 AND s.status = 'active'
           GROUP BY s.id, s.name, s.code, s.phone, s.email, s.tax_code, s.address, s.contact_name, s.group_name, s.note
           ORDER BY s.name`,
          [storeId]
        ) : purchaseAccess ? client.query(
          `SELECT id, name, COALESCE(code, '') AS code, COALESCE(phone, '') AS phone,
                  COALESCE(email, '') AS email, COALESCE(tax_code, '') AS tax_code,
                  COALESCE(address, '') AS address, COALESCE(contact_name, '') AS contact_name,
                  COALESCE(group_name, '') AS group_name, COALESCE(note, '') AS note
           FROM suppliers WHERE store_id = $1 AND status = 'active' ORDER BY name`,
          [storeId]
        ) : Promise.resolve({ rows: [] }),
        () => fullFinanceAccess ? client.query(
          `SELECT COALESCE(SUM(CASE WHEN c.movement_kind = 'reversal' THEN -c.amount_vnd ELSE c.amount_vnd END)
                    FILTER (WHERE COALESCE(orig.direction, c.direction) = 'in' AND c.transfer_group_id IS NULL AND c.occurred_at >= ((date_trunc('day', now() AT TIME ZONE s.timezone)) AT TIME ZONE s.timezone)), 0)::text AS today_in_vnd,
                  COALESCE(SUM(CASE WHEN c.movement_kind = 'reversal' THEN -c.amount_vnd ELSE c.amount_vnd END)
                    FILTER (WHERE COALESCE(orig.direction, c.direction) = 'out' AND c.transfer_group_id IS NULL AND c.occurred_at >= ((date_trunc('day', now() AT TIME ZONE s.timezone)) AT TIME ZONE s.timezone)), 0)::text AS today_out_vnd,
                  COALESCE((SELECT SUM(balance) FROM (
                    SELECT SUM(l.debit_vnd - l.credit_vnd) AS balance FROM customer_ledger_entries l
                    WHERE l.store_id = s.id GROUP BY l.customer_id
                  ) customer_balances WHERE balance > 0), 0)::text AS customer_debt_vnd,
                  COALESCE((SELECT COUNT(*) FROM (
                    SELECT SUM(l.debit_vnd - l.credit_vnd) AS balance FROM customer_ledger_entries l
                    WHERE l.store_id = s.id GROUP BY l.customer_id
                  ) customer_balances WHERE balance > 0), 0)::int AS customer_debt_count,
                  COALESCE((SELECT SUM(balance) FROM (
                    SELECT SUM(l.increases_payable_vnd - l.decreases_payable_vnd) AS balance FROM supplier_ledger_entries l
                    WHERE l.store_id = s.id GROUP BY l.supplier_id
                  ) supplier_balances WHERE balance > 0), 0)::text AS supplier_payable_vnd
           FROM stores s
           LEFT JOIN cash_movements c ON c.store_id = s.id
           LEFT JOIN cash_movements orig ON orig.store_id = c.store_id AND orig.id = c.reverses_movement_id
           WHERE s.id = $1 GROUP BY s.id, s.timezone`,
          [storeId]
        ) : Promise.resolve({ rows: [] }),
        () => fullFinanceAccess ? client.query(
          `SELECT c.id, c.name, COALESCE(c.phone, '') AS phone,
                  SUM(l.debit_vnd - l.credit_vnd)::text AS balance_vnd
           FROM customers c JOIN customer_ledger_entries l ON l.store_id = c.store_id AND l.customer_id = c.id
           WHERE c.store_id = $1 AND c.status = 'active'
           GROUP BY c.id, c.name, c.phone HAVING SUM(l.debit_vnd - l.credit_vnd) > 0
           ORDER BY SUM(l.debit_vnd - l.credit_vnd) DESC, c.name LIMIT 10`,
          [storeId]
        ) : Promise.resolve({ rows: [] }),
        () => purchaseAccess ? recentPurchases(client, storeId, warehouseIds, null, 50, canViewCost) : Promise.resolve({ rows: [] }),
        () => purchaseAccess ? recentPurchaseOrders(client, storeId, warehouseIds, null, 100, canViewCost) : Promise.resolve({ rows: [] }),
      ];
      // These statements share the transaction-bound client; do not overlap client.query calls.
      const results = [];
      for (const query of queries) results.push(await query());
      const [cash, suppliers, summary, customerDebtors, purchases, purchaseOrders] = results;
      return {
        syncRevision,
        movements: cash.rows,
        movementTotal: Number(cash.rows[0]?.total_count || 0),
        suppliers: suppliers.rows,
        customerDebtors: fullFinanceAccess ? customerDebtors.rows : [],
        purchases: purchaseAccess ? purchases.rows : [],
        purchaseOrders: purchaseAccess ? purchaseOrders.rows : [],
        financeAccess: { full: fullFinanceAccess, cashbook: cashbookAccess, purchases: purchaseAccess },
        summary: fullFinanceAccess ? {
          todayInVnd: summary.rows[0]?.today_in_vnd || '0',
          todayOutVnd: summary.rows[0]?.today_out_vnd || '0',
          customerDebtVnd: summary.rows[0]?.customer_debt_vnd || '0',
          customerDebtCount: Number(summary.rows[0]?.customer_debt_count || 0),
          supplierPayableVnd: summary.rows[0]?.supplier_payable_vnd || '0',
        } : null,
      };
    });
  });

  app.get('/api/stores/:storeId/suppliers/:supplierId/ledger', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId, supplierId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(supplierId)) throw new ApiError(400, 'validation_error', 'Nhà cung cấp không hợp lệ.');
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'record_cashbook') && !hasPermission(membership, 'view_reports')) {
        throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền xem công nợ nhà cung cấp.');
      }
      const canViewCost = hasPermission(membership, 'view_cost_price');
      const result = await client.query(
        `SELECT s.id, s.name, COALESCE(s.code, '') AS code, COALESCE(s.phone, '') AS phone,
                COALESCE(s.email, '') AS email, COALESCE(s.tax_code, '') AS tax_code,
                COALESCE(s.address, '') AS address, COALESCE(s.contact_name, '') AS contact_name,
                COALESCE(s.group_name, '') AS group_name, COALESCE(s.note, '') AS note,
                (SELECT COALESCE(SUM(l.increases_payable_vnd) - SUM(l.decreases_payable_vnd), 0)::text
                 FROM supplier_ledger_entries l WHERE l.store_id = s.store_id AND l.supplier_id = s.id) AS balance_vnd,
                (SELECT COALESCE(SUM(l.increases_payable_vnd), 0)::text
                 FROM supplier_ledger_entries l WHERE l.store_id = s.store_id AND l.supplier_id = s.id) AS total_purchased_vnd,
                (SELECT COALESCE(SUM(l.decreases_payable_vnd), 0)::text
                 FROM supplier_ledger_entries l WHERE l.store_id = s.store_id AND l.supplier_id = s.id) AS total_settled_vnd,
                COALESCE((SELECT json_agg(recent ORDER BY recent.occurred_at DESC, recent.id DESC) FROM (
                  SELECT l.id, l.entry_type, l.increases_payable_vnd::text, l.decreases_payable_vnd::text,
                         l.occurred_at, l.note, p.id AS purchase_id, p.purchase_number
                  FROM supplier_ledger_entries l LEFT JOIN purchases p
                    ON p.store_id = l.store_id AND p.id = l.source_id AND l.source_type IN ('purchase', 'purchase_payment')
                  WHERE l.store_id = s.store_id AND l.supplier_id = s.id
                  ORDER BY l.occurred_at DESC, l.id DESC LIMIT 20
                ) recent), '[]'::json) AS entries
         FROM suppliers s WHERE s.store_id = $1 AND s.id = $2`, [storeId, supplierId]
      );
      if (!result.rowCount) throw new ApiError(404, 'supplier_not_found', 'Không tìm thấy nhà cung cấp.');
      const { entries, ...supplier } = result.rows[0];
      const warehouseIds = allowedWarehouseIds(membership);
      const purchases = await recentPurchases(client, storeId, warehouseIds, supplierId, 10, canViewCost);
      const purchaseOrders = await recentPurchaseOrders(client, storeId, warehouseIds, supplierId, 10, canViewCost);
      const returnsRes = await client.query(
        `SELECT ae.entity_id AS id, ae.reason, ae.occurred_at, ae.metadata
         FROM audit_events ae
         WHERE ae.store_id = $1 AND ae.action = 'supplier_return.created'
           AND ae.metadata->>'supplierId' = $2::text
         ORDER BY ae.occurred_at DESC, ae.id DESC LIMIT 10`,
        [storeId, supplierId]
      );
      const supplierReturns = returnsRes.rows.map((r) => ({
        id: r.id,
        return_number: r.metadata?.returnNumber || 'THNCC',
        total_vnd: String(r.metadata?.totalVnd || '0'),
        refund_received_vnd: String(r.metadata?.refundReceivedVnd || '0'),
        returned_at: r.occurred_at,
        note: r.reason || '',
      }));
      return { supplier, entries, purchases: purchases.rows, purchaseOrders: purchaseOrders.rows, supplierReturns };
    });
  });

  function validateSupplierDetails(body = {}) {
    const clean = (val, max) => (typeof val === 'string' ? val.trim().slice(0, max) : '');
    const code = clean(body.code, 40);
    const phone = clean(body.phone, 40);
    const email = clean(body.email, 254);
    const taxCode = clean(body.taxCode ?? body.tax_code, 40);
    const address = clean(body.address, 300);
    const contactName = clean(body.contactName ?? body.contact_name, 120);
    const groupName = clean(body.groupName ?? body.group_name, 80);
    const note = clean(body.note, 500);
    return { code, phone, email, taxCode, address, contactName, groupName, note };
  }

  app.post('/api/stores/:storeId/suppliers', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const body = request.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 160) throw new ApiError(400, 'validation_error', 'Tên nhà cung cấp cần từ 1 đến 160 ký tự.');
    const openingBalance = nonNegativeAmount(body.openingPayableVnd, 'Khoản phải trả ban đầu');
    const details = validateSupplierDetails(body);
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) {
      throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu nhà cung cấp an toàn. Hãy thử lại.');
    }
    const value = { name, openingPayableVnd: openingBalance.toString(), ...details };
    const digest = createHash('sha256').update(JSON.stringify(value)).digest();
    const outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'edit_products') && !hasPermission(membership, 'record_cashbook') && !hasPermission(membership, 'view_reports')) {
        throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền quản lý nhà cung cấp.');
      }
      if (openingBalance > 0n && !hasPermission(membership, 'record_cashbook')) {
        throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền ghi khoản phải trả ban đầu.');
      }
      await client.query('SELECT id FROM stores WHERE id = $1 FOR UPDATE', [storeId]);
      const reserved = await client.query(
        `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
        [storeId, auth.userId, idempotencyKey, digest]
      );
      if (!reserved.rowCount) {
        const previous = await client.query(
          `SELECT request_hash, response_status, response_body FROM idempotency_records
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
          [storeId, auth.userId, idempotencyKey]
        );
        const record = previous.rows[0];
        if (!record || !Buffer.from(record.request_hash).equals(digest)) throw new ApiError(409, 'idempotency_conflict', 'Mã lưu nhà cung cấp đã được dùng cho nội dung khác.');
        if (!record.response_body || !record.response_status) throw new ApiError(409, 'request_in_progress', 'Nhà cung cấp đang được lưu. Hãy thử lại sau.');
        return { status: record.response_status, body: record.response_body, replayed: true };
      }

      const existing = await client.query(
        `SELECT id, name, COALESCE(code, '') AS code, COALESCE(phone, '') AS phone,
                COALESCE(email, '') AS email, COALESCE(tax_code, '') AS tax_code,
                COALESCE(address, '') AS address, COALESCE(contact_name, '') AS contact_name,
                COALESCE(group_name, '') AS group_name, COALESCE(note, '') AS note
         FROM suppliers WHERE store_id = $1 AND status = 'active' AND lower(name) = lower($2)
         ORDER BY created_at, id LIMIT 1 FOR UPDATE`,
        [storeId, name]
      );
      let supplier;
      let created = false;
      if (existing.rowCount) supplier = existing.rows[0];
      else {
        const autoCode = details.code || `NCC-${randomUUID().slice(0, 6).toUpperCase()}`;
        const inserted = await client.query(
          `INSERT INTO suppliers (store_id, name, code, phone, email, tax_code, address, contact_name, group_name, note, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id, name, COALESCE(code, '') AS code, COALESCE(phone, '') AS phone,
                     COALESCE(email, '') AS email, COALESCE(tax_code, '') AS tax_code,
                     COALESCE(address, '') AS address, COALESCE(contact_name, '') AS contact_name,
                     COALESCE(group_name, '') AS group_name, COALESCE(note, '') AS note`,
          [storeId, name, autoCode, details.phone || null, details.email || null,
            details.taxCode, details.address, details.contactName, details.groupName, details.note, auth.userId]
        );
        supplier = inserted.rows[0];
        created = true;
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
           VALUES ($1, $2, 'supplier.created', 'supplier', $3, jsonb_build_object('name', $4::text, 'code', $5::text))`,
          [storeId, auth.userId, supplier.id, supplier.name, supplier.code]
        );
      }

      let openingBalanceEntryId = null;
      if (openingBalance > 0n) {
        openingBalanceEntryId = randomUUID();
        await client.query(
          `INSERT INTO supplier_ledger_entries (store_id, supplier_id, entry_type, increases_payable_vnd, source_type, source_id, note, actor_user_id)
           VALUES ($1, $2, 'manual_credit', $3, 'opening_balance', $4, 'Số dư phải trả mở đầu trước khi sử dụng Slink', $5)`,
          [storeId, supplier.id, openingBalance.toString(), openingBalanceEntryId, auth.userId]
        );
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
           VALUES ($1, $2, 'supplier.opening_balance_recorded', 'supplier', $3, 'Số dư phải trả mở đầu', jsonb_build_object('amountVnd', $4::text, 'ledgerEntryId', $5::text))`,
          [storeId, auth.userId, supplier.id, openingBalance.toString(), openingBalanceEntryId]
        );
      }
      const balance = await client.query(
        `SELECT COALESCE(SUM(increases_payable_vnd) - SUM(decreases_payable_vnd), 0)::text AS balance_vnd,
                MAX(occurred_at) AS last_activity_at
         FROM supplier_ledger_entries WHERE store_id = $1 AND supplier_id = $2`,
        [storeId, supplier.id]
      );
      const status = created ? 201 : 200;
      const response = { supplier: { ...supplier, balance_vnd: balance.rows[0].balance_vnd, last_activity_at: balance.rows[0].last_activity_at, created } };
      await client.query(
        `UPDATE idempotency_records SET response_status = $4, response_body = $5::jsonb, completed_at = now()
         WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
        [storeId, auth.userId, idempotencyKey, status, JSON.stringify(response)]
      );
      return { status, body: response, replayed: false };
    });
    if (outcome.replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(outcome.status).send(outcome.body);
  });

  app.put('/api/stores/:storeId/suppliers/:supplierId', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, supplierId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(supplierId)) {
      throw new ApiError(400, 'validation_error', 'Nhà cung cấp không hợp lệ.');
    }
    const body = request.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 160) {
      throw new ApiError(400, 'validation_error', 'Tên nhà cung cấp cần từ 1 đến 160 ký tự.');
    }
    const details = validateSupplierDetails(body);
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'edit_products') && !hasPermission(membership, 'record_cashbook')) {
        throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền sửa nhà cung cấp.');
      }
      const updated = await client.query(
        `UPDATE suppliers
         SET name = $3,
             code = COALESCE(NULLIF($4, ''), code),
             phone = NULLIF($5, ''),
             email = NULLIF($6, ''),
             tax_code = $7,
             address = $8,
             contact_name = $9,
             group_name = $10,
             note = $11,
             updated_at = now()
         WHERE store_id = $1 AND id = $2 AND status = 'active'
         RETURNING id, name, COALESCE(code, '') AS code, COALESCE(phone, '') AS phone,
                   COALESCE(email, '') AS email, COALESCE(tax_code, '') AS tax_code,
                   COALESCE(address, '') AS address, COALESCE(contact_name, '') AS contact_name,
                   COALESCE(group_name, '') AS group_name, COALESCE(note, '') AS note`,
        [storeId, supplierId, name, details.code, details.phone, details.email,
          details.taxCode, details.address, details.contactName, details.groupName, details.note]
      );
      if (!updated.rowCount) throw new ApiError(404, 'supplier_not_found', 'Không tìm thấy nhà cung cấp.');
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'supplier.updated', 'supplier', $3, jsonb_build_object('name', $4::text))`,
        [storeId, auth.userId, supplierId, name]
      );
      return { supplier: updated.rows[0] };
    });
  });

  app.post('/api/stores/:storeId/suppliers/import', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const rawItems = Array.isArray(request.body?.items) ? request.body.items : [];
    if (!rawItems.length || rawItems.length > 200) {
      throw new ApiError(400, 'validation_error', 'Tệp nhập cần có từ 1 đến 200 nhà cung cấp.');
    }
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) {
      throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã nhập an toàn. Hãy thử lại.');
    }
    const rows = rawItems.map((raw, idx) => {
      const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
      if (name.length < 1 || name.length > 160) {
        throw new ApiError(400, 'validation_error', `Dòng ${idx + 2}: tên nhà cung cấp cần từ 1 đến 160 ký tự.`);
      }
      const openingPayable = nonNegativeAmount(raw?.openingPayableVnd ?? 0, `Dòng ${idx + 2}: công nợ ban đầu`);
      return { name, details: validateSupplierDetails(raw), openingPayable };
    });
    const digest = createHash('sha256').update(JSON.stringify(rows.map(r => ({ ...r, openingPayable: r.openingPayable.toString() })))).digest();
    const outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'edit_products') && !hasPermission(membership, 'record_cashbook')) {
        throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền nhập nhà cung cấp.');
      }
      const reserved = await client.query(
        `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
        [storeId, auth.userId, idempotencyKey, digest]
      );
      if (!reserved.rowCount) {
        const previous = await client.query(
          `SELECT request_hash, response_status, response_body FROM idempotency_records
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
          [storeId, auth.userId, idempotencyKey]
        );
        const rec = previous.rows[0];
        if (!rec || !Buffer.from(rec.request_hash).equals(digest)) throw new ApiError(409, 'idempotency_conflict', 'Mã nhập đã được dùng cho tệp khác.');
        if (!rec.response_body || !rec.response_status) throw new ApiError(409, 'request_in_progress', 'Yêu cầu nhập nhà cung cấp đang được xử lý.');
        return { status: rec.response_status, body: rec.response_body, replayed: true };
      }
      const created = [];
      let skipped = 0;
      for (const row of rows) {
        const exists = await client.query(
          `SELECT id FROM suppliers WHERE store_id = $1 AND status = 'active' AND lower(name) = lower($2) LIMIT 1`,
          [storeId, row.name]
        );
        if (exists.rowCount) { skipped += 1; continue; }
        const autoCode = row.details.code || `NCC-${randomUUID().slice(0, 6).toUpperCase()}`;
        const ins = await client.query(
          `INSERT INTO suppliers (store_id, name, code, phone, email, tax_code, address, contact_name, group_name, note, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id, name, code`,
          [storeId, row.name, autoCode, row.details.phone || null, row.details.email || null,
            row.details.taxCode, row.details.address, row.details.contactName, row.details.groupName, row.details.note, auth.userId]
        );
        if (row.openingPayable > 0n) {
          if (!hasPermission(membership, 'record_cashbook')) {
            throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền ghi nhận công nợ đầu kỳ nhà cung cấp.');
          }
          await client.query(
            `INSERT INTO supplier_ledger_entries (store_id, supplier_id, entry_type, increases_payable_vnd, source_type, source_id, note, actor_user_id)
             VALUES ($1, $2, 'manual_credit', $3, 'opening_balance', $4, 'Công nợ đầu kỳ từ nhập tệp NCC', $5)`,
            [storeId, ins.rows[0].id, row.openingPayable.toString(), randomUUID(), auth.userId]
          );
        }
        created.push(ins.rows[0]);
      }
      const body = { count: created.length, skipped, suppliers: created };
      await client.query(
        `UPDATE idempotency_records SET response_status = 201, response_body = $4::jsonb, completed_at = now()
         WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
        [storeId, auth.userId, idempotencyKey, JSON.stringify(body)]
      );
      return { status: 201, body, replayed: false };
    });
    if (outcome.replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(outcome.status).send(outcome.body);
  });

  app.post('/api/stores/:storeId/suppliers/:supplierId/payments', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, supplierId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(supplierId)) throw new ApiError(400, 'validation_error', 'Cửa hàng hoặc nhà cung cấp không hợp lệ.');
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu khoản thanh toán an toàn. Hãy thử lại.');
    const body = request.body || {};
    const amount = positiveAmount(body.amountVnd);
    const method = body.method || 'cash';
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!METHODS.has(method) || note.length > 300) throw new ApiError(400, 'validation_error', 'Phương thức hoặc ghi chú thanh toán không hợp lệ.');
    const value = { supplierId, amountVnd: amount.toString(), method, note };
    const digest = createHash('sha256').update(JSON.stringify(value)).digest();
    const outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      requirePermission(membership, 'record_cashbook', 'Tài khoản này không có quyền thanh toán nhà cung cấp.');
      const reserved = await client.query(
        `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
        [storeId, auth.userId, idempotencyKey, digest]
      );
      if (!reserved.rowCount) {
        const previous = await client.query(
          `SELECT request_hash, response_status, response_body FROM idempotency_records
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
          [storeId, auth.userId, idempotencyKey]
        );
        const record = previous.rows[0];
        if (!record || !Buffer.from(record.request_hash).equals(digest)) throw new ApiError(409, 'idempotency_conflict', 'Mã lưu khoản thanh toán đã được dùng cho dữ liệu khác.');
        if (!record.response_body || !record.response_status) throw new ApiError(409, 'request_in_progress', 'Khoản thanh toán đang được xử lý. Hãy thử lại sau.');
        return { status: record.response_status, body: record.response_body, replayed: true };
      }
      if (method === 'cash') await client.query('SELECT id FROM stores WHERE id = $1 FOR UPDATE', [storeId]);
      await assertPeriodOpen(client, storeId);
      const cashSessionId = method === 'cash'
        ? await lockActiveCashSession(client, storeId, { cashOutVnd: amount })
        : null;
      const supplier = await client.query(
        `SELECT id, name FROM suppliers WHERE store_id = $1 AND id = $2 AND status = 'active' FOR UPDATE`,
        [storeId, supplierId]
      );
      if (!supplier.rowCount) throw new ApiError(404, 'supplier_not_found', 'Không tìm thấy nhà cung cấp đang hoạt động.');
      const balanceResult = await client.query(
        `SELECT COALESCE(SUM(increases_payable_vnd) - SUM(decreases_payable_vnd), 0)::text AS balance_vnd
         FROM supplier_ledger_entries WHERE store_id = $1 AND supplier_id = $2`,
        [storeId, supplierId]
      );
      const balance = BigInt(balanceResult.rows[0].balance_vnd);
      if (balance <= 0n) throw new ApiError(409, 'no_payable_balance', 'Nhà cung cấp này không còn khoản phải trả.');
      if (amount > balance) throw new ApiError(409, 'payable_exceeded', 'Số tiền thanh toán vượt khoản còn phải trả. Hãy tải lại số dư.');
      const paymentId = randomUUID();
      const description = note || `Thanh toán nhà cung cấp ${supplier.rows[0].name}`;
      await client.query(
        `INSERT INTO supplier_ledger_entries (store_id, supplier_id, entry_type, decreases_payable_vnd, source_type, source_id, note, actor_user_id)
         VALUES ($1, $2, 'payment_debit', $3, 'supplier_payment', $4, $5, $6)`,
        [storeId, supplierId, amount.toString(), paymentId, description, auth.userId]
      );
      await insertCashMovement(client, {
        storeId,
        direction: 'out',
        category: 'Thanh toán nhà cung cấp',
        amountVnd: amount.toString(),
        method,
        sourceType: 'supplier_payment',
        sourceId: paymentId,
        note: description,
        actorUserId: auth.userId,
        cashSessionId,
        counterpartyKind: 'supplier',
        counterpartyId: supplierId,
        counterpartyName: supplier.rows[0].name,
      });
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
         VALUES ($1, $2, 'supplier.payment_recorded', 'supplier', $3, $4, jsonb_build_object('amountVnd', $5::text, 'method', $6::text))`,
        [storeId, auth.userId, supplierId, description, amount.toString(), method]
      );
      const bodyResult = { payment: { id: paymentId, supplierId, amountVnd: amount.toString(), method, note: description, occurredAt: new Date().toISOString() } };
      await client.query(
        `UPDATE idempotency_records SET response_status = 201, response_body = $4::jsonb, completed_at = now()
         WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
        [storeId, auth.userId, idempotencyKey, JSON.stringify(bodyResult)]
      );
      return { status: 201, body: bodyResult, replayed: false };
    });
    if (outcome.replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(outcome.status).send(outcome.body);
  });

  app.post('/api/stores/:storeId/cash-movements', async (request, reply) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 16 || idempotencyKey.length > 200) throw new ApiError(400, 'idempotency_key_required', 'Thiếu mã lưu phiếu an toàn. Hãy thử lại.');
    const body = request.body || {};
    const offline = normalizeOffline(body.offline);
    const direction = body.direction;
    if (!['in', 'out'].includes(direction)) throw new ApiError(400, 'validation_error', 'Loại phiếu thu chi không hợp lệ.');
    const amount = positiveAmount(body.amountVnd);
    const method = body.method || 'cash';
    if (!METHODS.has(method)) throw new ApiError(400, 'validation_error', 'Phương thức thanh toán không hợp lệ.');
    const categoryIdInput = body.categoryId ?? null;
    if (categoryIdInput !== null && (typeof categoryIdInput !== 'string' || !UUID_PATTERN.test(categoryIdInput))) {
      throw new ApiError(400, 'validation_error', 'Mã khoản mục thu chi không hợp lệ.');
    }
    const requestedCategoryId = categoryIdInput ? categoryIdInput.toLowerCase() : null;
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if ((!category && !requestedCategoryId) || category.length > 100 || note.length > 300) throw new ApiError(400, 'validation_error', 'Khoản mục hoặc ghi chú không hợp lệ.');
    const party = body.counterparty;
    if (party != null) {
      if (party.kind === 'other') {
        const pName = typeof party.name === 'string' ? party.name.trim() : '';
        if (!pName || pName.length > 120) throw new ApiError(400, 'validation_error', 'Tên đối tượng khác cần từ 1 đến 120 ký tự.');
      } else if (!validPartyKind(party.kind) || typeof party.id !== 'string' || !UUID_PATTERN.test(party.id)) {
        throw new ApiError(400, 'validation_error', 'Chọn người nộp hoặc nhận tiền trong danh sách.');
      }
    }
    const explicitIncludeInPnl = typeof body.includeInPnl === 'boolean' ? body.includeInPnl : null;
    const value = { direction, amountVnd: amount.toString(), method, category, note };
    if (offline) value.offline = offline;
    if (requestedCategoryId) value.categoryId = requestedCategoryId;
    if (explicitIncludeInPnl !== null) value.includeInPnl = explicitIncludeInPnl;
    if (party) {
      value.counterparty = party.kind === 'other'
        ? { kind: 'other', name: party.name.trim() }
        : { kind: party.kind, id: party.id.toLowerCase() };
    }
    const digest = createHash('sha256').update(JSON.stringify(value)).digest();
    const outcome = await withStore(pool, auth.userId, storeId, async (client, membership) => {
      requirePermission(membership, 'record_cashbook', 'Tài khoản này không có quyền ghi phiếu thu chi.');
      const reserved = await client.query(
        `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
        [storeId, auth.userId, idempotencyKey, digest]
      );
      if (!reserved.rowCount) {
        const previous = await client.query(
          `SELECT request_hash, response_status, response_body FROM idempotency_records
           WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
          [storeId, auth.userId, idempotencyKey]
        );
        const record = previous.rows[0];
        if (!record || !Buffer.from(record.request_hash).equals(digest)) throw new ApiError(409, 'idempotency_conflict', 'Mã lưu phiếu đã được dùng cho dữ liệu khác.');
        if (!record.response_body || !record.response_status) throw new ApiError(409, 'request_in_progress', 'Phiếu đang được xử lý. Hãy thử lại sau.');
        return { status: record.response_status, body: record.response_body, replayed: true };
      }
      let resolvedCategoryName = category;
      let resolvedCategoryPnl = true;
      if (requestedCategoryId) {
        const catRes = await client.query(
          `SELECT id, name, direction, default_include_in_pnl FROM cash_categories WHERE store_id = $1 AND id = $2 AND status = 'active'`,
          [storeId, requestedCategoryId]
        );
        if (!catRes.rowCount || (catRes.rows[0].direction !== 'both' && catRes.rows[0].direction !== direction)) {
          throw new ApiError(404, 'category_not_found', 'Khoản mục thu chi không tồn tại hoặc không khớp chiều thu/chi.');
        }
        resolvedCategoryName = catRes.rows[0].name;
        resolvedCategoryPnl = Boolean(catRes.rows[0].default_include_in_pnl);
      } else if (/góp vốn|gop von|rút vốn|rut von/i.test(resolvedCategoryName)) {
        resolvedCategoryPnl = false;
      }
      const includeInPnl = explicitIncludeInPnl !== null ? explicitIncludeInPnl : resolvedCategoryPnl;

      let counterparty;
      if (value.counterparty) {
        if (value.counterparty.kind === 'other') {
          counterparty = { kind: 'other', id: null, name: value.counterparty.name };
        } else {
          const { kind, id } = value.counterparty;
          const result = await client.query(`SELECT name FROM (${PARTY_LOOKUP[kind]}) person WHERE id = $2`, [storeId, id]);
          if (!result.rowCount) throw new ApiError(404, 'counterparty_not_found', 'Người nộp hoặc nhận tiền không còn trong danh sách của cửa hàng.');
          counterparty = { kind, id, name: result.rows[0].name };
        }
      }
      await beginOffline(client, offline);
      await assertPeriodOpen(client, storeId, offline?.occurredAt || null);
      const movementId = randomUUID();
      const cashSessionId = method === 'cash'
        ? await lockActiveCashSession(client, storeId, { cashOutVnd: direction === 'out' ? amount : 0n })
        : null;
      const inserted = await insertCashMovement(client, {
        storeId,
        direction,
        category: resolvedCategoryName,
        amountVnd: amount.toString(),
        method,
        sourceType: 'manual_cash_movement',
        sourceId: movementId,
        note,
        actorUserId: auth.userId,
        cashSessionId,
        categoryId: requestedCategoryId,
        includeInPnl,
        counterpartyKind: counterparty?.kind || null,
        counterpartyId: counterparty?.id || null,
        counterpartyName: counterparty?.name || '',
      });
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
         VALUES ($1, $2, 'cash_movement.created', 'cash_movement', $3, $4, $5::jsonb)`,
        [storeId, auth.userId, movementId, note || resolvedCategoryName, JSON.stringify({ direction, voucherNumber: inserted.voucher_number, includeInPnl, amountVnd: amount.toString(), ...(counterparty ? { counterparty } : {}) })]
      );
      const bodyResult = {
        movement: {
          id: movementId,
          movementId: inserted.id,
          voucherNumber: inserted.voucher_number,
          fundType: inserted.fund_type,
          includeInPnl,
          direction,
          category: resolvedCategoryName,
          amountVnd: amount.toString(),
          method,
          note,
          ...(counterparty ? { counterparty } : {}),
          occurredAt: offline?.occurredAt || inserted.occurred_at,
        },
      };
      await recordOffline(client, { storeId, userId: auth.userId, key: idempotencyKey, kind: 'cash', entityId: movementId, metadata: offline });
      await client.query(
        `UPDATE idempotency_records SET response_status = 201, response_body = $4::jsonb, completed_at = now()
         WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
        [storeId, auth.userId, idempotencyKey, JSON.stringify(bodyResult)]
      );
      return { status: 201, body: bodyResult, replayed: false };
    });
    if (outcome.replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(outcome.status).send(outcome.body);
  });

  registerFinanceVoucherRoutes(app, { pool, env });
}

module.exports = { registerFinanceRoutes, positiveAmount };
