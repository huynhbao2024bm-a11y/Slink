'use strict';

const { randomUUID } = require('node:crypto');
const { ApiError, authenticate, requireCsrf } = require('./auth');
const { UUID_PATTERN, withStore, withUser } = require('./db');
const { findAccessibleWarehouse, allowedWarehouseIds } = require('./warehouse-access');
const { hasPermission, requirePermission } = require('./rbac');
const { insertCashMovement } = require('./cashbook-ledger');
const { normalizeViText } = require('./ai-assistant');
const { clearPublicConfigCache } = require('./platform-config');
const { sendSecurityAlert } = require('./security-alerts');
const { createAiCircuitBreaker, invokeSikModelTurn, resolveSikConfig } = require('./ai-adapter');

const MAX_TOOL_ROUNDS = 3;
const MAX_SEARCH_RESULTS = 5;
const ALLOWED_METHODS = new Set(['cash', 'bank_transfer', 'bank_qr', 'card', 'other']);
const GREETING_RE = /^(?:(?:xin\s*chao|chao|hello|hi|alo)(?:\s+(?:sik|em|ban|shop)(?:\s*oi)?)?|sik(?:\s*oi)?|giup(?:\s*toi)?|help|ban\s*lam\s*duoc\s*gi|huong\s*dan)[!?.~\s]*$/i;

function parsePositiveIntVnd(value, label) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return BigInt(value);
  if (typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value.trim())) return BigInt(value.trim());
  throw new ApiError(400, 'validation_error', `${label} phải là số nguyên VND dương.`);
}

function parseNonNegativeIntVnd(value, label) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^(0|[1-9]\d{0,14})$/.test(value.trim())) return BigInt(value.trim());
  throw new ApiError(400, 'validation_error', `${label} phải là số nguyên VND không âm.`);
}

function parseQuantityMilli(value, label) {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : String(value ?? '').trim();
  const match = /^(0|[1-9]\d{0,8})(?:\.(\d{1,3}))?$/.exec(raw);
  if (!match) throw new ApiError(400, 'validation_error', `${label} không hợp lệ.`);
  const milli = BigInt(match[1]) * 1000n + BigInt((match[2] || '').padEnd(3, '0'));
  if (milli <= 0n) throw new ApiError(400, 'validation_error', `${label} phải lớn hơn 0.`);
  return milli;
}

function formatQty(milli) {
  const whole = milli / 1000n;
  const frac = milli % 1000n;
  return frac ? `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}` : String(whole);
}

function formatVndText(vnd) {
  return `${Number(vnd).toLocaleString('vi-VN')} ₫`;
}

/**
 * 0-cost pre-filter executed before any AI API call.
 */
function runZeroCostPreFilter(message, membership) {
  if (!membership || membership.role === 'affiliate') {
    throw new ApiError(403, 'forbidden', 'Tài khoản cộng tác viên không sử dụng trợ lý vận hành cửa hàng.');
  }
  const text = typeof message === 'string' ? message.trim() : '';
  if (text.length < 2 || text.length > 600) {
    return {
      handled: true,
      reply: 'Bạn hãy nhập yêu cầu ngắn gọn (2–600 ký tự), ví dụ: "tìm sữa ông thọ" hoặc "nhập 5 thùng sữa ông thọ".',
      reason: 'invalid_length',
    };
  }
  if (/(.)\1{9,}/.test(text) || !/[a-zA-Z0-9À-ỹ]/.test(text)) {
    return {
      handled: true,
      reply: 'Mình chưa hiểu nội dung vừa rồi. Bạn thử nhắn cụ thể tên hàng hoặc việc cần làm nhé.',
      reason: 'noise_filter',
    };
  }
  const normalized = normalizeViText(text);
  if (GREETING_RE.test(normalized)) {
    return {
      handled: true,
      reply: [
        'Chào bạn, mình là trợ lý SIK. Bạn có thể hỏi nhanh bằng tiếng Việt:',
        '• Tra cứu: "tìm sữa", "hàng sắp hết", "doanh thu hôm nay", "tìm khách Lan"',
        '• Đề xuất thao tác (chờ bạn bấm Xác nhận): "nhập 5 hộp sữa", "chi 150000 tiền điện", "đổi giá sữa 28000", "chuyển 2 sữa từ kho chính sang kho phụ"',
      ].join('\n'),
      reason: 'greeting',
    };
  }
  return { handled: false, text };
}

/**
 * Tool schemas deliberately omit storeId / store_id to make prompt-injection cross-tenant access impossible.
 */
const SIK_TOOL_DEFINITIONS = [
  {
    name: 'search_products',
    description: 'Tìm tối đa 5 sản phẩm khớp tên, SKU hoặc mã vạch trong cửa hàng hiện tại.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Từ khóa tên sản phẩm, SKU hoặc mã vạch' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_today_summary',
    description: 'Xem tóm tắt doanh thu, số đơn hoàn thành và thu chi hôm nay của cửa hàng.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_low_stock',
    description: 'Liệt kê tối đa 5 mặt hàng đang dưới hoặc bằng ngưỡng sắp hết hàng.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Số mặt hàng muốn xem (1-5)' },
      },
    },
  },
  {
    name: 'search_customers',
    description: 'Tìm tối đa 5 khách hàng theo tên hoặc số điện thoại trong cửa hàng.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Tên hoặc SĐT khách hàng' },
      },
      required: ['query'],
    },
  },
  {
    name: 'propose_receive_stock',
    description: 'Tạo đề xuất nhập thêm tồn kho (ở trạng thái PENDING chờ người dùng bấm Xác nhận).',
    parameters: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: 'UUID sản phẩm nếu đã tìm được' },
        productQuery: { type: 'string', description: 'Tên/SKU sản phẩm nếu chưa có UUID' },
        quantity: { type: 'number', description: 'Số lượng nhập thêm (> 0)' },
        warehouseId: { type: 'string', description: 'UUID kho (tùy chọn)' },
        warehouseName: { type: 'string', description: 'Tên kho (tùy chọn)' },
        note: { type: 'string', description: 'Ghi chú phiếu nhập' },
      },
      required: ['quantity'],
    },
  },
  {
    name: 'propose_record_expense',
    description: 'Tạo đề xuất ghi khoản chi tiền mặt/chuyển khoản (chờ người dùng bấm Xác nhận).',
    parameters: {
      type: 'object',
      properties: {
        amountVnd: { type: 'integer', description: 'Số tiền chi bằng VND nguyên dương' },
        category: { type: 'string', description: 'Hạng mục chi (VD: Tiền thuê mặt bằng, Điện, nước & Internet, Chi phí vận hành khác)' },
        method: { type: 'string', description: 'cash hoặc bank_transfer' },
        note: { type: 'string', description: 'Nội dung chi' },
      },
      required: ['amountVnd', 'note'],
    },
  },
  {
    name: 'propose_update_price',
    description: 'Tạo đề xuất cập nhật giá bán lẻ mới cho 1 sản phẩm (chờ người dùng bấm Xác nhận).',
    parameters: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: 'UUID sản phẩm nếu đã có' },
        productQuery: { type: 'string', description: 'Tên/SKU sản phẩm' },
        newSalePriceVnd: { type: 'integer', description: 'Giá bán mới bằng VND nguyên (>= 0)' },
        note: { type: 'string', description: 'Lý do đổi giá' },
      },
      required: ['newSalePriceVnd'],
    },
  },
  {
    name: 'propose_transfer_stock',
    description: 'Tạo đề xuất điều chuyển hàng giữa 2 kho trong cửa hàng (chờ người dùng bấm Xác nhận).',
    parameters: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: 'UUID sản phẩm' },
        productQuery: { type: 'string', description: 'Tên/SKU sản phẩm' },
        quantity: { type: 'number', description: 'Số lượng chuyển (> 0)' },
        sourceWarehouseName: { type: 'string', description: 'Tên kho xuất' },
        destinationWarehouseName: { type: 'string', description: 'Tên kho nhận' },
        note: { type: 'string', description: 'Ghi chú điều chuyển' },
      },
      required: ['quantity'],
    },
  },
];

async function findMatchingProducts(client, storeId, membership, query) {
  const cleaned = String(query || '').trim().slice(0, 80);
  if (!cleaned) return [];
  const norm = normalizeViText(cleaned);
  const canViewCost = hasPermission(membership, 'view_cost_price');
  const whIds = allowedWarehouseIds(membership);
  const res = await client.query(
    `SELECT p.id, p.sku, COALESCE(p.barcode, '') AS barcode, p.name, p.unit,
            p.sale_price_vnd::text AS sale_price_vnd,
            CASE WHEN $2::boolean THEN p.cost_vnd::text ELSE NULL END AS cost_vnd,
            p.low_stock_threshold::text AS low_stock_threshold,
            p.inventory_tracked, p.serial_tracked,
            COALESCE((
              SELECT SUM(b.on_hand)
              FROM inventory_balances b
              WHERE b.store_id = p.store_id AND b.product_id = p.id
                AND ($3::boolean = false OR b.warehouse_id = ANY($4::uuid[]))
            ), 0)::text AS on_hand
     FROM products p
     WHERE p.store_id = $1 AND p.status = 'active'
     ORDER BY p.updated_at DESC, p.name ASC
     LIMIT 300`,
    [storeId, canViewCost, whIds !== null, whIds || []]
  );
  const tokens = norm.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const row of res.rows) {
    const haystack = normalizeViText(`${row.name} ${row.sku} ${row.barcode}`);
    if (haystack.includes(norm) || (tokens.length && tokens.every((t) => haystack.includes(t)))) {
      const exact = normalizeViText(row.sku) === norm || normalizeViText(row.name) === norm;
      scored.push({ score: exact ? 2 : 1, row });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, MAX_SEARCH_RESULTS).map((s) => s.row);
}

async function resolveSingleProduct(client, storeId, membership, { productId, productQuery }) {
  if (productId && UUID_PATTERN.test(productId)) {
    const res = await client.query(
      `SELECT id, sku, name, unit, sale_price_vnd::text AS sale_price_vnd, inventory_tracked, serial_tracked
       FROM products WHERE store_id = $1 AND id = $2 AND status = 'active'`,
      [storeId, productId]
    );
    if (res.rowCount) return { product: res.rows[0] };
  }
  const matches = await findMatchingProducts(client, storeId, membership, productQuery || '');
  if (matches.length === 1) return { product: matches[0] };
  if (matches.length === 0) return { error: 'not_found', candidates: [] };
  const exact = matches.find((m) => normalizeViText(m.name) === normalizeViText(productQuery || '') || normalizeViText(m.sku) === normalizeViText(productQuery || ''));
  if (exact) return { product: exact };
  return { error: 'ambiguous', candidates: matches.slice(0, MAX_SEARCH_RESULTS) };
}

async function resolveWarehouseByHint(client, storeId, membership, warehouseId, warehouseName) {
  if (warehouseId && UUID_PATTERN.test(warehouseId)) {
    return findAccessibleWarehouse(client, storeId, membership, warehouseId);
  }
  if (warehouseName) {
    const whIds = allowedWarehouseIds(membership);
    const res = await client.query(
      `SELECT id, name, code, is_default FROM warehouses
       WHERE store_id = $1 AND status = 'active'
         AND ($2::boolean = false OR id = ANY($3::uuid[]))
       ORDER BY is_default DESC, name ASC`,
      [storeId, whIds !== null, whIds || []]
    );
    const target = normalizeViText(warehouseName);
    const hit = res.rows.find((w) => normalizeViText(w.name).includes(target) || normalizeViText(w.code).includes(target));
    if (hit) return hit;
  }
  return findAccessibleWarehouse(client, storeId, membership, null);
}

async function insertPendingAction(client, { storeId, userId, actionType, summaryText, payload }) {
  const idempotencyKey = `sik_${randomUUID().replace(/-/g, '')}`;
  const res = await client.query(
    `INSERT INTO sik_pending_actions (store_id, actor_user_id, action_type, summary_text, payload, idempotency_key)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     RETURNING id, action_type, status, summary_text, payload, created_at, expires_at`,
    [storeId, userId, actionType, summaryText.slice(0, 500), JSON.stringify(payload), idempotencyKey]
  );
  return res.rows[0];
}

async function executeSikTool({ pool, userId, storeId, toolCall, pendingCollector }) {
  const { name, args = {} } = toolCall;
  return withStore(pool, userId, storeId, async (client, membership) => {
    if (membership.role === 'affiliate') {
      return { ok: false, error: 'forbidden', message: 'Không có quyền truy cập công cụ cửa hàng.' };
    }

    if (name === 'search_products') {
      const items = await findMatchingProducts(client, storeId, membership, args.query);
      return { ok: true, count: items.length, items };
    }

    if (name === 'get_today_summary') {
      if (!hasPermission(membership, 'view_reports') && !['owner', 'manager', 'cashier', 'accountant'].includes(membership.role)) {
        return { ok: false, error: 'forbidden', message: 'Tài khoản không có quyền xem doanh thu.' };
      }
      const res = await client.query(
        `WITH tz AS (
           SELECT ((now() AT TIME ZONE $2)::date::timestamp AT TIME ZONE $2) AS day_start
         )
         SELECT
           COALESCE((SELECT COUNT(*)::int FROM orders o, tz WHERE o.store_id = $1 AND o.status = 'completed' AND o.completed_at >= tz.day_start), 0) AS orders_count,
           COALESCE((SELECT SUM(o.total_vnd) FROM orders o, tz WHERE o.store_id = $1 AND o.status = 'completed' AND o.completed_at >= tz.day_start), 0)::text AS revenue_vnd,
           COALESCE((SELECT SUM(c.amount_vnd) FROM cash_movements c, tz WHERE c.store_id = $1 AND c.direction = 'in' AND c.occurred_at >= tz.day_start), 0)::text AS cash_in_vnd,
           COALESCE((SELECT SUM(c.amount_vnd) FROM cash_movements c, tz WHERE c.store_id = $1 AND c.direction = 'out' AND c.occurred_at >= tz.day_start), 0)::text AS cash_out_vnd`,
        [storeId, membership.timezone || 'Asia/Ho_Chi_Minh']
      );
      return { ok: true, summary: res.rows[0] };
    }

    if (name === 'get_low_stock') {
      const limit = Math.max(1, Math.min(Number(args.limit) || 5, MAX_SEARCH_RESULTS));
      const whIds = allowedWarehouseIds(membership);
      const res = await client.query(
        `SELECT p.id, p.sku, p.name, p.unit, p.low_stock_threshold::text AS low_stock_threshold,
                COALESCE(SUM(b.on_hand), 0)::text AS on_hand
         FROM products p
         LEFT JOIN inventory_balances b ON b.store_id = p.store_id AND b.product_id = p.id
           AND ($3::boolean = false OR b.warehouse_id = ANY($4::uuid[]))
         WHERE p.store_id = $1 AND p.status = 'active' AND p.inventory_tracked = true
         GROUP BY p.id
         HAVING COALESCE(SUM(b.on_hand), 0) <= p.low_stock_threshold
         ORDER BY COALESCE(SUM(b.on_hand), 0) ASC, p.name ASC
         LIMIT $2`,
        [storeId, limit, whIds !== null, whIds || []]
      );
      return { ok: true, items: res.rows };
    }

    if (name === 'search_customers') {
      const q = String(args.query || '').trim().slice(0, 80);
      if (!q) return { ok: true, items: [] };
      const res = await client.query(
        `SELECT id, name, COALESCE(phone, '') AS phone
         FROM customers
         WHERE store_id = $1 AND status = 'active'
           AND (name ILIKE '%' || $2 || '%' OR phone ILIKE '%' || $2 || '%')
         ORDER BY updated_at DESC, name ASC
         LIMIT 5`,
        [storeId, q]
      );
      return { ok: true, items: res.rows };
    }

    if (name === 'propose_receive_stock') {
      if (!hasPermission(membership, 'edit_products')) {
        return { ok: false, error: 'forbidden', message: 'Bạn không có quyền nhập/sửa tồn kho.' };
      }
      const qtyMilli = parseQuantityMilli(args.quantity, 'Số lượng nhập');
      const resolved = await resolveSingleProduct(client, storeId, membership, args);
      if (!resolved.product) {
        return {
          ok: false,
          error: resolved.error,
          message: resolved.error === 'ambiguous'
            ? 'Có nhiều sản phẩm trùng tên, hãy hỏi khách chọn rõ 1 sản phẩm.'
            : 'Không tìm thấy sản phẩm khớp để đề xuất nhập kho.',
          candidates: resolved.candidates,
        };
      }
      if (!resolved.product.inventory_tracked || resolved.product.serial_tracked) {
        return { ok: false, error: 'unsupported_product', message: 'Sản phẩm không theo dõi số lượng hoặc quản lý bằng serial.' };
      }
      const warehouse = await resolveWarehouseByHint(client, storeId, membership, args.warehouseId, args.warehouseName);
      if (!warehouse) return { ok: false, error: 'warehouse_not_found', message: 'Không tìm thấy kho đang hoạt động.' };
      const qtyText = formatQty(qtyMilli);
      const summary = `Nhập thêm ${qtyText} ${resolved.product.unit} "${resolved.product.name}" vào ${warehouse.name}`;
      const pending = await insertPendingAction(client, {
        storeId,
        userId,
        actionType: 'receive_stock',
        summaryText: summary,
        payload: {
          productId: resolved.product.id,
          productName: resolved.product.name,
          unit: resolved.product.unit,
          warehouseId: warehouse.id,
          warehouseName: warehouse.name,
          quantity: qtyText,
          note: String(args.note || 'Nhập kho qua trợ lý SIK').trim().slice(0, 240),
        },
      });
      pendingCollector.push(pending);
      return { ok: true, pendingAction: pending };
    }

    if (name === 'propose_record_expense') {
      if (!hasPermission(membership, 'record_cashbook')) {
        return { ok: false, error: 'forbidden', message: 'Bạn không có quyền ghi phiếu chi sổ quỹ.' };
      }
      const amountVnd = parsePositiveIntVnd(args.amountVnd, 'Số tiền chi');
      const method = ALLOWED_METHODS.has(args.method) ? args.method : 'cash';
      const category = String(args.category || 'Chi phí vận hành khác').trim().slice(0, 80) || 'Chi phí vận hành khác';
      const note = String(args.note || 'Chi qua trợ lý SIK').trim().slice(0, 240) || 'Chi qua trợ lý SIK';
      const summary = `Ghi phiếu chi ${formatVndText(amountVnd)} (${category}) — ${note}`;
      const pending = await insertPendingAction(client, {
        storeId,
        userId,
        actionType: 'record_expense',
        summaryText: summary,
        payload: {
          amountVnd: amountVnd.toString(),
          category,
          method,
          note,
        },
      });
      pendingCollector.push(pending);
      return { ok: true, pendingAction: pending };
    }

    if (name === 'propose_update_price') {
      if (!hasPermission(membership, 'edit_products')) {
        return { ok: false, error: 'forbidden', message: 'Bạn không có quyền sửa giá bán sản phẩm.' };
      }
      const newPrice = parseNonNegativeIntVnd(args.newSalePriceVnd, 'Giá bán mới');
      const resolved = await resolveSingleProduct(client, storeId, membership, args);
      if (!resolved.product) {
        return {
          ok: false,
          error: resolved.error,
          message: resolved.error === 'ambiguous'
            ? 'Có nhiều sản phẩm trùng tên, hãy hỏi lại chính xác tên/SKU.'
            : 'Không tìm thấy sản phẩm để đổi giá.',
          candidates: resolved.candidates,
        };
      }
      const summary = `Đổi giá "${resolved.product.name}" từ ${formatVndText(resolved.product.sale_price_vnd)} thành ${formatVndText(newPrice)}`;
      const pending = await insertPendingAction(client, {
        storeId,
        userId,
        actionType: 'update_price',
        summaryText: summary,
        payload: {
          productId: resolved.product.id,
          productName: resolved.product.name,
          oldSalePriceVnd: String(resolved.product.sale_price_vnd),
          newSalePriceVnd: newPrice.toString(),
          note: String(args.note || 'Cập nhật giá qua trợ lý SIK').trim().slice(0, 240),
        },
      });
      pendingCollector.push(pending);
      return { ok: true, pendingAction: pending };
    }

    if (name === 'propose_transfer_stock') {
      if (!hasPermission(membership, 'edit_products')) {
        return { ok: false, error: 'forbidden', message: 'Bạn không có quyền điều chuyển kho.' };
      }
      const qtyMilli = parseQuantityMilli(args.quantity, 'Số lượng điều chuyển');
      const resolved = await resolveSingleProduct(client, storeId, membership, args);
      if (!resolved.product) {
        return { ok: false, error: resolved.error, message: 'Không xác định rõ sản phẩm để chuyển kho.', candidates: resolved.candidates };
      }
      if (!resolved.product.inventory_tracked || resolved.product.serial_tracked) {
        return { ok: false, error: 'unsupported_product', message: 'Sản phẩm không hỗ trợ điều chuyển số lượng.' };
      }
      const source = await resolveWarehouseByHint(client, storeId, membership, args.sourceWarehouseId, args.sourceWarehouseName);
      const dest = await resolveWarehouseByHint(client, storeId, membership, args.destinationWarehouseId, args.destinationWarehouseName);
      if (!source || !dest || source.id === dest.id) {
        return { ok: false, error: 'warehouse_conflict', message: 'Cần chọn 2 kho xuất và kho nhận khác nhau.' };
      }
      const qtyText = formatQty(qtyMilli);
      const summary = `Chuyển ${qtyText} ${resolved.product.unit} "${resolved.product.name}" từ ${source.name} sang ${dest.name}`;
      const pending = await insertPendingAction(client, {
        storeId,
        userId,
        actionType: 'transfer_stock',
        summaryText: summary,
        payload: {
          productId: resolved.product.id,
          productName: resolved.product.name,
          unit: resolved.product.unit,
          sourceWarehouseId: source.id,
          sourceWarehouseName: source.name,
          destinationWarehouseId: dest.id,
          destinationWarehouseName: dest.name,
          quantity: qtyText,
          note: String(args.note || 'Chuyển kho qua trợ lý SIK').trim().slice(0, 240),
        },
      });
      pendingCollector.push(pending);
      return { ok: true, pendingAction: pending };
    }

    return { ok: false, error: 'unknown_tool', message: `Công cụ ${name} không tồn tại.` };
  });
}

async function applyConfirmedAction(client, { storeId, userId, membership, row }) {
  const payload = row.payload || {};
  if (row.action_type === 'receive_stock') {
    requirePermission(membership, 'edit_products', 'Bạn không có quyền nhập kho.');
    const qtyMilli = parseQuantityMilli(payload.quantity, 'Số lượng nhập');
    const qtyText = formatQty(qtyMilli);
    const prior = await client.query(
      `SELECT COALESCE(on_hand, 0)::text AS on_hand FROM inventory_balances WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3 FOR UPDATE`,
      [storeId, payload.warehouseId, payload.productId]
    );
    const beforeOnHand = prior.rowCount ? prior.rows[0].on_hand : '0';
    const updated = await client.query(
      `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand, reserved)
       VALUES ($1, $2, $3, $4::numeric, 0)
       ON CONFLICT (store_id, warehouse_id, product_id) DO UPDATE
         SET on_hand = inventory_balances.on_hand + EXCLUDED.on_hand,
             version = inventory_balances.version + 1,
             updated_at = now()
       RETURNING on_hand::text AS on_hand`,
      [storeId, payload.warehouseId, payload.productId, qtyText]
    );
    const afterOnHand = updated.rows[0].on_hand;
    await client.query(
      `INSERT INTO inventory_movements (store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
       VALUES ($1, $2, $3, 'purchase_receipt', $4::numeric, $5::numeric, $6, 'sik_action', $7, $8)`,
      [storeId, payload.warehouseId, payload.productId, qtyText, afterOnHand, payload.note || 'Nhập kho SIK', row.id, userId]
    );
    return {
      beforeSnapshot: { warehouseId: payload.warehouseId, productId: payload.productId, onHand: beforeOnHand },
      afterSnapshot: { warehouseId: payload.warehouseId, productId: payload.productId, onHand: afterOnHand, quantity: qtyText },
      entityType: 'product',
      entityId: payload.productId,
      resultSummary: `Đã nhập +${qtyText} ${payload.unit || ''} "${payload.productName}" (tồn mới: ${afterOnHand}).`,
    };
  }

  if (row.action_type === 'record_expense') {
    requirePermission(membership, 'record_cashbook', 'Bạn không có quyền ghi chi.');
    const amount = parsePositiveIntVnd(payload.amountVnd, 'Số tiền chi');
    const inserted = await insertCashMovement(client, {
      storeId,
      direction: 'out',
      category: payload.category || 'Chi phí vận hành khác',
      amountVnd: amount.toString(),
      method: ALLOWED_METHODS.has(payload.method) ? payload.method : 'cash',
      sourceType: 'sik_expense',
      sourceId: row.id,
      note: payload.note || 'Chi qua trợ lý SIK',
      actorUserId: userId,
      includeInPnl: true,
    });
    return {
      beforeSnapshot: {},
      afterSnapshot: { movementId: inserted.id, voucherNumber: inserted.voucher_number, amountVnd: amount.toString(), method: payload.method || 'cash', category: payload.category },
      entityType: 'cash_movement',
      entityId: inserted.id,
      resultSummary: `Đã lập phiếu chi ${inserted.voucher_number}: ${formatVndText(amount)}.`,
    };
  }

  if (row.action_type === 'update_price') {
    requirePermission(membership, 'edit_products', 'Bạn không có quyền cập nhật giá.');
    const newPrice = parseNonNegativeIntVnd(payload.newSalePriceVnd, 'Giá bán mới');
    const current = await client.query(
      `SELECT sale_price_vnd::text AS sale_price_vnd FROM products WHERE store_id = $1 AND id = $2 FOR UPDATE`,
      [storeId, payload.productId]
    );
    if (!current.rowCount) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
    const oldPrice = current.rows[0].sale_price_vnd;
    await client.query(
      `UPDATE products SET sale_price_vnd = $3, version = version + 1, updated_at = now() WHERE store_id = $1 AND id = $2`,
      [storeId, payload.productId, newPrice.toString()]
    );
    return {
      beforeSnapshot: { productId: payload.productId, salePriceVnd: oldPrice },
      afterSnapshot: { productId: payload.productId, salePriceVnd: newPrice.toString() },
      entityType: 'product',
      entityId: payload.productId,
      resultSummary: `Đã đổi giá "${payload.productName}": ${formatVndText(oldPrice)} -> ${formatVndText(newPrice)}.`,
    };
  }

  if (row.action_type === 'transfer_stock') {
    requirePermission(membership, 'edit_products', 'Bạn không có quyền điều chuyển kho.');
    const qtyMilli = parseQuantityMilli(payload.quantity, 'Số lượng điều chuyển');
    const qtyText = formatQty(qtyMilli);
    const srcBal = await client.query(
      `SELECT on_hand::text AS on_hand, reserved::text AS reserved FROM inventory_balances
       WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3 FOR UPDATE`,
      [storeId, payload.sourceWarehouseId, payload.productId]
    );
    const srcOnHandMilli = srcBal.rowCount ? parseQuantityMilli(srcBal.rows[0].on_hand, 'Tồn kho nguồn') : 0n;
    const srcReservedMilli = srcBal.rowCount && Number(srcBal.rows[0].reserved) > 0
      ? parseQuantityMilli(srcBal.rows[0].reserved, 'Tồn giữ chỗ') : 0n;
    if (srcOnHandMilli - srcReservedMilli < qtyMilli) {
      throw new ApiError(409, 'insufficient_stock', 'Kho xuất không đủ tồn khả dụng để điều chuyển.');
    }
    const newSrcText = formatQty(srcOnHandMilli - qtyMilli);
    await client.query(
      `UPDATE inventory_balances SET on_hand = $4::numeric, version = version + 1, updated_at = now()
       WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3`,
      [storeId, payload.sourceWarehouseId, payload.productId, newSrcText]
    );
    const destUpdated = await client.query(
      `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand, reserved)
       VALUES ($1, $2, $3, $4::numeric, 0)
       ON CONFLICT (store_id, warehouse_id, product_id) DO UPDATE
         SET on_hand = inventory_balances.on_hand + EXCLUDED.on_hand, version = inventory_balances.version + 1, updated_at = now()
       RETURNING on_hand::text AS on_hand`,
      [storeId, payload.destinationWarehouseId, payload.productId, qtyText]
    );
    const newDestText = destUpdated.rows[0].on_hand;
    await client.query(
      `INSERT INTO inventory_movements (store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
       VALUES ($1, $2, $3, 'transfer_out', $4::numeric, $5::numeric, $6, 'sik_action', $7, $8)`,
      [storeId, payload.sourceWarehouseId, payload.productId, `-${qtyText}`, newSrcText, payload.note || 'Chuyển kho SIK', row.id, userId]
    );
    await client.query(
      `INSERT INTO inventory_movements (store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
       VALUES ($1, $2, $3, 'transfer_in', $4::numeric, $5::numeric, $6, 'sik_action', $7, $8)`,
      [storeId, payload.destinationWarehouseId, payload.productId, qtyText, newDestText, payload.note || 'Nhận chuyển kho SIK', row.id, userId]
    );
    return {
      beforeSnapshot: { sourceWarehouseId: payload.sourceWarehouseId, destinationWarehouseId: payload.destinationWarehouseId, productId: payload.productId, sourceOnHand: formatQty(srcOnHandMilli) },
      afterSnapshot: { sourceWarehouseId: payload.sourceWarehouseId, destinationWarehouseId: payload.destinationWarehouseId, productId: payload.productId, quantity: qtyText },
      entityType: 'product',
      entityId: payload.productId,
      resultSummary: `Đã chuyển ${qtyText} "${payload.productName}" từ ${payload.sourceWarehouseName} sang ${payload.destinationWarehouseName}.`,
    };
  }

  throw new ApiError(400, 'invalid_action', 'Loại thao tác SIK không hợp lệ.');
}

async function reverseConfirmedAction(client, { storeId, userId, membership, row }) {
  const after = row.after_snapshot || {};
  const before = row.before_snapshot || {};
  if (row.action_type === 'receive_stock') {
    requirePermission(membership, 'edit_products', 'Bạn không có quyền hoàn tác nhập kho.');
    const qtyMilli = parseQuantityMilli(after.quantity || row.payload?.quantity, 'Số lượng hoàn tác');
    const bal = await client.query(
      `SELECT on_hand::text AS on_hand, reserved::text AS reserved FROM inventory_balances
       WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3 FOR UPDATE`,
      [storeId, after.warehouseId, after.productId]
    );
    const curMilli = bal.rowCount ? parseQuantityMilli(bal.rows[0].on_hand, 'Tồn hiện tại') : 0n;
    const resMilli = bal.rowCount && Number(bal.rows[0].reserved) > 0 ? parseQuantityMilli(bal.rows[0].reserved, 'Tồn giữ chỗ') : 0n;
    if (curMilli - qtyMilli < resMilli) {
      throw new ApiError(409, 'cannot_undo_sold_stock', 'Không thể hoàn tác vì lượng hàng này đã được bán hoặc giữ cho đơn hàng.');
    }
    const nextText = formatQty(curMilli - qtyMilli);
    const qtyText = formatQty(qtyMilli);
    await client.query(
      `UPDATE inventory_balances SET on_hand = $4::numeric, version = version + 1, updated_at = now()
       WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3`,
      [storeId, after.warehouseId, after.productId, nextText]
    );
    await client.query(
      `INSERT INTO inventory_movements (store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
       VALUES ($1, $2, $3, 'reversal', $4::numeric, $5::numeric, $6, 'sik_undo', $7, $8)`,
      [storeId, after.warehouseId, after.productId, `-${qtyText}`, nextText, 'Hoàn tác thao tác SIK', row.id, userId]
    );
    return `Đã hoàn tác nhập kho (-${qtyText}, tồn hiện tại: ${nextText}).`;
  }

  if (row.action_type === 'record_expense') {
    requirePermission(membership, 'record_cashbook', 'Bạn không có quyền hoàn tác phiếu chi.');
    const rev = await insertCashMovement(client, {
      storeId,
      direction: 'in',
      category: after.category || 'Hoàn lại chi phí',
      amountVnd: after.amountVnd,
      method: after.method || 'cash',
      sourceType: 'sik_undo',
      sourceId: row.id,
      reversesMovementId: after.movementId,
      note: `Hoàn tác phiếu chi ${after.voucherNumber || ''}`.trim(),
      actorUserId: userId,
      includeInPnl: true,
    });
    return `Đã tạo phiếu thu đảo ${rev.voucher_number} hoàn tác khoản chi ${formatVndText(after.amountVnd)}.`;
  }

  if (row.action_type === 'update_price') {
    requirePermission(membership, 'edit_products', 'Bạn không có quyền hoàn tác giá bán.');
    await client.query(
      `UPDATE products SET sale_price_vnd = $3, version = version + 1, updated_at = now() WHERE store_id = $1 AND id = $2`,
      [storeId, before.productId, before.salePriceVnd]
    );
    return `Đã khôi phục giá bán cũ (${formatVndText(before.salePriceVnd)}).`;
  }

  if (row.action_type === 'transfer_stock') {
    requirePermission(membership, 'edit_products', 'Bạn không có quyền hoàn tác chuyển kho.');
    const qtyMilli = parseQuantityMilli(after.quantity, 'Số lượng hoàn tác');
    const qtyText = formatQty(qtyMilli);
    const destBal = await client.query(
      `SELECT on_hand::text AS on_hand, reserved::text AS reserved FROM inventory_balances
       WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3 FOR UPDATE`,
      [storeId, after.destinationWarehouseId, after.productId]
    );
    const destCur = destBal.rowCount ? parseQuantityMilli(destBal.rows[0].on_hand, 'Tồn kho nhận') : 0n;
    const destRes = destBal.rowCount && Number(destBal.rows[0].reserved) > 0 ? parseQuantityMilli(destBal.rows[0].reserved, 'Tồn giữ chỗ') : 0n;
    if (destCur - qtyMilli < destRes) {
      throw new ApiError(409, 'cannot_undo_sold_stock', 'Kho nhận không đủ hàng để hoàn tác điều chuyển.');
    }
    const nextDest = formatQty(destCur - qtyMilli);
    await client.query(
      `UPDATE inventory_balances SET on_hand = $4::numeric, version = version + 1, updated_at = now()
       WHERE store_id = $1 AND warehouse_id = $2 AND product_id = $3`,
      [storeId, after.destinationWarehouseId, after.productId, nextDest]
    );
    const srcUpdated = await client.query(
      `INSERT INTO inventory_balances (store_id, warehouse_id, product_id, on_hand, reserved)
       VALUES ($1, $2, $3, $4::numeric, 0)
       ON CONFLICT (store_id, warehouse_id, product_id) DO UPDATE
         SET on_hand = inventory_balances.on_hand + EXCLUDED.on_hand, version = inventory_balances.version + 1, updated_at = now()
       RETURNING on_hand::text AS on_hand`,
      [storeId, after.sourceWarehouseId, after.productId, qtyText]
    );
    await client.query(
      `INSERT INTO inventory_movements (store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
       VALUES ($1, $2, $3, 'reversal', $4::numeric, $5::numeric, 'Hoàn tác chuyển kho SIK', 'sik_undo', $6, $7)`,
      [storeId, after.destinationWarehouseId, after.productId, `-${qtyText}`, nextDest, row.id, userId]
    );
    await client.query(
      `INSERT INTO inventory_movements (store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
       VALUES ($1, $2, $3, 'reversal', $4::numeric, $5::numeric, 'Hoàn tác chuyển kho SIK', 'sik_undo', $6, $7)`,
      [storeId, after.sourceWarehouseId, after.productId, qtyText, srcUpdated.rows[0].on_hand, row.id, userId]
    );
    return `Đã hoàn tác chuyển ${qtyText} về lại kho xuất.`;
  }

  throw new ApiError(400, 'invalid_action', 'Không hỗ trợ hoàn tác thao tác này.');
}

async function readSikRuntimeConfig(pool, env) {
  let stored = {};
  try {
    const res = await pool.query('SELECT public.platform_sik_runtime_config() AS cfg');
    if (res.rows[0]?.cfg && typeof res.rows[0].cfg === 'object') {
      stored = res.rows[0].cfg;
    }
  } catch {
    stored = {};
  }
  return resolveSikConfig({ 'ai-sik': stored }, env);
}

function registerSikRoutes(app, {
  pool,
  env,
  aiClient = null,
  fetchImpl = globalThis.fetch,
  securityAlertFetch = globalThis.fetch,
  anomalyTracker = null,
  circuitBreaker = null,
}) {
  const breaker = circuitBreaker || createAiCircuitBreaker({
    onTrip: async (state) => {
      await sendSecurityAlert(env, {
        kind: 'ai_circuit_breaker',
        severity: 'CRITICAL',
        title: 'Ngắt mạch AI Circuit Breaker tự động',
        details: `SIK đã tạm nghỉ để bảo vệ chi phí (${state.reason}). Toàn bộ 6 phân hệ POS, Kho và Sổ quỹ vẫn hoạt động bình thường 100%.`,
      }, { fetchImpl: securityAlertFetch }).catch(() => {});
    },
  });

  app.get('/api/stores/:storeId/sik/status', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const aiConfig = await readSikRuntimeConfig(pool, env);
    const status = breaker.status(aiConfig);
    const pendingCount = await withStore(pool, auth.userId, storeId, async (client) => {
      const res = await client.query(
        `SELECT COUNT(*)::int AS count FROM sik_pending_actions
         WHERE store_id = $1 AND status = 'pending' AND expires_at > now()`,
        [storeId]
      );
      return res.rows[0]?.count || 0;
    });
    return {
      enabled: aiConfig.enabled !== false && !status.open,
      provider: aiConfig.provider,
      model: aiConfig.provider === 'openai_compatible' ? (aiConfig.openaiModel || aiConfig.model) : aiConfig.model,
      circuitOpen: status.open,
      circuitReason: status.reason,
      pendingCount,
    };
  });

  app.get('/api/stores/:storeId/sik/pending', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const actions = await withStore(pool, auth.userId, storeId, async (client) => {
      const res = await client.query(
        `SELECT id, action_type, status, summary_text, result_summary, payload, created_at, expires_at, confirmed_at, undo_deadline_at, undone_at
         FROM sik_pending_actions
         WHERE store_id = $1
           AND ((status = 'pending' AND expires_at > now())
             OR (status = 'confirmed' AND undo_deadline_at > now()))
         ORDER BY created_at DESC
         LIMIT 20`,
        [storeId]
      );
      return res.rows;
    });
    return { actions };
  });

  app.post('/api/stores/:storeId/sik/chat', {
    config: { rateLimit: { max: 40, timeWindow: '15 minutes' } },
  }, async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');

    const membership = await withStore(pool, auth.userId, storeId, async (_client, m) => m);
    const preFilter = runZeroCostPreFilter(request.body?.message, membership);
    if (preFilter.handled) {
      return {
        reply: preFilter.reply,
        preFiltered: true,
        filterReason: preFilter.reason,
        pendingActions: [],
        toolRounds: 0,
        modelUsed: 'pre-filter-0d',
      };
    }

    const aiConfig = await readSikRuntimeConfig(pool, env);
    const breakerState = breaker.checkAndTrip(aiConfig, { storeId });
    if (breakerState.open) {
      return {
        reply: `Trợ lý SIK đang tạm nghỉ (${breakerState.reason || 'chế độ bảo vệ hệ thống'}). Toàn bộ 6 phân hệ POS, kho và sổ quỹ vẫn hoạt động bình thường 100%.`,
        circuitOpen: true,
        preFiltered: true,
        pendingActions: [],
        toolRounds: 0,
        modelUsed: 'circuit-breaker',
      };
    }

    const quotaState = await withUser(pool, auth.userId, async (client) => {
      const res = await client.query('SELECT public.platform_ai_access($1,$2,$3) AS value', [storeId, 'ai-voice', false]);
      return res.rows[0]?.value || {};
    });
    if (quotaState.denied === 'global_killswitch') {
      clearPublicConfigCache(pool);
      throw new ApiError(503, 'ai_disabled', 'Hệ thống AI đang tạm dừng theo ngưỡng an toàn. POS vẫn hoạt động bình thường.');
    }
    if (quotaState.denied === 'quota') {
      return {
        reply: 'Cửa hàng đã dùng hết lượt AI hôm nay. Các chức năng POS, kho và sổ quỹ vẫn hoạt động bình thường 100%.',
        preFiltered: true,
        pendingActions: [],
        toolRounds: 0,
        modelUsed: 'quota-guard-0d',
      };
    }

    breaker.increment();
    const systemPrompt = [
      'Bạn là SIK — trợ lý điều hành cửa hàng Slink bằng tiếng Việt, súc tích và chính xác.',
      'Quy tắc bắt buộc:',
      '- Luôn dùng công cụ để tra cứu thay vì đoán số liệu hay danh mục.',
      '- Với mọi thao tác ghi (nhập kho, chi tiền, đổi giá, chuyển kho), CHỈ gọi công cụ propose_* để tạo phiếu chờ xác nhận 2 pha.',
      '- Không bao giờ cố gắng truy cập cửa hàng khác.',
      aiConfig.prompt ? `Hướng dẫn bổ sung: ${aiConfig.prompt}` : '',
    ].filter(Boolean).join('\n');

    const messages = [{ role: 'user', content: preFilter.text }];
    const pendingCollector = [];
    let toolRounds = 0;
    let lastTurn = null;

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        lastTurn = await invokeSikModelTurn({
          aiConfig,
          env,
          aiClient,
          fetchImpl,
          systemPrompt,
          messages,
          tools: SIK_TOOL_DEFINITIONS,
        });
        if (!Array.isArray(lastTurn.toolCalls) || !lastTurn.toolCalls.length) {
          return {
            reply: lastTurn.text || 'Đã hoàn tất kiểm tra.',
            pendingActions: pendingCollector,
            toolRounds,
            modelUsed: lastTurn.modelUsed,
            providerUsed: lastTurn.providerUsed,
            preFiltered: false,
          };
        }

        toolRounds += 1;
        messages.push({
          role: 'assistant',
          content: lastTurn.text || '',
          toolCalls: lastTurn.toolCalls,
        });

        for (const toolCall of lastTurn.toolCalls) {
          const result = await executeSikTool({
            pool,
            userId: auth.userId,
            storeId,
            toolCall,
            pendingCollector,
          });
          messages.push({
            role: 'tool',
            toolCallId: toolCall.id,
            name: toolCall.name,
            result,
          });
        }
      }

      // Hard cap reached (3 rounds): ask once without tools to summarize tool outputs cleanly.
      const finalTurn = await invokeSikModelTurn({
        aiConfig,
        env,
        aiClient,
        fetchImpl,
        systemPrompt,
        messages,
        tools: [],
      });
      return {
        reply: finalTurn.text || (pendingCollector.length ? `Đã tạo ${pendingCollector.length} đề xuất chờ bạn bấm Xác nhận.` : 'Đã hoàn tất tra cứu.'),
        pendingActions: pendingCollector,
        toolRounds,
        modelUsed: finalTurn.modelUsed,
        providerUsed: finalTurn.providerUsed,
        preFiltered: false,
      };
    } catch (err) {
      if (anomalyTracker?.recordCriticalError) {
        anomalyTracker.recordCriticalError({
          category: 'ai_sik_error',
          storeId,
          route: '/api/stores/:storeId/sik/chat',
          code: err?.code || 'ai_error',
          message: err?.message || 'Lỗi gọi API SIK AI',
        });
      }
      throw err;
    }
  });

  app.post('/api/stores/:storeId/sik/actions/:actionId/confirm', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, actionId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(actionId)) {
      throw new ApiError(400, 'validation_error', 'Mã đề xuất không hợp lệ.');
    }

    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      const locked = await client.query(
        `SELECT * FROM sik_pending_actions WHERE store_id = $1 AND id = $2 FOR UPDATE`,
        [storeId, actionId]
      );
      if (!locked.rowCount) throw new ApiError(404, 'action_not_found', 'Không tìm thấy đề xuất thao tác.');
      const row = locked.rows[0];

      if (row.status === 'confirmed') {
        return {
          alreadyConfirmed: true,
          action: {
            id: row.id,
            status: row.status,
            resultSummary: row.result_summary,
            undoDeadlineAt: row.undo_deadline_at,
          },
        };
      }
      if (row.status !== 'pending') {
        throw new ApiError(409, 'action_state_conflict', 'Đề xuất này đã được xử lý hoặc đã hủy.');
      }
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        await client.query(`UPDATE sik_pending_actions SET status = 'expired' WHERE store_id = $1 AND id = $2`, [storeId, actionId]);
        throw new ApiError(409, 'action_expired', 'Đề xuất đã hết hạn 10 phút. Vui lòng tạo lệnh mới.');
      }

      const applied = await applyConfirmedAction(client, {
        storeId,
        userId: auth.userId,
        membership,
        row,
      });

      const upd = await client.query(
        `UPDATE sik_pending_actions
         SET status = 'confirmed',
             before_snapshot = $3::jsonb,
             after_snapshot = $4::jsonb,
             entity_type = $5,
             entity_id = $6,
             result_summary = $7,
             confirmed_by = $8,
             confirmed_at = now(),
             undo_deadline_at = now() + interval '10 minutes'
         WHERE store_id = $1 AND id = $2
         RETURNING id, status, result_summary, confirmed_at, undo_deadline_at`,
        [
          storeId, actionId,
          JSON.stringify(applied.beforeSnapshot),
          JSON.stringify(applied.afterSnapshot),
          applied.entityType,
          applied.entityId,
          applied.resultSummary.slice(0, 500),
          auth.userId,
        ]
      );

      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
         VALUES ($1, $2, 'sik_action.confirmed', $3, $4, $5, $6::jsonb)`,
        [
          storeId,
          auth.userId,
          applied.entityType || 'sik_pending_action',
          applied.entityId || row.id,
          applied.resultSummary,
          JSON.stringify({
            pendingActionId: row.id,
            actionType: row.action_type,
            before: applied.beforeSnapshot,
            after: applied.afterSnapshot,
          }),
        ]
      );

      return {
        alreadyConfirmed: false,
        action: {
          id: upd.rows[0].id,
          status: upd.rows[0].status,
          resultSummary: upd.rows[0].result_summary,
          confirmedAt: upd.rows[0].confirmed_at,
          undoDeadlineAt: upd.rows[0].undo_deadline_at,
        },
      };
    });
  });

  app.post('/api/stores/:storeId/sik/actions/:actionId/undo', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, actionId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(actionId)) {
      throw new ApiError(400, 'validation_error', 'Mã đề xuất không hợp lệ.');
    }

    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      const locked = await client.query(
        `SELECT * FROM sik_pending_actions WHERE store_id = $1 AND id = $2 FOR UPDATE`,
        [storeId, actionId]
      );
      if (!locked.rowCount) throw new ApiError(404, 'action_not_found', 'Không tìm thấy thao tác.');
      const row = locked.rows[0];

      if (row.status === 'undone') {
        return {
          alreadyUndone: true,
          action: { id: row.id, status: row.status, resultSummary: row.result_summary, undoneAt: row.undone_at },
        };
      }
      if (row.status !== 'confirmed') {
        throw new ApiError(409, 'action_state_conflict', 'Chỉ có thể hoàn tác thao tác đã xác nhận.');
      }
      if (!row.undo_deadline_at || new Date(row.undo_deadline_at).getTime() <= Date.now()) {
        throw new ApiError(409, 'undo_window_expired', 'Đã hết thời gian hoàn tác 10 phút.');
      }

      const undoSummary = await reverseConfirmedAction(client, {
        storeId,
        userId: auth.userId,
        membership,
        row,
      });

      const upd = await client.query(
        `UPDATE sik_pending_actions
         SET status = 'undone', result_summary = $3, undone_by = $4, undone_at = now()
         WHERE store_id = $1 AND id = $2
         RETURNING id, status, result_summary, undone_at`,
        [storeId, actionId, undoSummary.slice(0, 500), auth.userId]
      );

      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
         VALUES ($1, $2, 'sik_action.undone', $3, $4, $5, $6::jsonb)`,
        [
          storeId,
          auth.userId,
          row.entity_type || 'sik_pending_action',
          row.entity_id || row.id,
          undoSummary,
          JSON.stringify({ pendingActionId: row.id, actionType: row.action_type }),
        ]
      );

      return {
        alreadyUndone: false,
        action: {
          id: upd.rows[0].id,
          status: upd.rows[0].status,
          resultSummary: upd.rows[0].result_summary,
          undoneAt: upd.rows[0].undone_at,
        },
      };
    });
  });

  app.post('/api/stores/:storeId/sik/actions/:actionId/cancel', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, actionId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(actionId)) {
      throw new ApiError(400, 'validation_error', 'Mã đề xuất không hợp lệ.');
    }

    return withStore(pool, auth.userId, storeId, async (client) => {
      const locked = await client.query(
        `SELECT id, status FROM sik_pending_actions WHERE store_id = $1 AND id = $2 FOR UPDATE`,
        [storeId, actionId]
      );
      if (!locked.rowCount) throw new ApiError(404, 'action_not_found', 'Không tìm thấy đề xuất.');
      if (locked.rows[0].status === 'cancelled') return { ok: true, id: actionId, status: 'cancelled' };
      if (locked.rows[0].status !== 'pending') {
        throw new ApiError(409, 'action_state_conflict', 'Chỉ có thể hủy đề xuất đang chờ.');
      }
      await client.query(
        `UPDATE sik_pending_actions SET status = 'cancelled' WHERE store_id = $1 AND id = $2`,
        [storeId, actionId]
      );
      return { ok: true, id: actionId, status: 'cancelled' };
    });
  });
}

module.exports = {
  MAX_TOOL_ROUNDS,
  SIK_TOOL_DEFINITIONS,
  registerSikRoutes,
  runZeroCostPreFilter,
};
