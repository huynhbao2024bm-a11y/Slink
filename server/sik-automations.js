'use strict';

const { randomUUID } = require('node:crypto');
const { ApiError } = require('./auth');
const { UUID_PATTERN, withStore } = require('./db');
const { allowedWarehouseIds } = require('./warehouse-access');
const { hasPermission } = require('./rbac');

const AUTOMATION_TRIGGERS = new Set(['manual', 'daily', 'weekly', 'low_stock']);
const AUTOMATION_STATUSES = new Set(['active', 'paused', 'archived']);
const READ_STEP_TYPES = new Set(['daily_summary_report', 'scan_low_stock', 'scan_overdue_debt']);
const WRITE_STEP_TYPES = new Set([
  'auto_rebalance_plan',
  'receive_stock',
  'record_expense',
  'update_price',
  'transfer_stock',
  'update_threshold',
  'update_category',
  'create_purchase_order',
]);
const ALL_STEP_TYPES = new Set([...READ_STEP_TYPES, ...WRITE_STEP_TYPES]);

const NAV_COMMANDS = [
  { keywords: ['tong quan', 'trang chu', 'dashboard'], route: 'dashboard', label: 'Tổng quan', roles: new Set(['owner', 'manager', 'accountant', 'cashier', 'stockkeeper']) },
  { keywords: ['ban hang', 'man hinh pos', 'mo pos', 'vao pos', 'quay thu ngan'], route: 'pos', label: 'Bán hàng (POS)', roles: new Set(['owner', 'manager', 'cashier']) },
  { keywords: ['san pham', 'hang hoa', 'danh muc hang'], route: 'products', label: 'Sản phẩm', roles: new Set(['owner', 'manager', 'stockkeeper', 'cashier']) },
  { keywords: ['don hang', 'lich su don', 'hoa don ban'], route: 'orders', label: 'Đơn hàng', roles: new Set(['owner', 'manager', 'cashier', 'accountant']) },
  { keywords: ['kho hang', 'ton kho', 'mo kho', 'nhap hang', 'kiem ke'], route: 'inventory', label: 'Kho hàng', roles: new Set(['owner', 'manager', 'stockkeeper', 'accountant']) },
  { keywords: ['khach hang', 'cong no khach'], route: 'customers', label: 'Khách hàng', roles: new Set(['owner', 'manager', 'cashier', 'accountant']) },
  { keywords: ['nha cung cap', 'ncc'], route: 'suppliers', label: 'Nhà cung cấp', roles: new Set(['owner', 'manager', 'stockkeeper', 'accountant']) },
  { keywords: ['so quy', 'thu chi', 'tien mat', 'tai chinh'], route: 'finance', label: 'Sổ quỹ', roles: new Set(['owner', 'manager', 'accountant', 'cashier', 'stockkeeper']) },
  { keywords: ['bao cao', 'lai lo', 'thong ke'], route: 'reports', label: 'Báo cáo', roles: new Set(['owner', 'manager', 'accountant']) },
  { keywords: ['nhan vien', 'nhan su', 'ca lam'], route: 'staff', label: 'Nhân viên', roles: new Set(['owner', 'manager']) },
  { keywords: ['khuyen mai', 'voucher'], route: 'promotions', label: 'Khuyến mãi', roles: new Set(['owner', 'manager', 'cashier']) },
  { keywords: ['kenh ban', 'san tmdt'], route: 'channels', label: 'Kênh bán', roles: new Set(['owner', 'manager']) },
  { keywords: ['nhat ky', 'audit'], route: 'audit', label: 'Nhật ký hệ thống', roles: new Set(['owner', 'manager']) },
  { keywords: ['cai dat', 'thiet lap'], route: 'settings', label: 'Cài đặt', roles: new Set(['owner', 'manager', 'accountant', 'cashier', 'stockkeeper']) },
];

function formatVnd(vnd) {
  return `${Number(vnd || 0).toLocaleString('vi-VN')} ₫`;
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[Đđ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function validateAutomationStep(rawStep, index) {
  if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
    throw new ApiError(400, 'validation_error', `Bước ${index + 1} của quy tắc không hợp lệ.`);
  }
  const type = String(rawStep.type || '').trim();
  if (!ALL_STEP_TYPES.has(type)) {
    throw new ApiError(400, 'validation_error', `Loại hành động "${type}" không được hỗ trợ.`);
  }
  const params = rawStep.params && typeof rawStep.params === 'object' && !Array.isArray(rawStep.params)
    ? rawStep.params
    : {};
  const label = typeof rawStep.label === 'string' ? rawStep.label.trim().slice(0, 120) : '';
  return { type, label, params };
}

function validateAutomationInput(raw, membership, { isPatch = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, 'validation_error', 'Dữ liệu quy tắc tự động không hợp lệ.');
  }
  const out = {};

  if (!isPatch || raw.name !== undefined) {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (name.length < 2 || name.length > 100) {
      throw new ApiError(400, 'validation_error', 'Tên quy tắc cần từ 2 đến 100 ký tự.');
    }
    out.name = name;
  }
  if (!isPatch || raw.description !== undefined) {
    out.description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 300) : '';
  }
  if (!isPatch || raw.triggerType !== undefined) {
    const triggerType = String(raw.triggerType || 'manual').trim();
    if (!AUTOMATION_TRIGGERS.has(triggerType)) {
      throw new ApiError(400, 'validation_error', 'Kiểu kích hoạt chỉ hỗ trợ: manual, daily, weekly, low_stock.');
    }
    out.triggerType = triggerType;
  }
  if (!isPatch || raw.scheduleTime !== undefined) {
    const time = raw.scheduleTime == null || raw.scheduleTime === '' ? null : String(raw.scheduleTime).trim();
    if (time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new ApiError(400, 'validation_error', 'Giờ chạy định kỳ phải đúng định dạng HH:MM (VD: 21:00).');
    }
    out.scheduleTime = time;
  }
  if (!isPatch || raw.scheduleDayOfWeek !== undefined) {
    if (raw.scheduleDayOfWeek == null || raw.scheduleDayOfWeek === '') {
      out.scheduleDayOfWeek = null;
    } else {
      const dow = Number(raw.scheduleDayOfWeek);
      if (!Number.isInteger(dow) || dow < 0 || dow > 6) {
        throw new ApiError(400, 'validation_error', 'Ngày trong tuần không hợp lệ (0–6).');
      }
      out.scheduleDayOfWeek = dow;
    }
  }
  if (!isPatch || raw.steps !== undefined) {
    if (!Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > 10) {
      throw new ApiError(400, 'validation_error', 'Mỗi quy tắc cần từ 1 đến 10 bước thực thi.');
    }
    out.steps = raw.steps.map(validateAutomationStep);
  }
  if (!isPatch || raw.autoExecute !== undefined) {
    const wantAuto = Boolean(raw.autoExecute);
    if (wantAuto && membership.role !== 'owner') {
      throw new ApiError(403, 'forbidden', 'Chỉ Chủ cửa hàng mới được bật chế độ tự thực thi giao dịch.');
    }
    out.autoExecute = wantAuto;
  }
  if (!isPatch || raw.maxAutoVnd !== undefined) {
    const val = raw.maxAutoVnd == null ? 0 : Number(raw.maxAutoVnd);
    if (!Number.isSafeInteger(val) || val < 0 || val > 50_000_000) {
      throw new ApiError(400, 'validation_error', 'Trần tự thực thi VND phải từ 0 đến 50.000.000 ₫.');
    }
    out.maxAutoVnd = val;
  }
  if (!isPatch || raw.maxAutoQty !== undefined) {
    const qty = raw.maxAutoQty == null ? 0 : Number(raw.maxAutoQty);
    if (!Number.isFinite(qty) || qty < 0 || qty > 1000) {
      throw new ApiError(400, 'validation_error', 'Trần tự thực thi số lượng phải từ 0 đến 1000.');
    }
    out.maxAutoQty = String(qty);
  }
  if (raw.status !== undefined) {
    const status = String(raw.status).trim();
    if (!AUTOMATION_STATUSES.has(status)) {
      throw new ApiError(400, 'validation_error', 'Trạng thái quy tắc không hợp lệ.');
    }
    out.status = status;
  }

  return out;
}

async function computeLowStockAndRebalance(client, storeId, membership, limit = 8) {
  const whIds = allowedWarehouseIds(membership);
  const res = await client.query(
    `SELECT p.id, p.sku, p.name, p.unit, p.cost_vnd::text AS cost_vnd,
            p.low_stock_threshold::text AS low_stock_threshold,
            w.id AS warehouse_id, w.name AS warehouse_name, w.is_default,
            COALESCE(b.on_hand, 0)::text AS on_hand,
            COALESCE(b.reserved, 0)::text AS reserved
     FROM products p
     CROSS JOIN warehouses w
     LEFT JOIN inventory_balances b ON b.store_id = p.store_id AND b.product_id = p.id AND b.warehouse_id = w.id
     WHERE p.store_id = $1 AND p.status = 'active' AND p.inventory_tracked = true AND p.serial_tracked = false
       AND w.store_id = $1 AND w.status = 'active'
       AND ($2::boolean = false OR w.id = ANY($3::uuid[]))
     ORDER BY p.name ASC, w.is_default DESC`,
    [storeId, whIds !== null, whIds || []]
  );

  const byProduct = new Map();
  for (const row of res.rows) {
    if (!byProduct.has(row.id)) byProduct.set(row.id, []);
    byProduct.get(row.id).push(row);
  }

  const items = [];
  for (const [, whRows] of byProduct.entries()) {
    const donors = whRows
      .map((r) => ({ ...r, avail: Math.max(0, Number(r.on_hand) - Number(r.reserved)), min: Number(r.low_stock_threshold) }))
      .filter((r) => r.avail - Math.max(r.min, 2) >= 2)
      .sort((a, b) => b.avail - a.avail);

    for (const r of whRows) {
      const onHand = Number(r.on_hand || 0);
      const min = Number(r.low_stock_threshold || 0);
      if (onHand > min) continue;
      const target = Math.max(min > 0 ? min * 2 : 5, 5);
      const needQty = Math.max(1, Math.ceil(target - onHand));
      const donor = donors.find((d) => d.warehouse_id !== r.warehouse_id && d.avail - Math.max(d.min, 1) >= 1);
      const suggestedAction = donor ? 'transfer_stock' : 'receive_stock';
      const transferQty = donor ? Math.max(1, Math.min(needQty, Math.floor(donor.avail - donor.min))) : 0;
      if (donor) donor.avail -= transferQty;
      items.push({
        productId: r.id,
        sku: r.sku,
        name: r.name,
        unit: r.unit,
        warehouseId: r.warehouse_id,
        warehouseName: r.warehouse_name,
        onHand: r.on_hand,
        lowStockThreshold: r.low_stock_threshold,
        suggestedAction,
        suggestedQty: donor ? transferQty : needQty,
        sourceWarehouseId: donor?.warehouse_id || null,
        sourceWarehouseName: donor?.warehouse_name || null,
        urgent: onHand <= 0,
      });
      if (items.length >= limit) return items;
    }
  }
  return items;
}

async function scanOverdueDebt(client, storeId, limit = 8) {
  const res = await client.query(
    `SELECT c.id, c.name, COALESCE(c.phone, '') AS phone,
            COALESCE(SUM(e.debit_vnd) - SUM(e.credit_vnd), 0)::bigint AS balance_vnd,
            MAX(e.occurred_at) AS last_activity_at
     FROM customers c
     JOIN customer_ledger_entries e ON e.store_id = c.store_id AND e.customer_id = c.id
     WHERE c.store_id = $1 AND c.status = 'active'
     GROUP BY c.id
     HAVING COALESCE(SUM(e.debit_vnd) - SUM(e.credit_vnd), 0) > 0
     ORDER BY balance_vnd DESC, c.name ASC
     LIMIT $2`,
    [storeId, limit]
  );
  return res.rows.map((r) => {
    const balance = String(r.balance_vnd);
    return {
      customerId: r.id,
      name: r.name,
      phone: r.phone,
      balanceVnd: balance,
      lastActivityAt: r.last_activity_at,
      reminderText: `Chào anh/chị ${r.name}, cửa hàng xin gửi thông tin đối chiếu công nợ hiện tại là ${formatVnd(balance)}. Mong anh/chị xác nhận và thanh toán giúp cửa hàng nhé.`,
    };
  });
}

async function readTodaySummaryData(client, storeId, timezone) {
  const res = await client.query(
    `WITH tz AS (
       SELECT ((now() AT TIME ZONE $2)::date::timestamp AT TIME ZONE $2) AS day_start
     )
     SELECT
       COALESCE((SELECT COUNT(*)::int FROM orders o, tz WHERE o.store_id = $1 AND o.status = 'completed' AND o.occurred_at >= tz.day_start), 0) AS orders_count,
       COALESCE((SELECT SUM(o.total_vnd) FROM orders o, tz WHERE o.store_id = $1 AND o.status = 'completed' AND o.occurred_at >= tz.day_start), 0)::text AS revenue_vnd,
       COALESCE((SELECT SUM(c.amount_vnd) FROM cash_movements c, tz WHERE c.store_id = $1 AND c.direction = 'in' AND c.occurred_at >= tz.day_start), 0)::text AS cash_in_vnd,
       COALESCE((SELECT SUM(c.amount_vnd) FROM cash_movements c, tz WHERE c.store_id = $1 AND c.direction = 'out' AND c.occurred_at >= tz.day_start), 0)::text AS cash_out_vnd`,
    [storeId, timezone || 'Asia/Ho_Chi_Minh']
  );
  return res.rows[0];
}

/**
 * 0-cost SQL store operational briefing: runs completely without calling any LLM.
 */
async function scanStoreBriefing(client, storeId, membership) {
  const lowStock = await computeLowStockAndRebalance(client, storeId, membership, 8);
  const canViewDebt = hasPermission(membership, 'view_reports') || hasPermission(membership, 'record_cashbook') || ['owner', 'manager', 'cashier'].includes(membership.role);
  const overdueDebt = canViewDebt ? await scanOverdueDebt(client, storeId, 8) : [];

  const shiftRes = await client.query(
    `SELECT id, opened_at, opening_float_vnd::text AS opening_float_vnd
     FROM cash_register_sessions
     WHERE store_id = $1 AND status = 'open'
     ORDER BY opened_at DESC LIMIT 1`,
    [storeId]
  );
  let shiftNotice = { status: 'none_open', message: 'Chưa mở ca két tiền mặt.' };
  if (shiftRes.rowCount) {
    const openedMs = new Date(shiftRes.rows[0].opened_at).getTime();
    const hours = Math.round((Date.now() - openedMs) / 3600000);
    shiftNotice = hours >= 12
      ? { status: 'open_long', hoursOpen: hours, message: `Ca két hiện tại đã mở ${hours} giờ — nên kiểm đếm và chốt ca.` }
      : { status: 'open_ok', hoursOpen: hours, message: `Ca két đang mở (${hours} giờ).` };
  }

  const pendRes = await client.query(
    `SELECT COUNT(*)::int AS count FROM sik_pending_actions
     WHERE store_id = $1 AND status = 'pending' AND expires_at > now()`,
    [storeId]
  );
  const autoRes = await client.query(
    `SELECT id, name, trigger_type, schedule_time, last_run_at
     FROM sik_automations
     WHERE store_id = $1 AND status = 'active' AND trigger_type IN ('daily', 'weekly', 'low_stock')
     ORDER BY updated_at DESC LIMIT 10`,
    [storeId]
  );
  const nowDayStart = Date.now() - 20 * 3600 * 1000;
  const dueAutomations = autoRes.rows.filter((a) => !a.last_run_at || new Date(a.last_run_at).getTime() < nowDayStart);

  return {
    generatedAt: new Date().toISOString(),
    lowStock,
    overdueDebt,
    shiftNotice,
    pendingCount: pendRes.rows[0]?.count || 0,
    dueAutomations,
  };
}

function stepWithinSafetyCeiling(stepType, payload, automation, membership) {
  if (!automation?.auto_execute || membership?.role !== 'owner') return false;
  const maxVnd = BigInt(automation.max_auto_vnd || 0);
  const maxQty = Number(automation.max_auto_qty || 0);
  if (['receive_stock', 'transfer_stock'].includes(stepType)) {
    const q = Number(payload.quantity || 0);
    return maxQty > 0 && q > 0 && q <= maxQty;
  }
  if (stepType === 'record_expense') {
    const amt = BigInt(payload.amountVnd || 0);
    return maxVnd > 0n && amt > 0n && amt <= maxVnd;
  }
  if (stepType === 'update_threshold' || stepType === 'update_category') {
    return true;
  }
  return false;
}

async function resolveActionPayloadFromStep(client, storeId, membership, step, handlers) {
  const params = step.params || {};
  if (step.type === 'receive_stock') {
    const resolved = await handlers.resolveSingleProduct(client, storeId, membership, params);
    if (!resolved.product) throw new ApiError(404, 'product_not_found', `Không tìm thấy sản phẩm cho bước "${step.label || step.type}".`);
    const wh = await handlers.resolveWarehouseByHint(client, storeId, membership, params.warehouseId, params.warehouseName);
    if (!wh) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho hợp lệ.');
    const qtyMilli = handlers.parseQuantityMilli(params.quantity, 'Số lượng nhập');
    const qtyText = handlers.formatQty(qtyMilli);
    return {
      actionType: 'receive_stock',
      summaryText: `Nhập thêm ${qtyText} ${resolved.product.unit} "${resolved.product.name}" vào ${wh.name}`,
      payload: {
        productId: resolved.product.id,
        productName: resolved.product.name,
        unit: resolved.product.unit,
        warehouseId: wh.id,
        warehouseName: wh.name,
        quantity: qtyText,
        note: String(params.note || `Tự động 0đ: ${step.label || 'Nhập kho'}`).slice(0, 240),
      },
    };
  }
  if (step.type === 'record_expense') {
    const amountVnd = handlers.parsePositiveIntVnd(params.amountVnd, 'Số tiền chi');
    const method = params.method || 'cash';
    const category = String(params.category || 'Chi phí vận hành khác').slice(0, 80);
    const note = String(params.note || `Tự động 0đ: ${step.label || 'Phiếu chi'}`).slice(0, 240);
    return {
      actionType: 'record_expense',
      summaryText: `Ghi phiếu chi ${formatVnd(amountVnd)} (${category}) — ${note}`,
      payload: { amountVnd: amountVnd.toString(), category, method, note },
    };
  }
  if (step.type === 'transfer_stock') {
    const resolved = await handlers.resolveSingleProduct(client, storeId, membership, params);
    if (!resolved.product) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm để chuyển kho.');
    const src = await handlers.resolveWarehouseByHint(client, storeId, membership, params.sourceWarehouseId, params.sourceWarehouseName);
    const dst = await handlers.resolveWarehouseByHint(client, storeId, membership, params.destinationWarehouseId, params.destinationWarehouseName);
    if (!src || !dst || src.id === dst.id) throw new ApiError(409, 'warehouse_conflict', 'Kho xuất và kho nhận không hợp lệ.');
    const qtyMilli = handlers.parseQuantityMilli(params.quantity, 'Số lượng chuyển');
    const qtyText = handlers.formatQty(qtyMilli);
    return {
      actionType: 'transfer_stock',
      summaryText: `Chuyển ${qtyText} ${resolved.product.unit} "${resolved.product.name}" từ ${src.name} sang ${dst.name}`,
      payload: {
        productId: resolved.product.id,
        productName: resolved.product.name,
        unit: resolved.product.unit,
        sourceWarehouseId: src.id,
        sourceWarehouseName: src.name,
        destinationWarehouseId: dst.id,
        destinationWarehouseName: dst.name,
        quantity: qtyText,
        note: String(params.note || 'Chuyển kho tự động 0đ').slice(0, 240),
      },
    };
  }
  if (step.type === 'update_threshold') {
    const resolved = await handlers.resolveSingleProduct(client, storeId, membership, params);
    if (!resolved.product) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
    const nextMilli = handlers.parseNonNegativeQuantityMilli(params.newThreshold ?? params.threshold, 'Ngưỡng cảnh báo');
    const nextText = handlers.formatQty(nextMilli);
    return {
      actionType: 'update_threshold',
      summaryText: `Đặt ngưỡng cảnh báo sắp hết của "${resolved.product.name}" thành ${nextText} ${resolved.product.unit}`,
      payload: {
        productId: resolved.product.id,
        productName: resolved.product.name,
        unit: resolved.product.unit,
        newThreshold: nextText,
      },
    };
  }
  if (step.type === 'update_category') {
    const resolved = await handlers.resolveSingleProduct(client, storeId, membership, params);
    if (!resolved.product) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
    const newCategory = String(params.newCategory || params.category || '').trim().slice(0, 60);
    if (!newCategory) throw new ApiError(400, 'validation_error', 'Thiếu tên nhóm hàng mới.');
    return {
      actionType: 'update_category',
      summaryText: `Đổi nhóm hàng "${resolved.product.name}" sang "${newCategory}"`,
      payload: {
        productId: resolved.product.id,
        productName: resolved.product.name,
        newCategory,
      },
    };
  }
  if (step.type === 'update_price') {
    const resolved = await handlers.resolveSingleProduct(client, storeId, membership, params);
    if (!resolved.product) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
    const newPrice = handlers.parseNonNegativeIntVnd(params.newSalePriceVnd, 'Giá bán mới');
    return {
      actionType: 'update_price',
      summaryText: `Đổi giá "${resolved.product.name}" thành ${formatVnd(newPrice)}`,
      payload: {
        productId: resolved.product.id,
        productName: resolved.product.name,
        productVersion: resolved.product.version,
        oldSalePriceVnd: String(resolved.product.sale_price_vnd),
        newSalePriceVnd: newPrice.toString(),
        note: String(params.note || 'Đổi giá qua quy tắc SIK').slice(0, 240),
      },
    };
  }
  if (step.type === 'create_purchase_order') {
    const resolved = await handlers.resolveSingleProduct(client, storeId, membership, params);
    if (!resolved.product) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm để đặt hàng NCC.');
    const wh = await handlers.resolveWarehouseByHint(client, storeId, membership, params.warehouseId, params.warehouseName);
    if (!wh) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho nhận.');
    const supplier = await handlers.resolveSupplierByHint(client, storeId, params.supplierId, params.supplierName);
    if (!supplier) throw new ApiError(404, 'supplier_not_found', 'Cửa hàng chưa có nhà cung cấp phù hợp.');
    const qtyMilli = handlers.parseQuantityMilli(params.quantity, 'Số lượng đặt');
    const qtyText = handlers.formatQty(qtyMilli);
    return {
      actionType: 'create_purchase_order',
      summaryText: `Lập đơn đặt hàng NCC "${supplier.name}" cho ${qtyText} ${resolved.product.unit} "${resolved.product.name}"`,
      payload: {
        productId: resolved.product.id,
        productName: resolved.product.name,
        unit: resolved.product.unit,
        warehouseId: wh.id,
        warehouseName: wh.name,
        supplierId: supplier.id,
        supplierName: supplier.name,
        quantity: qtyText,
        note: String(params.note || 'Đặt hàng NCC qua quy tắc SIK').slice(0, 240),
      },
    };
  }
  throw new ApiError(400, 'invalid_action', 'Loại bước không hợp lệ.');
}

async function runWriteProposalWithAutoPolicy(client, { storeId, userId, membership, automation, batchGroupId, actionSpec, handlers, createdActions, summaryLines }) {
  const canAuto = stepWithinSafetyCeiling(actionSpec.actionType, actionSpec.payload, automation, membership);
  if (canAuto) {
    const savepoint = `sik_auto_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      const pending = await handlers.insertPendingAction(client, {
        storeId,
        userId,
        actionType: actionSpec.actionType,
        summaryText: actionSpec.summaryText,
        payload: actionSpec.payload,
        batchGroupId,
      });
      const applied = await handlers.applyConfirmedAction(client, { storeId, userId, membership, row: pending });
      const upd = await client.query(
        `UPDATE sik_pending_actions
         SET status = 'confirmed', before_snapshot = $3::jsonb, after_snapshot = $4::jsonb,
             entity_type = $5, entity_id = $6, result_summary = $7,
             confirmed_by = $8, confirmed_at = now(), undo_deadline_at = now() + interval '10 minutes', updated_at = now()
         WHERE store_id = $1 AND id = $2
         RETURNING id, action_type, status, summary_text, result_summary, confirmed_at, undo_deadline_at, batch_group_id`,
        [
          storeId, pending.id, JSON.stringify(applied.beforeSnapshot), JSON.stringify(applied.afterSnapshot),
          applied.entityType, applied.entityId, applied.resultSummary.slice(0, 500), userId,
        ]
      );
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
         VALUES ($1, $2, 'sik_automation.auto_executed', $3, $4, $5, $6::jsonb)`,
        [
          storeId, userId, applied.entityType || 'sik_pending_action', applied.entityId || pending.id,
          applied.resultSummary, JSON.stringify({ automationId: automation.id, pendingActionId: pending.id }),
        ]
      );
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
      createdActions.push(upd.rows[0]);
      summaryLines.push(`[Tự thực thi] ${applied.resultSummary}`);
      return 'auto';
    } catch {
      await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    }
  }

  const queued = await handlers.insertPendingAction(client, {
    storeId,
    userId,
    actionType: actionSpec.actionType,
    summaryText: actionSpec.summaryText,
    payload: actionSpec.payload,
    batchGroupId,
  });
  createdActions.push(queued);
  summaryLines.push(`[Chờ duyệt] ${queued.summary_text}`);
  return 'queued';
}

async function executeAutomationInTx(client, { storeId, userId, membership, automation, triggeredBy, handlers }) {
  const steps = Array.isArray(automation.steps) ? automation.steps : [];
  const batchGroupId = randomUUID();
  const createdActions = [];
  const summaryLines = [];
  let autoCount = 0;
  let queuedCount = 0;
  let errorCount = 0;

  for (const step of steps) {
    if (step.type === 'daily_summary_report') {
      if (!hasPermission(membership, 'view_reports') && !['owner', 'manager', 'cashier', 'accountant'].includes(membership.role)) {
        errorCount += 1;
        summaryLines.push('[Bỏ qua] Không có quyền xem tổng kết doanh thu.');
        continue;
      }
      const s = await readTodaySummaryData(client, storeId, membership.timezone);
      summaryLines.push(`Hôm nay: ${s.orders_count} đơn, doanh thu ${formatVnd(s.revenue_vnd)}, thu ${formatVnd(s.cash_in_vnd)}, chi ${formatVnd(s.cash_out_vnd)}.`);
    } else if (step.type === 'scan_low_stock') {
      const low = await computeLowStockAndRebalance(client, storeId, membership, 5);
      summaryLines.push(low.length
        ? `Phát hiện ${low.length} mặt hàng sắp hết (${low.map((x) => `${x.name}: còn ${x.onHand}`).slice(0, 3).join(', ')}).`
        : 'Tồn kho ổn định, chưa có mặt hàng dưới ngưỡng.');
    } else if (step.type === 'scan_overdue_debt') {
      if (!hasPermission(membership, 'view_reports') && !hasPermission(membership, 'record_cashbook') && !['owner', 'manager', 'cashier'].includes(membership.role)) {
        errorCount += 1;
        summaryLines.push('[Bỏ qua] Không có quyền xem công nợ khách hàng.');
        continue;
      }
      const debt = await scanOverdueDebt(client, storeId, 5);
      summaryLines.push(debt.length
        ? `Có ${debt.length} khách đang dư nợ (cao nhất: ${debt[0].name} ${formatVnd(debt[0].balanceVnd)}).`
        : 'Không có công nợ khách hàng cần nhắc.');
    } else if (step.type === 'auto_rebalance_plan') {
      if (!hasPermission(membership, 'edit_products')) {
        errorCount += 1;
        summaryLines.push('[Bỏ qua] Không có quyền đề xuất cân bằng / nhập kho.');
        continue;
      }
      const plan = await computeLowStockAndRebalance(client, storeId, membership, 6);
      if (!plan.length) {
        summaryLines.push('Kho đã cân bằng, không cần điều chuyển/nhập thêm.');
      }
      for (const item of plan) {
        const spec = item.suggestedAction === 'transfer_stock' && item.sourceWarehouseId
          ? {
            actionType: 'transfer_stock',
            summaryText: `Chuyển ${item.suggestedQty} ${item.unit} "${item.name}" từ ${item.sourceWarehouseName} sang ${item.warehouseName}`,
            payload: {
              productId: item.productId, productName: item.name, unit: item.unit,
              sourceWarehouseId: item.sourceWarehouseId, sourceWarehouseName: item.sourceWarehouseName,
              destinationWarehouseId: item.warehouseId, destinationWarehouseName: item.warehouseName,
              quantity: String(item.suggestedQty), note: `Cân bằng kho tự động 0đ`,
            },
          }
          : {
            actionType: 'receive_stock',
            summaryText: `Nhập bù ${item.suggestedQty} ${item.unit} "${item.name}" vào ${item.warehouseName}`,
            payload: {
              productId: item.productId, productName: item.name, unit: item.unit,
              warehouseId: item.warehouseId, warehouseName: item.warehouseName,
              quantity: String(item.suggestedQty), note: `Bổ sung hàng sắp hết 0đ`,
            },
          };
        const mode = await runWriteProposalWithAutoPolicy(client, {
          storeId, userId, membership, automation, batchGroupId, actionSpec: spec, handlers, createdActions, summaryLines,
        });
        if (mode === 'auto') autoCount += 1; else queuedCount += 1;
      }
    } else if (WRITE_STEP_TYPES.has(step.type)) {
      try {
        const spec = await resolveActionPayloadFromStep(client, storeId, membership, step, handlers);
        handlers.assertActionPermission?.(membership, spec.actionType);
        const mode = await runWriteProposalWithAutoPolicy(client, {
          storeId, userId, membership, automation, batchGroupId, actionSpec: spec, handlers, createdActions, summaryLines,
        });
        if (mode === 'auto') autoCount += 1; else queuedCount += 1;
      } catch (err) {
        errorCount += 1;
        summaryLines.push(`[Bỏ qua] ${step.label || step.type}: ${err.message}`);
      }
    }
  }

  const outcome = errorCount > 0 && (autoCount + queuedCount === 0)
    ? 'error'
    : errorCount > 0
      ? 'partial'
      : queuedCount > 0
        ? 'queued_approval'
        : 'ok';
  const summary = (summaryLines.join(' ') || 'Đã hoàn tất quy tắc 0đ.').slice(0, 500);

  await client.query(
    `UPDATE sik_automations
     SET run_count = run_count + 1, last_run_at = now(), last_run_summary = $3, updated_at = now()
     WHERE store_id = $1 AND id = $2`,
    [storeId, automation.id, summary]
  );

  const runRes = await client.query(
    `INSERT INTO sik_automation_runs (store_id, automation_id, triggered_by, actor_user_id, outcome, summary, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     RETURNING id, outcome, summary, executed_at`,
    [
      storeId, automation.id, triggeredBy, userId, outcome, summary,
      JSON.stringify({ batchGroupId, autoCount, queuedCount, errorCount, actionIds: createdActions.map((a) => a.id) }),
    ]
  );

  return {
    run: runRes.rows[0],
    batchGroupId,
    actions: createdActions,
    summaryLines,
    autoCount,
    queuedCount,
  };
}

/**
 * 0-cost deterministic intent router handling ~70-80% common queries, navigation,
 * proactive warehouse rebalancing, and saved automation macros without calling LLM.
 */
async function tryZeroCostLocalIntent(rawText, { pool, userId, storeId, handlers }) {
  let norm = normalizeText(rawText);
  if (!norm) return null;

  // 0. Leading `/` slash commands (0 LLM calls)
  if (norm.startsWith('/')) {
    const spaceIdx = norm.indexOf(' ');
    const cmd = (spaceIdx === -1 ? norm : norm.slice(0, spaceIdx)).trim();
    const arg = (spaceIdx === -1 ? '' : norm.slice(spaceIdx + 1)).trim();
    if (cmd === '/doanhthu') norm = 'doanh thu hom nay';
    else if (cmd === '/tonkho') norm = 'hang sap het';
    else if (cmd === '/canbang') norm = 'can bang kho';
    else if (cmd === '/congno') norm = 'cong no khach';
    else if (cmd === '/mo') {
      if (!arg) {
        return {
          handled: true,
          reply: 'Gõ `/mo <tên mục>`, ví dụ: `/mo kho`, `/mo don hang`, `/mo so quy`, `/mo bao cao`, `/mo san pham`.',
          pendingActions: [],
          uiActions: [],
        };
      }
      norm = `mo ${arg}`;
    } else if (cmd === '/tim') {
      if (arg.length < 2) {
        return {
          handled: true,
          reply: 'Gõ `/tim <tên hoặc mã SKU>` để tìm sản phẩm.',
          pendingActions: [],
          uiActions: [],
        };
      }
      norm = `tim ${arg}`;
    } else if (cmd === '/tudong') {
      if (!arg) {
        return withStore(pool, userId, storeId, async (client) => {
          const autoList = await client.query(
            `SELECT name, trigger_type, schedule_time, status FROM sik_automations WHERE store_id = $1 AND status <> 'archived' ORDER BY updated_at DESC LIMIT 20`,
            [storeId]
          );
          if (!autoList.rowCount) {
            return {
              handled: true,
              reply: 'Chưa có quy tắc tự động nào. Bạn có thể nhắn để tạo quy tắc mới.',
              pendingActions: [],
              uiActions: [],
            };
          }
          const lines = autoList.rows.map((a, idx) => {
            const sched = a.trigger_type === 'manual' ? 'thủ công' : `${a.trigger_type}${a.schedule_time ? ` ${a.schedule_time}` : ''}`;
            const stateTag = a.status === 'paused' ? ' [Tạm dừng]' : '';
            return `${idx + 1}. ${a.name} (${sched})${stateTag}`;
          });
          return {
            handled: true,
            reply: `Quy tắc tự động:\n${lines.join('\n')}\nGõ \`/tudong <tên>\` để chạy.`,
            pendingActions: [],
            uiActions: [],
          };
        });
      }
      norm = `chay ${arg}`;
    } else if (cmd === '/help' || cmd === '/lenh') {
      return {
        handled: true,
        reply: [
          'Lệnh nhanh SIK:',
          '• `/doanhthu` — Doanh thu hôm nay',
          '• `/tonkho` — Hàng sắp hết',
          '• `/canbang` — Đề xuất cân bằng kho',
          '• `/congno` — Công nợ khách',
          '• `/tim <từ khóa>` — Tìm sản phẩm',
          '• `/mo <màn hình>` — Chuyển màn hình',
          '• `/tudong` — Xem hoặc chạy quy tắc tự động',
        ].join('\n'),
        pendingActions: [],
        uiActions: [],
      };
    }
  }

  // 1. Direct screen navigation ("mở kho", "vào sổ quỹ", "xem báo cáo", ...)
  if (/^(?:mo|vao|xem|chuyen sang|toi)\s+/.test(norm)) {
    for (const nav of NAV_COMMANDS) {
      if (nav.keywords.some((kw) => norm.includes(kw))) {
        return withStore(pool, userId, storeId, async (_client, membership) => {
          if (!nav.roles.has(membership.role)) {
            return {
              handled: true,
              reply: `Tài khoản của bạn không có quyền mở mục ${nav.label}.`,
              pendingActions: [],
              uiActions: [],
            };
          }
          return {
            handled: true,
            reply: `Đang chuyển sang màn hình **${nav.label}** cho bạn.`,
            pendingActions: [],
            uiActions: [{ type: 'navigate', route: nav.route }],
          };
        });
      }
    }
  }

  // 2. Run a matching saved automation macro ("chạy <tên>" or exact match)
  const runMatch = /^chay\s+(.+)$/.exec(norm);
  const macroCandidate = await withStore(pool, userId, storeId, async (client, membership) => {
    const res = await client.query(
      `SELECT * FROM sik_automations WHERE store_id = $1 AND status = 'active' ORDER BY updated_at DESC LIMIT 30`,
      [storeId]
    );
    const target = runMatch ? runMatch[1].trim() : norm;
    const found = res.rows.find((a) => normalizeText(a.name) === target || (runMatch && normalizeText(a.name).includes(target)));
    if (!found) return null;
    const exec = await executeAutomationInTx(client, {
      storeId, userId, membership, automation: found, triggeredBy: 'chat', handlers,
    });
    return { automation: found, exec };
  });
  if (macroCandidate) {
    return {
      handled: true,
      reply: `Đã chạy quy tắc "${macroCandidate.automation.name}": ${macroCandidate.exec.run.summary}`,
      pendingActions: macroCandidate.exec.actions,
      uiActions: [],
    };
  }

  // 3. Today revenue / summary
  if (/^(?:doanh thu|tong ket|bao cao|tinh hinh)(?:\s+hom nay|\s+ngay)?$/.test(norm) || norm === 'hom nay ban duoc gi') {
    return withStore(pool, userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'view_reports') && !['owner', 'manager', 'cashier', 'accountant'].includes(membership.role)) {
        return { handled: true, reply: 'Tài khoản này chưa được cấp quyền xem tổng kết doanh thu.', pendingActions: [], uiActions: [] };
      }
      const s = await readTodaySummaryData(client, storeId, membership.timezone);
      return {
        handled: true,
        reply: [
          `Tổng kết hôm nay:`,
          `• Đơn hoàn tất: ${s.orders_count} đơn`,
          `• Doanh thu: ${formatVnd(s.revenue_vnd)}`,
          `• Thu vào: ${formatVnd(s.cash_in_vnd)} | Chi ra: ${formatVnd(s.cash_out_vnd)}`,
        ].join('\n'),
        pendingActions: [],
        uiActions: [],
      };
    });
  }

  // 4. Low stock check
  if (/^(?:hang sap het|kiem tra ton|ton kho thap|hang can nhap)$/.test(norm)) {
    return withStore(pool, userId, storeId, async (client, membership) => {
      const items = await computeLowStockAndRebalance(client, storeId, membership, 5);
      if (!items.length) {
        return { handled: true, reply: 'Hiện tại các mặt hàng đều còn đủ tồn kho trên ngưỡng cảnh báo.', pendingActions: [], uiActions: [] };
      }
      const lines = items.map((i) => `• ${i.name} (${i.warehouseName}): còn ${i.onHand}/${i.lowStockThreshold} ${i.unit} — gợi ý ${i.suggestedAction === 'transfer_stock' ? `chuyển ${i.suggestedQty} từ ${i.sourceWarehouseName}` : `nhập ${i.suggestedQty}`}`);
      return {
        handled: true,
        reply: `Có ${items.length} mặt hàng dưới ngưỡng:\n${lines.join('\n')}`,
        pendingActions: [],
        uiActions: [],
      };
    });
  }

  // 5. Overdue customer debt check
  if (/^(?:cong no khach|khach no|ai dang no|nhac no)$/.test(norm)) {
    return withStore(pool, userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'view_reports') && !hasPermission(membership, 'record_cashbook') && !['owner', 'manager', 'cashier'].includes(membership.role)) {
        return { handled: true, reply: 'Bạn không có quyền xem công nợ khách hàng.', pendingActions: [], uiActions: [] };
      }
      const debt = await scanOverdueDebt(client, storeId, 5);
      if (!debt.length) {
        return { handled: true, reply: 'Hiện không có khách hàng nào còn dư nợ.', pendingActions: [], uiActions: [] };
      }
      return {
        handled: true,
        reply: `Top khách còn dư nợ:\n${debt.map((d) => `• ${d.name}${d.phone ? ` (${d.phone})` : ''}: ${formatVnd(d.balanceVnd)}`).join('\n')}`,
        pendingActions: [],
        uiActions: [],
      };
    });
  }

  // 6. Store briefing / pending tasks ("việc cần làm", "đề xuất hôm nay")
  if (/^(?:viec can lam|de xuat hom nay|kiem tra cua hang)$/.test(norm)) {
    return withStore(pool, userId, storeId, async (client, membership) => {
      const b = await scanStoreBriefing(client, storeId, membership);
      return {
        handled: true,
        reply: [
          'Tổng quan đầu việc hôm nay (0đ):',
          `• Hàng sắp hết: ${b.lowStock.length} mặt hàng`,
          `• Khách dư nợ: ${b.overdueDebt.length} khách`,
          `• Ca két: ${b.shiftNotice.message}`,
          `• Phiếu chờ duyệt: ${b.pendingCount} phiếu`,
        ].join('\n'),
        pendingActions: [],
        uiActions: [],
      };
    });
  }

  // 7. Direct product keyword search ("tìm <từ khóa>")
  const findMatch = /^tim(?:\s+san\s+pham|\s+hang)?\s+(.{2,60})$/.exec(norm);
  if (findMatch && handlers.findMatchingProducts) {
    return withStore(pool, userId, storeId, async (client, membership) => {
      const items = await handlers.findMatchingProducts(client, storeId, membership, findMatch[1]);
      if (!items.length) {
        return { handled: true, reply: `Không tìm thấy sản phẩm khớp "${findMatch[1]}".`, pendingActions: [], uiActions: [] };
      }
      return {
        handled: true,
        reply: `Tìm thấy ${items.length} sản phẩm:\n${items.map((p) => `• ${p.name} (${p.sku}): ${formatVnd(p.sale_price_vnd)} · tồn ${Number(p.on_hand || 0)} ${p.unit}`).join('\n')}`,
        pendingActions: [],
        uiActions: [],
      };
    });
  }

  // 8. 0-cost warehouse rebalance proposal ("cân bằng kho" / "sắp xếp kho")
  if (/^(?:can bang kho|sap xep kho|de xuat nhap bu)$/.test(norm)) {
    return withStore(pool, userId, storeId, async (client, membership) => {
      if (!hasPermission(membership, 'edit_products')) {
        return { handled: true, reply: 'Bạn không có quyền đề xuất điều chuyển hoặc nhập kho.', pendingActions: [], uiActions: [] };
      }
      const plan = await computeLowStockAndRebalance(client, storeId, membership, 5);
      if (!plan.length) {
        return { handled: true, reply: 'Kho hàng hiện đang cân đối, chưa có mặt hàng cần điều chuyển hay nhập bù.', pendingActions: [], uiActions: [] };
      }
      const batchGroupId = randomUUID();
      const created = [];
      for (const item of plan) {
        const spec = item.suggestedAction === 'transfer_stock' && item.sourceWarehouseId
          ? {
            actionType: 'transfer_stock',
            summaryText: `Chuyển ${item.suggestedQty} ${item.unit} "${item.name}" từ ${item.sourceWarehouseName} sang ${item.warehouseName}`,
            payload: {
              productId: item.productId, productName: item.name, unit: item.unit,
              sourceWarehouseId: item.sourceWarehouseId, sourceWarehouseName: item.sourceWarehouseName,
              destinationWarehouseId: item.warehouseId, destinationWarehouseName: item.warehouseName,
              quantity: String(item.suggestedQty), note: 'Cân bằng kho tự động 0đ',
            },
          }
          : {
            actionType: 'receive_stock',
            summaryText: `Nhập bù ${item.suggestedQty} ${item.unit} "${item.name}" vào ${item.warehouseName}`,
            payload: {
              productId: item.productId, productName: item.name, unit: item.unit,
              warehouseId: item.warehouseId, warehouseName: item.warehouseName,
              quantity: String(item.suggestedQty), note: 'Nhập bù hàng sắp hết 0đ',
            },
          };
        created.push(await handlers.insertPendingAction(client, {
          storeId, userId, actionType: spec.actionType, summaryText: spec.summaryText, payload: spec.payload, batchGroupId,
        }));
      }
      return {
        handled: true,
        reply: `Đã lập ${created.length} đề xuất cân bằng kho. Bấm "Duyệt tất cả" bên dưới để áp dụng.`,
        pendingActions: created,
        uiActions: [],
      };
    });
  }

  return null;
}

module.exports = {
  ALL_STEP_TYPES,
  AUTOMATION_TRIGGERS,
  computeLowStockAndRebalance,
  executeAutomationInTx,
  scanOverdueDebt,
  scanStoreBriefing,
  tryZeroCostLocalIntent,
  validateAutomationInput,
};
