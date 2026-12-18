'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { authenticate, requireCsrf, ApiError } = require('./auth');
const { UUID_PATTERN, withStore } = require('./db');
const { canAccessWarehouse, allowedWarehouseIds } = require('./warehouse-access');
const { hasPermission } = require('./rbac');
const { insertCashMovement } = require('./cashbook-ledger');
const { lockActiveCashSession } = require('./cash-register');
const { assertPeriodOpen } = require('./finance-period-lock');

const ROOT = '/api/stores/:storeId/ops';
const roles = new Set(['owner', 'manager', 'cashier']);
const managers = new Set(['owner', 'manager']);
const inventoryReaders = new Set(['owner', 'manager', 'stockkeeper', 'cashier']);

function assertOpsPolicy(m, policy) {
  if (policy === 'finance_read') {
    if (!['owner', 'manager', 'accountant'].includes(m.role) && !hasPermission(m, 'view_reports') && !hasPermission(m, 'record_cashbook')) {
      fail(403, 'forbidden', 'Tài khoản này không có quyền xem dữ liệu kế toán và tài chính.');
    }
    return;
  }
  if (policy === 'finance_write') {
    if (managers.has(m.role) || (m.role === 'accountant' && hasPermission(m, 'record_cashbook'))) return;
    fail(403, 'forbidden', 'Chỉ quản lý hoặc kế toán có quyền thu chi mới được thao tác.');
  }
  if (policy === 'inventory_read') {
    if (!inventoryReaders.has(m.role) && !hasPermission(m, 'edit_products')) {
      fail(403, 'forbidden', 'Không có quyền xem dữ liệu kho hàng.');
    }
    return;
  }
  if (policy === 'inventory_write') {
    if (managers.has(m.role) || hasPermission(m, 'edit_products')) return;
    fail(403, 'forbidden', 'Chỉ quản lý hoặc nhân viên kho có quyền hàng hóa mới được thao tác.');
  }
  if (policy === true || policy === 'manager') {
    if (!managers.has(m.role)) fail(403, 'forbidden', 'Chỉ quản lý/chủ cửa hàng được thao tác.');
    return;
  }
  if (!roles.has(m.role)) fail(403, 'forbidden', 'Không có quyền truy cập.');
}

function fail(status, code, message) {
  throw new ApiError(status, code, message);
}

function bad(message) {
  fail(400, 'validation_error', message);
}

function id(v) {
  if (typeof v !== 'string' || !UUID_PATTERN.test(v)) bad('Mã bản ghi không hợp lệ.');
  return v.toLowerCase();
}

function txt(v, min, max, label) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max || /[\x00-\x1f\x7f]/.test(s)) bad(label + ' không hợp lệ.');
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

async function audit(c, s, u, act, kind, rid, reason = '') {
  await c.query(
    'INSERT INTO audit_events(store_id,actor_user_id,action,entity_type,entity_id,reason) VALUES($1,$2,$3,$4,$5,$6)',
    [s, u, 'ops.' + act, kind, rid, reason]
  );
}

async function claimIdempotency(c, s, u, req, payload) {
  const rawKey = req.headers?.['idempotency-key'];
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (key.length < 8 || key.length > 200) {
    fail(400, 'idempotency_key_required', 'Thiếu mã lưu thao tác an toàn (idempotency-key).');
  }
  const digest = createHash('sha256').update(JSON.stringify(payload ?? {})).digest();
  const reserved = await c.query(
    `INSERT INTO idempotency_records (store_id, actor_user_id, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING idempotency_key`,
    [s, u, key, digest]
  );
  if (reserved.rowCount) return { key, replayed: false };
  const prev = await c.query(
    `SELECT request_hash, response_status, response_body FROM idempotency_records
     WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3 FOR UPDATE`,
    [s, u, key]
  );
  const rec = prev.rows[0];
  if (!rec || !Buffer.from(rec.request_hash).equals(digest)) {
    fail(409, 'idempotency_conflict', 'Mã lưu thao tác đã được dùng cho dữ liệu khác.');
  }
  if (!rec.response_status || !rec.response_body) {
    fail(409, 'request_in_progress', 'Yêu cầu đang được xử lý. Hãy thử lại sau.');
  }
  return { key, replayed: true, code: rec.response_status, data: rec.response_body };
}

async function saveIdempotency(c, s, u, key, status, data) {
  await c.query(
    `UPDATE idempotency_records SET response_status = $4, response_body = $5::jsonb, completed_at = now()
     WHERE store_id = $1 AND actor_user_id = $2 AND idempotency_key = $3`,
    [s, u, key, status, JSON.stringify(data)]
  );
}

function registerOpsExtensionsRoutes(app, { pool, env }) {
  function add(method, suffix, handle, policy = 'pos') {
    app.route({
      method,
      url: ROOT + suffix,
      handler: async (req, res) => {
        const user = await authenticate(pool, req);
        res.header('cache-control', 'no-store');
        if (method !== 'GET') requireCsrf(req, env);
        const s = id(req.params.storeId);
        const out = await withStore(pool, user.userId, s, (c, m) => {
          assertOpsPolicy(m, policy);
          return handle(c, s, user.userId, req, m);
        });
        if (out.replayed) res.header('idempotent-replayed', 'true');
        return res.code(out.code || 200).send(out.data);
      }
    });
  }

  // 1. Finance Period Lock / Reopen (DT-20), Budgets & P&L (DT-13, DT-24)
  add('GET', '/finance/periods', async (c, s) => {
    const locks = (await c.query('SELECT id, period_month, locked, locked_at, reopen_reason, reopened_at FROM finance_period_locks WHERE store_id=$1 ORDER BY period_month DESC', [s])).rows;
    const budgets = (await c.query('SELECT id, period_month, scope_name, revenue_target_vnd::text, expense_budget_vnd::text FROM finance_budgets WHERE store_id=$1 ORDER BY period_month DESC, scope_name', [s])).rows;
    return { data: { periodLocks: locks, budgets } };
  }, 'finance_read');

  add('POST', '/finance/periods/lock', async (c, s, u, req, m) => {
    if (m.role !== 'owner') fail(403, 'forbidden', 'Chỉ chủ cửa hàng được khóa/mở lại kỳ kế toán.');
    const b = req.body || {};
    const month = txt(b.periodMonth, 7, 7, 'Kỳ tháng YYYY-MM');
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) bad('Kỳ phải có dạng YYYY-MM.');
    const lock = b.locked !== false;
    const reason = !lock ? txt(b.reason, 2, 240, 'Lý do mở lại kỳ') : '';
    const q = await c.query(
      `INSERT INTO finance_period_locks(store_id, period_month, locked, locked_by, reopen_reason, reopened_by, reopened_at)
       VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (store_id, period_month) DO UPDATE
       SET locked=$3, locked_by=CASE WHEN $3 THEN $4 ELSE finance_period_locks.locked_by END,
           locked_at=CASE WHEN $3 THEN now() ELSE finance_period_locks.locked_at END,
           reopen_reason=$5, reopened_by=CASE WHEN NOT $3 THEN $4 ELSE NULL END,
           reopened_at=CASE WHEN NOT $3 THEN now() ELSE NULL END
       RETURNING id, period_month, locked, reopen_reason`,
      [s, month, lock, u, reason, !lock ? u : null, !lock ? new Date().toISOString() : null]
    );
    await audit(c, s, u, lock ? 'period_locked' : 'period_reopened', 'finance_period_lock', q.rows[0].id, reason || month);
    return { data: { periodLock: q.rows[0] } };
  }, true);

  add('POST', '/finance/budgets', async (c, s, u, req) => {
    const b = req.body || {};
    const month = txt(b.periodMonth, 7, 7, 'Kỳ tháng');
    const scope = txt(b.scopeName, 1, 60, 'Phạm vi ngân sách');
    const target = vnd(b.revenueTargetVnd ?? 0, 'Chỉ tiêu doanh thu');
    const budget = vnd(b.expenseBudgetVnd ?? 0, 'Ngân sách chi phí');
    const q = await c.query(
      `INSERT INTO finance_budgets(store_id, period_month, scope_name, revenue_target_vnd, expense_budget_vnd)
       VALUES($1,$2,$3,$4::bigint,$5::bigint)
       ON CONFLICT (store_id, period_month, scope_name) DO UPDATE
       SET revenue_target_vnd=$4::bigint, expense_budget_vnd=$5::bigint
       RETURNING id, period_month, scope_name, revenue_target_vnd::text, expense_budget_vnd::text`,
      [s, month, scope, target, budget]
    );
    await audit(c, s, u, 'budget_saved', 'finance_budget', q.rows[0].id, `${month}:${scope}`);
    return { code: 201, data: { budget: q.rows[0] } };
  }, 'finance_write');

  add('GET', '/finance/pnl-by-warehouse', async (c, s) => {
    const byWarehouse = (await c.query(
      `SELECT w.id AS warehouse_id, w.name AS warehouse_name,
              COALESCE((SELECT SUM(o.total_vnd) FROM orders o WHERE o.store_id=w.store_id AND o.warehouse_id=w.id AND o.status='completed'), 0)::text AS revenue_vnd,
              COALESCE((SELECT ROUND(SUM(ol.quantity * ol.unit_cost_vnd))::bigint
                        FROM orders o JOIN order_lines ol ON ol.store_id=o.store_id AND ol.order_id=o.id
                        WHERE o.store_id=w.store_id AND o.warehouse_id=w.id AND o.status='completed'), 0)::text AS cogs_vnd
       FROM warehouses w WHERE w.store_id=$1 ORDER BY w.name`,
      [s]
    )).rows.map(r => ({
      ...r,
      grossProfitVnd: (BigInt(r.revenue_vnd) - BigInt(r.cogs_vnd)).toString()
    }));
    const totalOutflow = (await c.query(
      `SELECT COALESCE(SUM(CASE WHEN cm.movement_kind = 'reversal' THEN -cm.amount_vnd ELSE cm.amount_vnd END), 0)::text AS out_vnd
       FROM cash_movements cm
       LEFT JOIN cash_movements orig ON orig.store_id = cm.store_id AND orig.id = cm.reverses_movement_id
       WHERE cm.store_id = $1
         AND COALESCE(orig.direction, cm.direction) = 'out'
         AND cm.movement_kind <> 'transfer'
         AND cm.transfer_group_id IS NULL`,
      [s]
    )).rows[0].out_vnd;
    return { data: { byWarehouse, totalCashOutflowVnd: totalOutflow } };
  }, 'finance_read');

  // 2. Reconciliation batches (DT-18, DT-19, CA-32, BH-27)
  add('GET', '/reconciliation', async (c, s) => {
    const rows = (await c.query('SELECT id, source_kind, reference, expected_vnd::text, matched_vnd::text, fee_vnd::text, discrepancy_vnd::text, status, notes, created_at FROM reconciliation_batches WHERE store_id=$1 ORDER BY created_at DESC LIMIT 100', [s])).rows;
    return { data: { batches: rows } };
  }, 'finance_read');

  add('POST', '/reconciliation', async (c, s, u, req) => {
    const b = req.body || {};
    const kind = b.sourceKind;
    if (!['bank_qr', 'card', 'cod_shipper', 'ota', 'food_app', 'marketplace'].includes(kind)) bad('Loại đối soát không hợp lệ.');
    const ref = txt(b.reference, 1, 60, 'Mã lô đối soát');
    const exp = BigInt(vnd(b.expectedVnd, 'Số phải thu kỳ vọng'));
    const mat = BigInt(vnd(b.matchedVnd, 'Số thực nhận'));
    const fee = BigInt(vnd(b.feeVnd ?? 0, 'Phí kênh/sàn'));
    const diff = mat + fee - exp;
    const status = diff === 0n ? 'matched' : 'discrepancy';
    const notes = txt(b.notes || '', 0, 240, 'Ghi chú');
    const q = await c.query(
      `INSERT INTO reconciliation_batches(store_id, source_kind, reference, expected_vnd, matched_vnd, fee_vnd, discrepancy_vnd, status, notes)
       VALUES($1,$2,$3,$4::bigint,$5::bigint,$6::bigint,$7::bigint,$8,$9)
       ON CONFLICT (store_id, source_kind, reference) DO UPDATE
       SET expected_vnd=$4::bigint, matched_vnd=$5::bigint, fee_vnd=$6::bigint, discrepancy_vnd=$7::bigint, status=$8, notes=$9
       RETURNING id, source_kind, reference, expected_vnd::text, matched_vnd::text, fee_vnd::text, discrepancy_vnd::text, status`,
      [s, kind, ref, exp.toString(), mat.toString(), fee.toString(), diff.toString(), status, notes]
    );
    await audit(c, s, u, 'reconciliation_recorded', 'reconciliation_batch', q.rows[0].id, `${kind}:${ref}`);
    return { code: 201, data: { batch: q.rows[0] } };
  }, 'finance_write');

  // 3. E-invoice POS / MTT & Tax breakdown (BH-31, BH-32, HH-15, DT-17)
  add('POST', '/products/:id/tax-catalog', async (c, s, u, req) => {
    const pid = id(req.params.id), b = req.body || {};
    const taxBps = intRange(b.taxRateBps ?? 0, 0, 5000, 'Thuế suất (bps)');
    const inclusive = b.taxInclusive !== false;
    const seasonTag = txt(b.seasonTag || '', 0, 40, 'Mùa hàng');
    const collectionName = txt(b.collectionName || '', 0, 60, 'Bộ sưu tập');
    const brandName = txt(b.brandName || '', 0, 60, 'Thương hiệu');
    const q = await c.query(
      `UPDATE products SET tax_rate_bps=$3, tax_inclusive=$4, season_tag=$5, collection_name=$6, brand_name=$7
       WHERE store_id=$1 AND id=$2 RETURNING id, tax_rate_bps, tax_inclusive, season_tag, collection_name, brand_name`,
      [s, pid, taxBps, inclusive, seasonTag, collectionName, brandName]
    );
    if (!q.rowCount) fail(404, 'product_not_found', 'Không tìm thấy hàng hóa.');
    await audit(c, s, u, 'product_catalog_attrs_updated', 'product', pid);
    return { data: { product: q.rows[0] } };
  }, 'inventory_write');

  add('POST', '/einvoices', async (c, s, u, req) => {
    const b = req.body || {};
    const orderId = id(b.orderId);
    const kind = ['issue', 'adjust', 'replace'].includes(b.docKind) ? b.docKind : 'issue';
    const parentId = b.parentEinvoiceId ? id(b.parentEinvoiceId) : null;
    const ord = await c.query('SELECT id, total_vnd::text FROM orders WHERE store_id=$1 AND id=$2', [s, orderId]);
    if (!ord.rowCount) fail(404, 'order_not_found', 'Không tìm thấy đơn hàng.');
    const total = BigInt(b.totalVnd !== undefined ? vnd(b.totalVnd, 'Tổng tiền HĐĐT') : ord.rows[0].total_vnd);
    const taxRateBps = BigInt(intRange(b.taxRateBps ?? 800, 0, 5000, 'Thuế suất'));
    const subtotal = (total * 10000n) / (10000n + taxRateBps);
    const taxVnd = total - subtotal;
    const invNum = txt(b.invoiceNumber || 'MTT-' + Date.now().toString().slice(-6), 1, 30, 'Số HĐĐT');
    const q = await c.query(
      `INSERT INTO einvoice_documents(store_id, order_id, doc_kind, parent_einvoice_id, invoice_number, subtotal_vnd, tax_vnd, total_vnd, buyer_tax_code, buyer_name, reason)
       VALUES($1,$2,$3,$4,$5,$6::bigint,$7::bigint,$8::bigint,$9,$10,$11)
       RETURNING id, order_id, doc_kind, invoice_number, subtotal_vnd::text, tax_vnd::text, total_vnd::text, tax_authority_status`,
      [s, orderId, kind, parentId, invNum, subtotal.toString(), taxVnd.toString(), total.toString(), txt(b.buyerTaxCode || '', 0, 30, 'MST'), txt(b.buyerName || '', 0, 120, 'Tên người mua'), txt(b.reason || '', 0, 240, 'Lý do')]
    );
    await audit(c, s, u, 'einvoice_' + kind, 'einvoice_document', q.rows[0].id, invNum);
    return { code: 201, data: { einvoice: q.rows[0] } };
  }, 'finance_write');

  // 4. Inventory: extra barcodes, bins, FEFO & quarantine, cross-warehouse size lookup, landed cost, aging & replenishment
  add('POST', '/barcodes', async (c, s, u, req) => {
    const b = req.body || {};
    const productId = id(b.productId);
    const barcode = txt(b.barcode, 1, 64, 'Mã vạch phụ');
    const label = txt(b.label || 'Quy cách', 0, 40, 'Nhãn mã vạch');
    const q = await c.query(
      `INSERT INTO product_extra_barcodes(store_id, product_id, barcode, label) VALUES($1,$2,$3,$4)
       RETURNING id, product_id, barcode, label`,
      [s, productId, barcode, label]
    );
    await audit(c, s, u, 'barcode_added', 'product', productId, barcode);
    return { code: 201, data: { extraBarcode: q.rows[0] } };
  }, 'inventory_write');

  add('GET', '/barcodes/lookup', async (c, s, u, req) => {
    const code = txt(req.query?.code || '', 1, 64, 'Mã vạch');
    const q = await c.query(
      `SELECT p.id, p.sku, p.name, p.sale_price_vnd::text FROM products p
       WHERE p.store_id=$1 AND (p.sku=$2 OR EXISTS (SELECT 1 FROM product_extra_barcodes eb WHERE eb.store_id=p.store_id AND eb.product_id=p.id AND eb.barcode=$2))`,
      [s, code]
    );
    return { data: { product: q.rows[0] || null } };
  }, 'inventory_read');

  add('POST', '/bins', async (c, s, u, req) => {
    const b = req.body || {};
    const warehouseId = id(b.warehouseId), productId = id(b.productId);
    const binCode = txt(b.binCode, 1, 40, 'Mã kệ/ô').toUpperCase();
    const qty = Number(b.quantity ?? 0);
    if (!Number.isFinite(qty) || qty < 0) bad('Số lượng trong ô không hợp lệ.');
    const q = await c.query(
      `INSERT INTO inventory_bins(store_id, warehouse_id, product_id, bin_code, quantity) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT (store_id, warehouse_id, product_id, bin_code) DO UPDATE SET quantity=$5, updated_at=now()
       RETURNING id, warehouse_id, product_id, bin_code, quantity::text`,
      [s, warehouseId, productId, binCode, qty]
    );
    await audit(c, s, u, 'bin_updated', 'inventory_bin', q.rows[0].id, binCode);
    return { code: 201, data: { bin: q.rows[0] } };
  }, 'inventory_write');

  add('POST', '/batches/:id/quarantine', async (c, s, u, req, m) => {
    const bid = id(req.params.id), quarantined = req.body?.quarantined;
    if (typeof quarantined !== 'boolean') fail(400, 'validation_error', 'Chọn trạng thái cách ly lô.');
    const reason = txt(req.body?.reason || '', 0, 200, 'Lý do cách ly');
    const q = await c.query(
      `UPDATE product_batches SET quarantined=$3, quarantine_reason=$4, updated_at=now()
       WHERE store_id=$1 AND id=$2 AND ($5::uuid[] IS NULL OR warehouse_id=ANY($5))
       RETURNING id, batch_code, quarantined, quarantine_reason`,
      [s, bid, quarantined, reason, allowedWarehouseIds(m)]
    );
    if (!q.rowCount) fail(404, 'batch_not_found', 'Không tìm thấy lô.');
    await audit(c, s, u, quarantined ? 'batch_quarantined' : 'batch_released', 'product_batch', bid, reason);
    return { data: { batch: q.rows[0] } };
  }, 'inventory_write');

  add('GET', '/batches/fefo-pick', async (c, s, u, req, m) => {
    const pid = id(req.query?.productId), wid = id(req.query?.warehouseId);
    if (!canAccessWarehouse(m, wid)) fail(403, 'warehouse_forbidden', 'Bạn không có quyền xem kho này.');
    const rows = (await c.query(
      `SELECT id, batch_code, expiry_date::text, quantity::text FROM product_batches
       WHERE store_id=$1 AND product_id=$2 AND warehouse_id=$3 AND quantity>0 AND quarantined=false
       AND (expiry_date IS NULL OR expiry_date >= (now() AT TIME ZONE (SELECT timezone FROM stores WHERE id=$1))::date)
       ORDER BY expiry_date ASC NULLS LAST, received_at ASC, id`,
      [s, pid, wid]
    )).rows;
    return { data: { fefoBatches: rows } };
  }, 'inventory_read');

  add('GET', '/inventory/health', async (c, s) => {
    const lowStock = (await c.query(
      `SELECT p.id AS product_id, p.sku, p.name, COALESCE(SUM(ib.on_hand - ib.reserved), 0)::text AS available
       FROM products p LEFT JOIN inventory_balances ib ON ib.store_id=p.store_id AND ib.product_id=p.id
       WHERE p.store_id=$1 AND p.status='active' AND p.inventory_tracked=true
       GROUP BY p.id, p.sku, p.name ORDER BY available ASC LIMIT 50`,
      [s]
    )).rows;
    const crossWarehouseSizes = (await c.query(
      `SELECT ib.warehouse_id, w.name AS warehouse_name, p.id AS product_id, p.sku, p.name, p.season_tag, p.collection_name, (ib.on_hand - ib.reserved)::text AS available
       FROM inventory_balances ib JOIN warehouses w ON w.store_id=ib.store_id AND w.id=ib.warehouse_id
       JOIN products p ON p.store_id=ib.store_id AND p.id=ib.product_id
       WHERE ib.store_id=$1 AND (ib.on_hand - ib.reserved) > 0 ORDER BY p.name, w.name LIMIT 100`,
      [s]
    )).rows;
    return { data: { lowStockSuggestions: lowStock, crossWarehouseAvailability: crossWarehouseSizes } };
  }, 'inventory_read');

  add('POST', '/inventory/landed-cost-allocate', async (c, s, u, req) => {
    const b = req.body || {};
    const extraCost = BigInt(vnd(b.extraCostVnd, 'Chi phí phân bổ', false));
    const lines = Array.isArray(b.lines) ? b.lines : [];
    if (!lines.length || lines.length > 50) bad('Cần 1–50 dòng để phân bổ chi phí nhập.');
    const totalBase = lines.reduce((sum, l) => sum + BigInt(vnd(l.baseCostVnd, 'Giá trị gốc')), 0n);
    if (totalBase <= 0n) bad('Tổng giá trị gốc phải > 0.');
    let allocatedSum = 0n;
    const allocated = lines.map((l, idx) => {
      const base = BigInt(l.baseCostVnd);
      const share = idx === lines.length - 1 ? (extraCost - allocatedSum) : (extraCost * base) / totalBase;
      allocatedSum += share;
      return { productId: id(l.productId), extraAllocatedVnd: share.toString(), newTotalCostVnd: (base + share).toString() };
    });
    await audit(c, s, u, 'landed_cost_allocated', 'store', s, `Extra=${extraCost}`);
    return { data: { extraCostVnd: extraCost.toString(), allocated } };
  }, 'inventory_write');

  // 5. No-receipt & Cross-branch retail returns (TT-15, TT-16, TT-17)
  add('POST', '/returns/unlinked', async (c, s, u, req, m) => {
    const b = req.body || {};
    const warehouseId = id(b.warehouseId), productId = id(b.productId);
    if (!canAccessWarehouse(m, warehouseId)) fail(403, 'warehouse_forbidden', 'Bạn không có quyền trả hàng về kho này.');
    const qty = intRange(b.quantity, 1, 10000, 'Số lượng trả');
    const refundVnd = vnd(b.refundVnd, 'Số tiền hoàn');
    const method = ['cash', 'bank_transfer', 'store_credit'].includes(b.method) ? b.method : 'cash';
    const conditionGrade = ['good', 'dirty', 'damaged'].includes(b.conditionGrade) ? b.conditionGrade : 'good';
    const reason = txt(b.reason, 2, 240, 'Lý do trả hàng');
    const customerId = b.customerId ? id(b.customerId) : null;
    if (method === 'store_credit' && !customerId) {
      bad('Cần chọn khách hàng khi hoàn tiền vào ví/công nợ khách hàng.');
    }

    const idem = await claimIdempotency(c, s, u, req, {
      warehouseId, productId, qty, refundVnd, method, conditionGrade, reason, customerId,
    });
    if (idem.replayed) return idem;
    await assertPeriodOpen(c, s);

    const whRes = await c.query(`SELECT id, status FROM warehouses WHERE store_id=$1 AND id=$2 FOR SHARE`, [s, warehouseId]);
    if (!whRes.rowCount || whRes.rows[0].status !== 'active') fail(409, 'warehouse_inactive', 'Kho không tồn tại hoặc đã ngừng hoạt động.');
    const prodRes = await c.query(
      `SELECT id, status, sale_price_vnd::text AS sale_price_vnd, inventory_tracked, serial_tracked
       FROM products WHERE store_id=$1 AND id=$2 FOR SHARE`,
      [s, productId]
    );
    if (!prodRes.rowCount) fail(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
    const product = prodRes.rows[0];
    if (product.status !== 'active') fail(409, 'product_inactive', 'Sản phẩm đã ngừng kinh doanh.');
    if (product.serial_tracked) fail(409, 'serial_return_requires_order', 'Hàng theo dõi serial cần hoàn trả theo hóa đơn gốc.');

    const maxRefundVnd = BigInt(product.sale_price_vnd) * BigInt(qty);
    if (BigInt(refundVnd) > maxRefundVnd) {
      fail(409, 'over_refund_not_allowed', 'Số tiền hoàn không được vượt quá đơn giá bán hiện tại nhân số lượng trả.');
    }

    if (customerId) {
      const custRes = await c.query(`SELECT id, status FROM customers WHERE store_id=$1 AND id=$2 FOR UPDATE`, [s, customerId]);
      if (!custRes.rowCount || custRes.rows[0].status !== 'active') fail(404, 'customer_not_found', 'Không tìm thấy khách hàng.');
    }

    const returnId = randomUUID();
    if (conditionGrade === 'good' && product.inventory_tracked) {
      const balUpd = await c.query(
        `INSERT INTO inventory_balances(store_id, warehouse_id, product_id, on_hand)
         VALUES($1,$2,$3,$4::numeric)
         ON CONFLICT (store_id, warehouse_id, product_id) DO UPDATE SET on_hand=inventory_balances.on_hand+$4::numeric, version=inventory_balances.version+1, updated_at=now()
         RETURNING on_hand::text AS on_hand`,
        [s, warehouseId, productId, qty]
      );
      await c.query(
        `INSERT INTO inventory_movements(store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
         VALUES($1,$2,$3,'return',$4::numeric,$5::numeric,$6,'retail_unlinked_return',$7,$8)`,
        [s, warehouseId, productId, qty, balUpd.rows[0].on_hand, reason, returnId, u]
      );
    }

    let cmId = null;
    if (BigInt(refundVnd) > 0n && method !== 'store_credit') {
      const cashSessionId = method === 'cash'
        ? await lockActiveCashSession(c, s, { cashOutVnd: BigInt(refundVnd) })
        : null;
      const inserted = await insertCashMovement(c, {
        storeId: s,
        direction: 'out',
        category: 'Hoàn trả hàng không hóa đơn',
        amountVnd: refundVnd,
        method,
        sourceType: 'retail_unlinked_return',
        sourceId: returnId,
        note: reason,
        actorUserId: u,
        cashSessionId,
        includeInPnl: true,
        counterpartyKind: customerId ? 'customer' : null,
        counterpartyId: customerId || null,
      });
      cmId = inserted.id;
    }

    const q = await c.query(
      `INSERT INTO retail_unlinked_returns(id, store_id, customer_id, warehouse_id, product_id, quantity, refund_vnd, method, condition_grade, reason, cash_movement_id)
       VALUES($1,$2,$3,$4,$5,$6,$7::bigint,$8,$9,$10,$11) RETURNING id, condition_grade, refund_vnd::text, method`,
      [returnId, s, customerId, warehouseId, productId, qty, refundVnd, method, conditionGrade, reason, cmId]
    );

    if (method === 'store_credit' && BigInt(refundVnd) > 0n) {
      await c.query(
        `INSERT INTO customer_ledger_entries(store_id, customer_id, entry_type, credit_vnd, source_type, source_id, note, actor_user_id)
         VALUES($1,$2,'return_credit',$3::bigint,'retail_unlinked_return',$4,$5,$6)`,
        [s, customerId, refundVnd, returnId, `Hoàn trả không hóa đơn: ${reason}`, u]
      );
    }

    await audit(c, s, u, 'unlinked_return_recorded', 'retail_unlinked_return', q.rows[0].id, conditionGrade);
    const data = { unlinkedReturn: q.rows[0] };
    await saveIdempotency(c, s, u, idem.key, 201, data);
    return { code: 201, data };
  }, true);

  // 6. Gift cards / prepaid wallet (CA-30, TT-20, CRM-16)
  add('GET', '/gift-cards', async (c, s) => {
    const giftCards = (await c.query(
      `SELECT id, customer_id, card_code, initial_vnd::text, balance_vnd::text, status, created_at
       FROM gift_cards WHERE store_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [s]
    )).rows;
    return { data: { giftCards } };
  });

  add('POST', '/gift-cards', async (c, s, u, req) => {
    const b = req.body || {};
    const cardCode = txt(b.cardCode, 3, 40, 'Mã thẻ quà / ví').toUpperCase();
    const amountVnd = vnd(b.initialVnd, 'Giá trị thẻ', false);
    const customerId = b.customerId ? id(b.customerId) : null;
    const q = await c.query(
      `INSERT INTO gift_cards(store_id, customer_id, card_code, initial_vnd, balance_vnd)
       VALUES($1,$2,$3,$4::bigint,$4::bigint) RETURNING id, card_code, initial_vnd::text, balance_vnd::text, status`,
      [s, customerId, cardCode, amountVnd]
    );
    await audit(c, s, u, 'gift_card_issued', 'gift_card', q.rows[0].id, cardCode);
    return { code: 201, data: { giftCard: q.rows[0] } };
  }, true);

  add('POST', '/gift-cards/:id/redeem', async (c, s, u, req) => {
    const gid = id(req.params.id), amount = BigInt(vnd(req.body?.amountVnd, 'Số tiền trừ ví', false));
    const cur = await c.query('SELECT * FROM gift_cards WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, gid]);
    if (!cur.rowCount) fail(404, 'gift_card_not_found', 'Không tìm thấy thẻ quà tặng.');
    const gc = cur.rows[0];
    if (gc.status !== 'active' || BigInt(gc.balance_vnd) < amount) fail(409, 'gift_card_insufficient', 'Số dư thẻ không đủ hoặc thẻ đã khóa.');
    const rem = BigInt(gc.balance_vnd) - amount;
    const upd = await c.query(
      `UPDATE gift_cards SET balance_vnd=$3::bigint, status=CASE WHEN $3=0 THEN 'exhausted' ELSE 'active' END
       WHERE store_id=$1 AND id=$2 RETURNING id, card_code, balance_vnd::text, status`,
      [s, gid, rem.toString()]
    );
    await audit(c, s, u, 'gift_card_redeemed', 'gift_card', gid);
    return { data: { giftCard: upd.rows[0] } };
  });

  // 7. CRM: duplicates, consent, export/anonymize, interactions & LTV (CRM-04, 11, 17, 18, 19, 20, 22, 23, 24, 26)
  add('GET', '/crm/duplicates', async (c, s) => {
    const rows = (await c.query(
      `SELECT phone_normalized, COUNT(*)::int AS count, json_agg(json_build_object('id', id, 'name', name)) AS records
       FROM customers WHERE store_id=$1 AND status='active' AND phone_normalized IS NOT NULL AND phone_normalized<>''
       GROUP BY phone_normalized HAVING COUNT(*) > 1`,
      [s]
    )).rows;
    return { data: { duplicateGroups: rows } };
  });

  add('POST', '/crm/:customerId/consent', async (c, s, u, req) => {
    const cid = id(req.params.customerId), consent = Boolean(req.body?.marketingConsent);
    const q = await c.query(
      `UPDATE customers SET marketing_consent=$3, marketing_consent_updated_at=now(), version=version+1
       WHERE store_id=$1 AND id=$2 RETURNING id, marketing_consent, marketing_consent_updated_at`,
      [s, cid, consent]
    );
    if (!q.rowCount) fail(404, 'customer_not_found', 'Không tìm thấy khách hàng.');
    await audit(c, s, u, consent ? 'crm_consent_granted' : 'crm_consent_revoked', 'customer', cid);
    return { data: { customer: q.rows[0] } };
  });

  add('GET', '/crm/:customerId/export', async (c, s, u, req) => {
    const cid = id(req.params.customerId);
    const cust = await c.query('SELECT id, name, phone, email, note, status, marketing_consent, anonymized_at FROM customers WHERE store_id=$1 AND id=$2', [s, cid]);
    if (!cust.rowCount) fail(404, 'customer_not_found', 'Không tìm thấy khách hàng.');
    const orders = (await c.query('SELECT id, order_number, total_vnd::text, status, created_at FROM orders WHERE store_id=$1 AND customer_id=$2 ORDER BY created_at DESC', [s, cid])).rows;
    const interactions = (await c.query('SELECT id, kind, stage, subject, notes, created_at FROM crm_interactions WHERE store_id=$1 AND customer_id=$2 ORDER BY created_at DESC', [s, cid])).rows;
    return { data: { customer: cust.rows[0], orders, interactions } };
  });

  add('POST', '/crm/:customerId/anonymize', async (c, s, u, req, m) => {
    if (m.role !== 'owner') fail(403, 'forbidden', 'Chỉ chủ cửa hàng được ẩn danh hóa dữ liệu khách.');
    const cid = id(req.params.customerId), reason = txt(req.body?.reason, 2, 240, 'Lý do ẩn dữ liệu');
    const q = await c.query(
      `UPDATE customers SET name='Khách đã ẩn danh', phone=NULL, phone_normalized=NULL, email=NULL, note='', marketing_consent=false, status='archived', anonymized_at=now(), version=version+1
       WHERE store_id=$1 AND id=$2 RETURNING id, status, anonymized_at`,
      [s, cid]
    );
    if (!q.rowCount) fail(404, 'customer_not_found', 'Không tìm thấy khách hàng.');
    await audit(c, s, u, 'crm_anonymized', 'customer', cid, reason);
    return { data: { customer: q.rows[0] } };
  }, true);

  add('POST', '/crm/interactions', async (c, s, u, req) => {
    const b = req.body || {};
    const customerId = id(b.customerId);
    const kind = ['care', 'complaint', 'callback', 'b2b_lead'].includes(b.kind) ? b.kind : 'care';
    const stage = ['new', 'contacted', 'qualified', 'won', 'lost', 'resolved'].includes(b.stage) ? b.stage : 'new';
    const subject = txt(b.subject, 1, 120, 'Tiêu đề chăm sóc');
    const notes = txt(b.notes || '', 0, 300, 'Nội dung');
    const q = await c.query(
      `INSERT INTO crm_interactions(store_id, customer_id, kind, stage, subject, notes, due_at, assigned_to)
       VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$8) RETURNING id, customer_id, kind, stage, subject`,
      [s, customerId, kind, stage, subject, notes, b.dueAt || null, txt(b.assignedTo || '', 0, 80, 'Người phụ trách')]
    );
    await audit(c, s, u, 'crm_interaction_' + kind, 'crm_interaction', q.rows[0].id);
    return { code: 201, data: { interaction: q.rows[0] } };
  });

  add('GET', '/crm/metrics', async (c, s) => {
    const ltv = (await c.query(
      `SELECT c.id, c.name, COUNT(o.id)::int AS order_count, COALESCE(SUM(o.total_vnd), 0)::text AS lifetime_value_vnd
       FROM customers c LEFT JOIN orders o ON o.store_id=c.store_id AND o.customer_id=c.id AND o.status='completed'
       WHERE c.store_id=$1 AND c.status='active' GROUP BY c.id, c.name ORDER BY COALESCE(SUM(o.total_vnd), 0) DESC LIMIT 50`,
      [s]
    )).rows;
    const totalActive = ltv.length;
    const repeatCount = ltv.filter(x => x.order_count >= 2).length;
    const repeatRateBps = totalActive > 0 ? Math.round((repeatCount * 10000) / totalActive) : 0;
    return { data: { repeatRateBps, repeatCount, totalCustomers: totalActive, topCustomers: ltv } };
  });
}

module.exports = { registerOpsExtensionsRoutes };
