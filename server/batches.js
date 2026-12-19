'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { ApiError, authenticate, requireCsrf } = require('./auth');
const { requireKey, reserveIdempotency, saveResponse } = require('./stock-request');
const { UUID_PATTERN, withStore } = require('./db');
const { hasPermission, requirePermission } = require('./rbac');
const { allowedWarehouseIds, findAccessibleWarehouse } = require('./warehouse-access');

const batchPostingErrors = new Map([
  ['SLB01', ['batch_unavailable', 'Lô đã chọn không đủ hàng, hết hạn hoặc bị cách ly. Hãy chọn lại lô.']],
  ['SLB02', ['batch_balance_mismatch', 'Số lượng theo lô lệch với tồn kho. Hãy kiểm tra lại lô.']],
  ['SLB03', ['batch_choice_required', 'Có nhiều lô. Cần xác định lô trước khi giảm tồn.']],
  ['SLB04', ['insufficient_batch_stock', 'Không đủ hàng trong các lô còn hạn và được phép xuất. Kiểm tra mục Lô & Hạn dùng.']],
  ['SLB05', ['batch_expiry_conflict', 'Mã lô đã có hạn dùng khác. Hãy kiểm tra mã lô.']],
]);

function toMilli(qtyText) {
  const match = /^(\d{1,11})(?:\.(\d{1,3}))?$/.exec(String(qtyText ?? '0').trim());
  if (!match) return 0n;
  return BigInt(match[1]) * 1000n + BigInt((match[2] || '').padEnd(3, '0'));
}

function milliToText(milli) {
  const safe = milli < 0n ? 0n : milli;
  const whole = safe / 1000n;
  const frac = String(safe % 1000n).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function normalizeExpiryDate(value) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new ApiError(400, 'validation_error', 'Hạn sử dụng phải có định dạng YYYY-MM-DD.');
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new ApiError(400, 'validation_error', 'Hạn sử dụng không hợp lệ.');
  }
  return text;
}

async function receiveBatchStock(client, {
  storeId,
  productId,
  warehouseId,
  batchCode,
  expiryDate = null,
  quantityText = '0',
  costVnd = null,
  note = '',
  actorUserId = null,
}) {
  const code = String(batchCode || '').trim();
  if (!code || code.length > 80) {
    throw new ApiError(400, 'validation_error', 'Mã lô hàng cần từ 1 đến 80 ký tự.');
  }
  const cleanExpiry = normalizeExpiryDate(expiryDate);
  const res = await client.query(
    `INSERT INTO product_batches (store_id, product_id, warehouse_id, batch_code, expiry_date, quantity, cost_vnd, note, created_by)
     VALUES ($1, $2, $3, $4, $5::date, $6::numeric, $7, $8, $9)
     ON CONFLICT (store_id, product_id, warehouse_id, lower(batch_code))
     DO UPDATE SET
       quantity = product_batches.quantity + EXCLUDED.quantity,
       cost_vnd = COALESCE(EXCLUDED.cost_vnd, product_batches.cost_vnd),
       note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE product_batches.note END,
       updated_at = now()
     WHERE EXCLUDED.expiry_date IS NULL OR product_batches.expiry_date IS NOT DISTINCT FROM EXCLUDED.expiry_date
     RETURNING id, batch_code, expiry_date::text AS expiry_date, quantity::text AS quantity, cost_vnd::text AS cost_vnd, received_at`,
    [storeId, productId, warehouseId, code, cleanExpiry, quantityText, costVnd, String(note || '').trim().slice(0, 300), actorUserId]
  );
  if (!res.rowCount) throw new ApiError(409, ...batchPostingErrors.get('SLB05'));
  return res.rows[0];
}

function registerBatchRoutes(app, { pool, env }) {
  app.get('/api/stores/:storeId/batches', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const productId = typeof request.query?.productId === 'string' && request.query.productId ? request.query.productId : null;
    const warehouseId = typeof request.query?.warehouseId === 'string' && request.query.warehouseId ? request.query.warehouseId : null;
    const includeEmpty = request.query?.includeEmpty === 'true';
    const sellableOnly = request.query?.sellableOnly === 'true';
    const expiringDaysRaw = request.query?.expiringDays;
    let expiringDays = null;
    if (expiringDaysRaw !== undefined && expiringDaysRaw !== '') {
      if (!/^\d{1,3}$/.test(String(expiringDaysRaw))) throw new ApiError(400, 'validation_error', 'Số ngày lọc hạn sử dụng không hợp lệ.');
      expiringDays = Number(expiringDaysRaw);
    }
    if (productId && !UUID_PATTERN.test(productId)) throw new ApiError(400, 'validation_error', 'Sản phẩm không hợp lệ.');
    if (warehouseId && !UUID_PATTERN.test(warehouseId)) throw new ApiError(400, 'validation_error', 'Kho không hợp lệ.');

    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      const canViewCost = hasPermission(membership, 'view_cost_price');
      if (warehouseId && !await findAccessibleWarehouse(client, storeId, membership, warehouseId)) {
        throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho đang hoạt động.');
      }
      const warehouseIds = allowedWarehouseIds(membership);
      const rowsRes = await client.query(
        `SELECT b.id, b.product_id, p.name AS product_name, p.sku, p.unit, p.image_version, p.image_content_type,
                b.warehouse_id, w.name AS warehouse_name, b.batch_code, b.expiry_date::text AS expiry_date,
                b.quantity::text AS quantity, b.quarantined, i.version::text AS inventory_version,
                CASE WHEN $1::boolean THEN b.cost_vnd::text ELSE NULL END AS cost_vnd,
                b.received_at, b.note,
                CASE
                  WHEN b.expiry_date IS NULL THEN NULL
                  ELSE (b.expiry_date - (now() AT TIME ZONE s.timezone)::date)::int
                END AS days_until_expiry
         FROM product_batches b
         JOIN products p ON p.store_id = b.store_id AND p.id = b.product_id
         JOIN warehouses w ON w.store_id = b.store_id AND w.id = b.warehouse_id
         JOIN inventory_balances i ON i.store_id = b.store_id AND i.product_id = b.product_id AND i.warehouse_id = b.warehouse_id
         JOIN stores s ON s.id = b.store_id
         WHERE b.store_id = $2
           AND ($3::uuid IS NULL OR b.product_id = $3)
           AND ($4::uuid IS NULL OR b.warehouse_id = $4)
           AND ($5::uuid[] IS NULL OR b.warehouse_id = ANY($5))
           AND ($6::boolean OR b.quantity > 0)
           AND (NOT $8::boolean OR (b.quantity > 0 AND NOT b.quarantined AND p.batch_tracked
             AND (b.expiry_date IS NULL OR b.expiry_date >= (now() AT TIME ZONE s.timezone)::date)))
           AND ($7::int IS NULL OR (b.expiry_date IS NOT NULL AND b.expiry_date <= ((now() AT TIME ZONE s.timezone)::date + $7::int)))
         ORDER BY b.expiry_date ASC NULLS LAST, b.received_at ASC, b.id ASC
         LIMIT 300`,
        [canViewCost, storeId, productId, warehouseId, warehouseIds, includeEmpty, expiringDays, sellableOnly]
      );

      const summaryRes = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE b.quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date < (now() AT TIME ZONE s.timezone)::date)::int AS expired_count,
           COUNT(*) FILTER (WHERE b.quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= (now() AT TIME ZONE s.timezone)::date AND b.expiry_date <= (now() AT TIME ZONE s.timezone)::date + 7)::int AS expiring_7_count,
           COUNT(*) FILTER (WHERE b.quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= (now() AT TIME ZONE s.timezone)::date AND b.expiry_date <= (now() AT TIME ZONE s.timezone)::date + 30)::int AS expiring_30_count
         FROM product_batches b
         JOIN stores s ON s.id = b.store_id
         WHERE b.store_id = $1 AND ($2::uuid[] IS NULL OR b.warehouse_id = ANY($2))
           AND ($3::uuid IS NULL OR b.product_id = $3) AND ($4::uuid IS NULL OR b.warehouse_id = $4)`,
        [storeId, warehouseIds, productId, warehouseId]
      );

      const unassigned = sellableOnly || expiringDays !== null || !hasPermission(membership, 'edit_products') ? [] : (await client.query(
        `SELECT i.product_id, i.warehouse_id, w.name AS warehouse_name, p.name AS product_name, p.unit,
                (i.on_hand - coalesce(sum(b.quantity), 0))::text AS quantity
         FROM inventory_balances i
         JOIN products p ON p.store_id = i.store_id AND p.id = i.product_id AND p.batch_tracked AND p.status = 'active'
         JOIN warehouses w ON w.store_id = i.store_id AND w.id = i.warehouse_id
         LEFT JOIN product_batches b ON b.store_id = i.store_id AND b.product_id = i.product_id AND b.warehouse_id = i.warehouse_id
         WHERE i.store_id = $1 AND ($2::uuid[] IS NULL OR i.warehouse_id = ANY($2))
           AND ($3::uuid IS NULL OR i.product_id = $3) AND ($4::uuid IS NULL OR i.warehouse_id = $4)
         GROUP BY i.product_id, i.warehouse_id, i.on_hand, w.name, p.name, p.unit
         HAVING i.on_hand <> coalesce(sum(b.quantity), 0)
         ORDER BY p.name, i.product_id, i.warehouse_id LIMIT 300`,
        [storeId, warehouseIds, productId, warehouseId]
      )).rows;
      return {
        unassigned,
        batches: rowsRes.rows,
        summary: summaryRes.rows[0] || { expired_count: 0, expiring_7_count: 0, expiring_30_count: 0 },
      };
    });
  });

  // A new client must get a 404 on a rolled-back server, never an extra receipt
  // from an older endpoint that ignored the assignment mode and request key.
  app.post('/api/stores/:storeId/products/:productId/batches', (request, reply) => writeBatch(request, reply, true));
  app.post('/api/stores/:storeId/products/:productId/batch-operations', (request, reply) => writeBatch(request, reply, false));
  async function writeBatch(request, reply, legacy) {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, productId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(productId)) {
      throw new ApiError(400, 'validation_error', 'Cửa hàng hoặc sản phẩm không hợp lệ.');
    }
    const body = request.body || {};
    const mode = body.mode ?? (legacy ? 'receive' : null);
    if (legacy && mode !== 'receive') throw new ApiError(400, 'validation_error', 'Hãy cập nhật ứng dụng để gán lô.');
    if (!['receive', 'assign'].includes(mode)) throw new ApiError(400, 'validation_error', 'Chọn nhập mới hoặc gán lô.');
    const warehouseId = typeof body.warehouseId === 'string' && body.warehouseId ? body.warehouseId : null;
    if (body.warehouseId != null && body.warehouseId !== '' && !UUID_PATTERN.test(warehouseId || '')) {
      throw new ApiError(400, 'validation_error', 'Kho không hợp lệ.');
    }
    const batchCode = typeof body.batchCode === 'string' ? body.batchCode.trim() : '';
    const expiryDate = normalizeExpiryDate(body.expiryDate);
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    const rawQty = body.quantity === undefined || body.quantity === null || body.quantity === '' ? '0' : String(body.quantity).trim();
    if (!/^(\d{1,11})(?:\.(\d{1,3}))?$/.test(rawQty)) {
      throw new ApiError(400, 'validation_error', 'Số lượng nhập lô không hợp lệ.');
    }
    const qtyMilli = toMilli(rawQty);
    if (mode === 'assign' && !qtyMilli) throw new ApiError(400, 'validation_error', 'Số lượng gán lô phải lớn hơn 0.');
    let costVnd = null;
    if (body.costVnd !== undefined && body.costVnd !== null && body.costVnd !== '') {
      const c = Number(body.costVnd);
      if (!Number.isSafeInteger(c) || c < 0) throw new ApiError(400, 'validation_error', 'Giá vốn lô không hợp lệ.');
      costVnd = c;
    }

    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      requirePermission(membership, 'edit_products', 'Tài khoản này không có quyền nhập lô hàng.');
      const canViewCost = hasPermission(membership, 'view_cost_price');
      if (costVnd !== null) requirePermission(membership, 'view_cost_price', 'Tài khoản này không có quyền ghi giá vốn lô hàng.');
      const targetWh = await findAccessibleWarehouse(client, storeId, membership, warehouseId, { lock: true });
      if (!targetWh) throw new ApiError(404, 'warehouse_not_found', 'Không tìm thấy kho đang hoạt động.');
      if (legacy && !request.headers['idempotency-key']) {
        throw new ApiError(409, 'client_update_required', 'Hãy tải lại trang hoặc cập nhật ứng dụng để nhập lô an toàn.');
      }
      const key = requireKey(request);
      const digest = createHash('sha256').update(JSON.stringify({
        action: 'product_batch', mode, productId, warehouseId: targetWh.id, batchCode, expiryDate, rawQty, costVnd, note,
      })).digest();
      const replay = await reserveIdempotency(client, storeId, auth.userId, key, digest);
      if (replay) {
        reply.header('idempotent-replayed', 'true');
        return canViewCost ? replay.body : { ...replay.body, batch: { ...replay.body.batch, cost_vnd: null } };
      }

      const prodRes = await client.query(
        `SELECT id, name, inventory_tracked, serial_tracked, batch_tracked FROM products WHERE store_id = $1 AND id = $2 AND status = 'active' FOR UPDATE`,
        [storeId, productId]
      );
      if (!prodRes.rowCount) throw new ApiError(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
      const product = prodRes.rows[0];
      if (product.serial_tracked && qtyMilli > 0n && mode === 'receive') {
        throw new ApiError(409, 'serial_tracked_product', 'Nhập mã riêng của từng sản phẩm trước, sau đó gán lô.');
      }
      if (!product.inventory_tracked) throw new ApiError(409, 'inventory_disabled', 'Bật theo dõi tồn kho trước khi nhập lô.');
      if (!product.batch_tracked) {
        await client.query(`UPDATE products SET batch_tracked = true, version = version + 1, updated_at = now() WHERE store_id = $1 AND id = $2`, [storeId, productId]);
      }

      const scope = [storeId, productId, targetWh.id];
      const balance = await client.query(
        `SELECT on_hand::text FROM inventory_balances WHERE store_id=$1 AND product_id=$2 AND warehouse_id=$3 FOR UPDATE`, scope
      );
      const lots = await client.query(
        `SELECT coalesce(sum(quantity),0)::text AS total FROM product_batches WHERE store_id=$1 AND product_id=$2 AND warehouse_id=$3`, scope
      );
      const remainder = toMilli(balance.rows[0]?.on_hand) - toMilli(lots.rows[0].total);
      if (remainder < 0n) throw new ApiError(409, ...batchPostingErrors.get('SLB02'));
      if (mode === 'assign' && qtyMilli > remainder) {
        throw new ApiError(409, 'batch_assignment_exceeds_stock', `Chỉ còn ${milliToText(remainder)} chưa gán lô. Hãy kiểm tra lại.`);
      }
      const finalCode = batchCode || `LO-${randomUUID().slice(0, 12).toUpperCase()}`;
      const batch = await receiveBatchStock(client, {
        storeId,
        productId,
        warehouseId: targetWh.id,
        batchCode: finalCode,
        expiryDate,
        quantityText: rawQty,
        costVnd,
        note,
        actorUserId: auth.userId,
      });

      if (mode === 'assign') {
        await client.query(
          `UPDATE inventory_balances SET version=version+1, updated_at=now() WHERE store_id=$1 AND product_id=$2 AND warehouse_id=$3`, scope
        );
        await client.query(
          `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
           VALUES ($1,$2,'batch_assigned','product_batch',$3,$4,$5::jsonb)`,
          [storeId, auth.userId, batch.id, note, JSON.stringify({ productId, warehouseId: targetWh.id, quantity: rawQty, batchCode: finalCode })]
        );
      } else if (qtyMilli > 0n) {
        await client.query(
          `INSERT INTO inventory_balances (store_id, product_id, warehouse_id, on_hand, reserved)
           VALUES ($1, $2, $3, $4::numeric, 0)
           ON CONFLICT (store_id, product_id, warehouse_id)
           DO UPDATE SET on_hand = inventory_balances.on_hand + EXCLUDED.on_hand, version = inventory_balances.version + 1, updated_at = now()`,
          [storeId, productId, targetWh.id, rawQty]
        );
        const balRes = await client.query(
          `SELECT on_hand::text AS on_hand FROM inventory_balances WHERE store_id = $1 AND product_id = $2 AND warehouse_id = $3`,
          [storeId, productId, targetWh.id]
        );
        await client.query(
          `INSERT INTO inventory_movements (store_id, warehouse_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id)
           VALUES ($1, $2, $3, 'adjustment', $4::numeric, $5::numeric, $6, 'batch', $7, $8)`,
          [storeId, targetWh.id, productId, rawQty, balRes.rows[0]?.on_hand || rawQty, `Nhập lô ${finalCode}${expiryDate ? ` (HSD ${expiryDate})` : ''}`, batch.id, auth.userId]
        );
      }

      const result = { mode, batch: canViewCost ? batch : { ...batch, cost_vnd: null } };
      await saveResponse(client, storeId, auth.userId, key, 200, result);
      return result;
    });
  }

  app.delete('/api/stores/:storeId/batches/:batchId', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId, batchId } = request.params;
    if (!UUID_PATTERN.test(storeId) || !UUID_PATTERN.test(batchId)) {
      throw new ApiError(400, 'validation_error', 'Yêu cầu không hợp lệ.');
    }
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      requirePermission(membership, 'edit_products', 'Tài khoản này không có quyền xóa lô hàng.');
      const res = await client.query(
        `DELETE FROM product_batches
         WHERE store_id = $1 AND id = $2 AND quantity = 0
           AND ($3::uuid[] IS NULL OR warehouse_id = ANY($3))
         RETURNING id`,
        [storeId, batchId, allowedWarehouseIds(membership)]
      );
      if (!res.rowCount) {
        throw new ApiError(409, 'batch_not_empty', 'Chỉ có thể xóa lô hàng đã hết tồn (SL = 0).');
      }
      return { deleted: true };
    });
  });
}

module.exports = { registerBatchRoutes, receiveBatchStock, batchPostingErrors };
