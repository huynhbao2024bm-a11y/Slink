'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { authenticate, requireCsrf, ApiError } = require('./auth');
const { UUID_PATTERN, withStore } = require('./db');
const { canAccessWarehouse } = require('./warehouse-access');
const { lockLodging } = require('./lodging-night-close');
const { insertCashMovement } = require('./cashbook-ledger');
const { lockActiveCashSession } = require('./cash-register');
const { assertPeriodOpen } = require('./finance-period-lock');

const ROOT = '/api/stores/:storeId/ops';
const roles = new Set(['owner', 'manager', 'cashier']);
const managers = new Set(['owner', 'manager']);
const einvoiceRoles = new Set(['owner', 'manager', 'accountant']);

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
    [s, u, 'ops22.' + act, kind, rid, reason]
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

function escXml(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function registerOpsWave22Routes(app, { pool, env }) {
  function add(method, suffix, handle, managerOnly = false) {
    app.route({
      method,
      url: ROOT + suffix,
      handler: async (req, res) => {
        const user = await authenticate(pool, req);
        res.header('cache-control', 'no-store');
        if (method !== 'GET') requireCsrf(req, env);
        const s = id(req.params.storeId);
        const out = await withStore(pool, user.userId, s, (c, m) => {
          const allowed = roles.has(m.role) || (managerOnly === 'einvoice' && einvoiceRoles.has(m.role));
          if (!allowed) fail(403, 'forbidden', 'Không có quyền truy cập.');
          if (managerOnly === true && !managers.has(m.role)) fail(403, 'forbidden', 'Chỉ quản lý/chủ cửa hàng được thao tác.');
          return handle(c, s, user.userId, req, m);
        });
        if (out.replayed) res.header('idempotent-replayed', 'true');
        return res.code(out.code || 200).send(out.data);
      }
    });
  }

  // Cụm 49 (TT-21): Retail Holds & Garment Alterations with stock reserve + cashbook deposit
  add('GET', '/holds', async (c, s) => {
    const holds = (await c.query(
      `SELECT h.id, h.customer_id, h.warehouse_id, h.product_id, p.name AS product_name, h.quantity, h.hold_kind,
              h.deposit_vnd::text, h.deposit_method, h.status, h.due_at, h.notes, h.created_at
       FROM retail_holds_alterations h JOIN products p ON p.store_id=h.store_id AND p.id=h.product_id
       WHERE h.store_id=$1 ORDER BY h.created_at DESC LIMIT 100`,
      [s]
    )).rows;
    return { data: { holds } };
  });

  add('POST', '/holds', async (c, s, u, req, m) => {
    const b = req.body || {};
    const warehouseId = id(b.warehouseId), productId = id(b.productId);
    if (!canAccessWarehouse(m, warehouseId)) fail(403, 'warehouse_forbidden', 'Bạn không có quyền thao tác trên kho này.');
    const customerId = b.customerId ? id(b.customerId) : null;
    const qty = intRange(b.quantity ?? 1, 1, 10000, 'Số lượng giữ');
    const holdKind = b.holdKind === 'alteration' ? 'alteration' : 'hold';
    const depositVnd = vnd(b.depositVnd ?? 0, 'Tiền cọc');
    const method = b.depositMethod === 'bank_transfer' ? 'bank_transfer' : 'cash';
    const notes = txt(b.notes || '', 0, 240, 'Ghi chú giữ/sửa đồ');

    const idem = await claimIdempotency(c, s, u, req, {
      warehouseId, productId, customerId, qty, holdKind, depositVnd, method, notes, dueAt: b.dueAt || null,
    });
    if (idem.replayed) return idem;
    if (BigInt(depositVnd) > 0n) await assertPeriodOpen(c, s);

    const whRes = await c.query(`SELECT id, status FROM warehouses WHERE store_id=$1 AND id=$2 FOR SHARE`, [s, warehouseId]);
    if (!whRes.rowCount || whRes.rows[0].status !== 'active') fail(409, 'warehouse_inactive', 'Kho không tồn tại hoặc đã ngừng hoạt động.');
    const prodRes = await c.query(
      `SELECT id, status, inventory_tracked, serial_tracked FROM products WHERE store_id=$1 AND id=$2 FOR SHARE`,
      [s, productId]
    );
    if (!prodRes.rowCount) fail(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
    if (prodRes.rows[0].status !== 'active') fail(409, 'product_inactive', 'Sản phẩm đã ngừng kinh doanh.');
    if (!prodRes.rows[0].inventory_tracked || prodRes.rows[0].serial_tracked) {
      fail(409, 'unsupported_product', 'Sản phẩm không theo dõi tồn kho hoặc quản lý bằng serial.');
    }

    const resv = await c.query(
      `UPDATE inventory_balances SET reserved=reserved+$4::numeric, version=version+1, updated_at=now()
       WHERE store_id=$1 AND warehouse_id=$2 AND product_id=$3 AND on_hand - reserved >= $4::numeric
       RETURNING product_id`,
      [s, warehouseId, productId, qty]
    );
    if (!resv.rowCount) fail(409, 'insufficient_stock', 'Tồn kho khả dụng không đủ để giữ hàng.');

    const holdId = randomUUID();
    let cmId = null;
    if (BigInt(depositVnd) > 0n) {
      const cashSessionId = method === 'cash' ? await lockActiveCashSession(c, s) : null;
      const inserted = await insertCashMovement(c, {
        storeId: s,
        direction: 'in',
        category: 'Cọc giữ hàng / sửa đồ',
        amountVnd: depositVnd,
        method,
        sourceType: 'retail_hold',
        sourceId: holdId,
        note: notes || holdKind,
        actorUserId: u,
        cashSessionId,
        counterpartyKind: customerId ? 'customer' : null,
        counterpartyId: customerId || null,
      });
      cmId = inserted.id;
    }

    const q = await c.query(
      `INSERT INTO retail_holds_alterations(id, store_id, customer_id, warehouse_id, product_id, quantity, hold_kind, deposit_vnd, deposit_method, cash_movement_id, due_at, notes)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8::bigint,$9,$10,$11::timestamptz,$12)
       RETURNING id, hold_kind, quantity, deposit_vnd::text, status, notes`,
      [holdId, s, customerId, warehouseId, productId, qty, holdKind, depositVnd, method, cmId, b.dueAt || null, notes]
    );
    await audit(c, s, u, 'hold_created', 'retail_hold', q.rows[0].id, holdKind);
    const data = { hold: q.rows[0] };
    await saveIdempotency(c, s, u, idem.key, 201, data);
    return { code: 201, data };
  });

  add('POST', '/holds/:id/status', async (c, s, u, req, m) => {
    const hid = id(req.params.id), next = req.body?.status;
    if (!['completed', 'cancelled'].includes(next)) bad('Trạng thái giữ/sửa đồ không hợp lệ.');
    const idem = await claimIdempotency(c, s, u, req, { hid, next });
    if (idem.replayed) return idem;

    const cur = await c.query('SELECT * FROM retail_holds_alterations WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, hid]);
    if (!cur.rowCount) fail(404, 'hold_not_found', 'Không tìm thấy phiếu giữ hàng.');
    const row = cur.rows[0];
    if (!canAccessWarehouse(m, row.warehouse_id)) fail(403, 'warehouse_forbidden', 'Bạn không có quyền thao tác trên kho này.');
    if (row.status !== 'open') fail(409, 'hold_closed', 'Phiếu giữ hàng đã kết thúc.');
    await c.query(
      `UPDATE inventory_balances SET reserved=GREATEST(0, reserved-$4::numeric), version=version+1, updated_at=now()
       WHERE store_id=$1 AND warehouse_id=$2 AND product_id=$3`,
      [s, row.warehouse_id, row.product_id, row.quantity]
    );
    if (next === 'cancelled' && BigInt(row.deposit_vnd || 0) > 0n) {
      await assertPeriodOpen(c, s);
      const depMethod = row.deposit_method === 'bank_transfer' ? 'bank_transfer' : 'cash';
      const cashSessionId = depMethod === 'cash'
        ? await lockActiveCashSession(c, s, { cashOutVnd: BigInt(row.deposit_vnd) })
        : null;
      await insertCashMovement(c, {
        storeId: s,
        direction: 'out',
        category: 'Hoàn cọc giữ hàng / sửa đồ',
        amountVnd: row.deposit_vnd,
        method: depMethod,
        sourceType: 'retail_hold_cancel',
        sourceId: row.id,
        movementKind: 'reversal',
        reversesMovementId: row.cash_movement_id || null,
        note: `Hoàn cọc hủy phiếu giữ hàng`,
        actorUserId: u,
        cashSessionId,
        counterpartyKind: row.customer_id ? 'customer' : null,
        counterpartyId: row.customer_id || null,
      });
    }
    const upd = await c.query('UPDATE retail_holds_alterations SET status=$3 WHERE store_id=$1 AND id=$2 RETURNING id, status', [s, hid, next]);
    await audit(c, s, u, 'hold_' + next, 'retail_hold', hid);
    const data = { hold: upd.rows[0] };
    await saveIdempotency(c, s, u, idem.key, 200, data);
    return { data };
  });

  // Cụm 66 (HH-19, HH-22): Duplicate detection, rename SKU, and merge products atomically
  add('GET', '/products/duplicates', async (c, s) => {
    const byName = (await c.query(
      `SELECT lower(trim(name)) AS norm_name, COUNT(*)::int AS count, json_agg(json_build_object('id', id, 'sku', sku, 'name', name)) AS items
       FROM products WHERE store_id=$1 AND status='active' GROUP BY lower(trim(name)) HAVING COUNT(*) > 1`,
      [s]
    )).rows;
    return { data: { duplicateNameGroups: byName } };
  });

  add('POST', '/products/:id/rename-sku', async (c, s, u, req) => {
    const pid = id(req.params.id), newSku = txt(req.body?.sku, 1, 64, 'Mã SKU mới').toUpperCase();
    const newSkuNorm = newSku.toLocaleLowerCase('vi');
    const dup = await c.query('SELECT 1 FROM products WHERE store_id=$1 AND (sku_normalized=$2 OR upper(sku)=$3) AND id<>$4', [s, newSkuNorm, newSku, pid]);
    if (dup.rowCount) fail(409, 'sku_exists', 'Mã SKU mới đã tồn tại.');
    const q = await c.query(
      `UPDATE products SET sku=$3, sku_normalized=$4, version=version+1, updated_at=now() WHERE store_id=$1 AND id=$2 RETURNING id, sku, name, version`,
      [s, pid, newSku, newSkuNorm]
    );
    if (!q.rowCount) fail(404, 'product_not_found', 'Không tìm thấy sản phẩm.');
    await audit(c, s, u, 'sku_renamed', 'product', pid, newSku);
    return { data: { product: q.rows[0] } };
  }, true);

  add('POST', '/products/merge', async (c, s, u, req, m) => {
    if (m.role !== 'owner') fail(403, 'forbidden', 'Chỉ chủ cửa hàng được hợp nhất sản phẩm.');
    const sourceId = id(req.body?.sourceProductId), targetId = id(req.body?.targetProductId);
    if (sourceId === targetId) bad('Cần chọn 2 sản phẩm khác nhau để hợp nhất.');
    const prods = (await c.query(
      `SELECT id, sku, name, status, serial_tracked, batch_tracked FROM products WHERE store_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
      [s, [sourceId, targetId]]
    )).rows;
    if (prods.length !== 2) fail(404, 'product_not_found', 'Không tìm thấy đủ 2 sản phẩm.');
    if (prods.some(p => p.status !== 'active')) fail(409, 'product_inactive', 'Chỉ hợp nhất được 2 sản phẩm đang hoạt động.');
    if (prods.some(p => p.serial_tracked || p.batch_tracked)) {
      fail(409, 'merge_unsupported_tracking', 'Không hỗ trợ hợp nhất sản phẩm theo dõi serial hoặc lô/hạn sử dụng.');
    }

    const bals = (await c.query(
      `SELECT warehouse_id, on_hand::text, reserved::text FROM inventory_balances WHERE store_id=$1 AND product_id=$2 FOR UPDATE`,
      [s, sourceId]
    )).rows;
    if (bals.some(b => Number(b.reserved) > 0)) fail(409, 'product_has_reserved_stock', 'Sản phẩm nguồn đang có tồn giữ đơn, hãy giải phóng trước khi gộp.');

    for (const b of bals) {
      if (Number(b.on_hand) > 0) {
        const tgtBal = (await c.query(
          `INSERT INTO inventory_balances(store_id, warehouse_id, product_id, on_hand) VALUES($1,$2,$3,$4::numeric)
           ON CONFLICT (store_id, warehouse_id, product_id) DO UPDATE SET on_hand=inventory_balances.on_hand+$4::numeric, version=inventory_balances.version+1, updated_at=now()
           RETURNING on_hand::text`,
          [s, b.warehouse_id, targetId, b.on_hand]
        )).rows[0];
        await c.query('UPDATE inventory_balances SET on_hand=0, version=version+1, updated_at=now() WHERE store_id=$1 AND warehouse_id=$2 AND product_id=$3', [s, b.warehouse_id, sourceId]);
        await c.query(
          `INSERT INTO inventory_movements(store_id, product_id, movement_type, quantity_delta, quantity_after, reason, source_type, source_id, actor_user_id, warehouse_id)
           VALUES($1,$2,'adjustment',-$3::numeric,0,$4,'product_merge',$5,$6,$7),
                 ($1,$8,'adjustment',$3::numeric,$9::numeric,$4,'product_merge',$5,$6,$7)`,
          [s, sourceId, b.on_hand, `Hợp nhất sản phẩm -> ${targetId}`, targetId, u, b.warehouse_id, targetId, tgtBal.on_hand]
        );
      }
    }
    await c.query('UPDATE product_extra_barcodes SET product_id=$3 WHERE store_id=$1 AND product_id=$2', [s, sourceId, targetId]);
    await c.query("UPDATE products SET status='archived', version=version+1, updated_at=now() WHERE store_id=$1 AND id=$2", [s, sourceId]);
    await audit(c, s, u, 'products_merged', 'product', targetId, `Merged ${sourceId}`);
    return { data: { merged: true, sourceProductId: sourceId, targetProductId: targetId } };
  }, true);

  // Cụm 62 (BH-19): Hardware profiles + ESC/POS thermal receipt + drawer kick payload generator
  add('GET', '/hardware/profiles', async (c, s) => {
    const profiles = (await c.query('SELECT id, station_name, printer_type, printer_target, open_drawer_on_cash, scanner_mode FROM pos_hardware_profiles WHERE store_id=$1 ORDER BY station_name', [s])).rows;
    return { data: { profiles } };
  });

  add('POST', '/hardware/profiles', async (c, s, u, req) => {
    const b = req.body || {};
    const stationName = txt(b.stationName, 1, 60, 'Tên quầy');
    const printerType = ['escpos_80mm', 'escpos_58mm', 'browser_print'].includes(b.printerType) ? b.printerType : 'escpos_80mm';
    const printerTarget = txt(b.printerTarget || 'USB001', 1, 80, 'Cổng/IP máy in');
    const scannerMode = b.scannerMode === 'camera' ? 'camera' : 'hid_keyboard';
    const q = await c.query(
      `INSERT INTO pos_hardware_profiles(store_id, station_name, printer_type, printer_target, open_drawer_on_cash, scanner_mode)
       VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT (store_id, station_name) DO UPDATE
       SET printer_type=$3, printer_target=$4, open_drawer_on_cash=$5, scanner_mode=$6, updated_at=now()
       RETURNING id, station_name, printer_type, printer_target, open_drawer_on_cash, scanner_mode`,
      [s, stationName, printerType, printerTarget, b.openDrawerOnCash !== false, scannerMode]
    );
    await audit(c, s, u, 'hardware_profile_saved', 'pos_hardware_profile', q.rows[0].id, stationName);
    return { code: 201, data: { profile: q.rows[0] } };
  }, true);

  add('POST', '/hardware/escpos-receipt', async (c, s, u, req) => {
    const oid = id(req.body?.orderId), openDrawer = req.body?.openDrawer !== false;
    const ord = await c.query('SELECT id, order_number, total_vnd::text, occurred_at FROM orders WHERE store_id=$1 AND id=$2', [s, oid]);
    if (!ord.rowCount) fail(404, 'order_not_found', 'Không tìm thấy đơn hàng.');
    const lines = (await c.query('SELECT product_name_snapshot, quantity::text, unit_price_vnd::text FROM order_lines WHERE store_id=$1 AND order_id=$2', [s, oid])).rows;
    const textReceipt = [
      `SLINK HOA DON ${ord.rows[0].order_number}`,
      ...lines.map(l => `${l.product_name_snapshot} x ${l.quantity} = ${l.unit_price_vnd}d`),
      `TONG CONG: ${ord.rows[0].total_vnd} VND`
    ].join('\n');
    const drawerBytes = openDrawer ? Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]) : Buffer.alloc(0);
    const escposBuf = Buffer.concat([Buffer.from([0x1b, 0x40]), Buffer.from(textReceipt + '\n\n\n', 'utf8'), Buffer.from([0x1d, 0x56, 0x00]), drawerBytes]);
    return { data: { orderNumber: ord.rows[0].order_number, drawerKickIncluded: openDrawer, textReceipt, escposBase64: escposBuf.toString('base64') } };
  });

  // Cụm 71 (BH-05, BH-06): Bank credit auto-match webhook & Card POS terminal settlement
  add('POST', '/payments/bank-credit-ingest', async (c, s, u, req) => {
    const b = req.body || {};
    const bankTxId = txt(b.bankTxId, 1, 80, 'Mã giao dịch ngân hàng');
    const amountVnd = vnd(b.amountVnd, 'Số tiền báo có', false);
    const content = txt(b.transferContent || '', 0, 240, 'Nội dung chuyển khoản');
    const existing = await c.query('SELECT id, matched_order_id, status FROM bank_credit_webhooks WHERE store_id=$1 AND bank_tx_id=$2', [s, bankTxId]);
    if (existing.rowCount) {
      return { data: { webhook: { ...existing.rows[0], status: 'duplicate' }, matched: Boolean(existing.rows[0].matched_order_id) } };
    }
    const candidates = (await c.query(
      `SELECT o.id, o.order_number, o.total_vnd::text,
              GREATEST(0, o.total_vnd - COALESCE((SELECT SUM(p.amount_vnd) FROM payments p WHERE p.store_id=o.store_id AND p.order_id=o.id AND p.status='succeeded'), 0))::text AS due_vnd
       FROM orders o
       WHERE o.store_id=$1 AND o.total_vnd=$2::bigint AND o.status='completed'
       ORDER BY o.occurred_at DESC LIMIT 20 FOR UPDATE`,
      [s, amountVnd]
    )).rows;
    const normContent = content.toUpperCase();
    const matched = candidates.find(o => BigInt(o.due_vnd) >= BigInt(amountVnd) && normContent.includes(o.order_number.toUpperCase())) || null;
    const status = matched ? 'matched' : 'unmatched';
    const ins = await c.query(
      `INSERT INTO bank_credit_webhooks(store_id, provider, bank_tx_id, amount_vnd, transfer_content, matched_order_id, status)
       VALUES($1,$2,$3,$4::bigint,$5,$6,$7) RETURNING id, bank_tx_id, matched_order_id, status`,
      [s, txt(b.provider || 'vietqr_bank', 1, 40, 'Ngân hàng'), bankTxId, amountVnd, content, matched?.id || null, status]
    );
    if (matched) {
      await assertPeriodOpen(c, s);
      await c.query(
        `INSERT INTO payments(store_id, order_id, method, status, amount_vnd, provider, provider_reference, recorded_by)
         VALUES($1,$2,'bank_qr','succeeded',$3::bigint,'vietqr_bank',$4,$5) ON CONFLICT DO NOTHING`,
        [s, matched.id, amountVnd, bankTxId, u]
      );
      await insertCashMovement(c, {
        storeId: s,
        direction: 'in',
        category: 'Báo có ngân hàng tự ghép',
        amountVnd,
        method: 'bank_qr',
        sourceType: 'bank_webhook',
        sourceId: matched.id,
        note: `${bankTxId}: ${matched.order_number}`,
        actorUserId: u,
      });
    }
    await audit(c, s, u, 'bank_credit_' + status, 'bank_credit_webhook', ins.rows[0].id, bankTxId);
    return { code: 201, data: { webhook: ins.rows[0], matched: Boolean(matched) } };
  });

  add('POST', '/payments/card-terminal', async (c, s, u, req) => {
    const b = req.body || {};
    const orderId = id(b.orderId), terminalId = txt(b.terminalId || 'POS-TERM-01', 1, 40, 'Mã máy POS thẻ');
    const amountVnd = vnd(b.amountVnd, 'Số tiền quẹt thẻ', false);
    const authCode = txt(b.authCode || randomBytes(3).toString('hex').toUpperCase(), 1, 40, 'Mã chuẩn chi');
    const last4 = txt(b.last4 || '4242', 4, 4, '4 số cuối thẻ');
    const cardBrand = txt(b.cardBrand || 'VISA', 1, 20, 'Loại thẻ');

    const idem = await claimIdempotency(c, s, u, req, {
      orderId, terminalId, amountVnd, authCode, last4, cardBrand,
    });
    if (idem.replayed) return idem;
    await assertPeriodOpen(c, s);

    const ord = await c.query(
      `SELECT o.id, o.order_number, o.status,
              GREATEST(0, o.total_vnd - COALESCE((SELECT SUM(p.amount_vnd) FROM payments p WHERE p.store_id=o.store_id AND p.order_id=o.id AND p.status='succeeded'), 0))::text AS due_vnd
       FROM orders o WHERE o.store_id=$1 AND o.id=$2 FOR UPDATE`,
      [s, orderId]
    );
    if (!ord.rowCount) fail(404, 'order_not_found', 'Không tìm thấy đơn hàng.');
    if (ord.rows[0].status === 'voided') fail(409, 'order_voided', 'Không thể thanh toán cho đơn đã hủy.');
    if (BigInt(amountVnd) > BigInt(ord.rows[0].due_vnd)) fail(409, 'overpayment_not_allowed', 'Số tiền quẹt thẻ vượt quá số tiền còn phải thu của đơn hàng.');
    const intent = await c.query(
      `INSERT INTO card_terminal_intents(store_id, order_id, terminal_id, amount_vnd, auth_code, card_brand, last4, status)
       VALUES($1,$2,$3,$4::bigint,$5,$6,$7,'approved')
       RETURNING id, order_id, terminal_id, amount_vnd::text, auth_code, card_brand, last4, status`,
      [s, orderId, terminalId, amountVnd, authCode, cardBrand, last4]
    );
    await c.query(
      `INSERT INTO payments(store_id, order_id, method, status, amount_vnd, provider, provider_reference, recorded_by)
       VALUES($1,$2,'card','succeeded',$3::bigint,$4,$5,$6)`,
      [s, orderId, amountVnd, terminalId, authCode + '-' + intent.rows[0].id.slice(0, 8), u]
    );
    await insertCashMovement(c, {
      storeId: s,
      direction: 'in',
      category: 'Thu tiền bán hàng',
      amountVnd,
      method: 'card',
      sourceType: 'payment',
      sourceId: orderId,
      note: `POS thẻ ${terminalId} (${ord.rows[0].order_number}, auth ${authCode})`,
      actorUserId: u,
    });
    await audit(c, s, u, 'card_terminal_approved', 'card_terminal_intent', intent.rows[0].id, authCode);
    const data = { intent: intent.rows[0] };
    await saveIdempotency(c, s, u, idem.key, 201, data);
    return { code: 201, data };
  });

  // Cụm 17 (BH-31, BH-32): E-invoice TT78 XML build & transmission transition
  add('POST', '/einvoices/:id/transmit', async (c, s, u, req) => {
    const eid = id(req.params.id);
    const providerName = txt(req.body?.providerName || 'slink_mtt_sandbox', 1, 60, 'Nhà cung cấp HĐĐT');
    const cur = await c.query('SELECT * FROM einvoice_documents WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, eid]);
    if (!cur.rowCount) fail(404, 'einvoice_not_found', 'Không tìm thấy chứng từ HĐĐT.');
    const doc = cur.rows[0];
    const lookupCode = 'GDT-' + randomBytes(4).toString('hex').toUpperCase();
    const xml = `<HDon><DLHDon><TTChung><KHMSHDon>${escXml(doc.template_code)}</KHMSHDon><KHHDon>${escXml(doc.serial_code)}</KHHDon><SHDon>${escXml(doc.invoice_number)}</SHDon><MLTDiep>${escXml(doc.doc_kind)}</MLTDiep></TTChung><NDHDon><NMua><Ten>${escXml(doc.buyer_name)}</Ten><MST>${escXml(doc.buyer_tax_code)}</MST></NMua><TToan><TgTCThue>${doc.subtotal_vnd}</TgTCThue><TgTThue>${doc.tax_vnd}</TgTThue><TgTTTBSo>${doc.total_vnd}</TgTTTBSo></TToan></NDHDon></DLHDon></HDon>`;
    const upd = await c.query(
      `UPDATE einvoice_documents
       SET xml_payload=$3, gdt_lookup_code=$4, provider_name=$5, tax_authority_status='transmitted_sandbox', transmitted_at=now()
       WHERE store_id=$1 AND id=$2
       RETURNING id, invoice_number, doc_kind, gdt_lookup_code, provider_name, tax_authority_status, xml_payload`,
      [s, eid, xml, lookupCode, providerName]
    );
    await audit(c, s, u, 'einvoice_transmitted_sandbox', 'einvoice_document', eid, lookupCode);
    return { data: { einvoice: upd.rows[0] } };
  }, 'einvoice');

  // Cụm 74 (CA-31, TT-22, HH-20, BH-28): Omnichannel / Food-app webhook ingest + dedupe + SKU resolution
  add('POST', '/channels/webhook-ingest', async (c, s, u, req) => {
    const b = req.body || {};
    const channelCode = txt(b.channelCode, 1, 40, 'Kênh bán').toLowerCase();
    const externalOrderId = txt(b.externalOrderId, 1, 80, 'Mã đơn sàn');
    const items = Array.isArray(b.items) ? b.items : [];
    const existing = await c.query('SELECT id, status FROM channel_inbound_webhooks WHERE store_id=$1 AND channel_code=$2 AND external_order_id=$3', [s, channelCode, externalOrderId]);
    if (existing.rowCount) {
      return { data: { webhook: { ...existing.rows[0], status: 'duplicate' }, deduplicated: true } };
    }
    const resolved = [];
    let unmapped = false;
    for (const item of items) {
      const extSku = txt(item?.externalSku || '', 1, 80, 'SKU sàn');
      const prod = await c.query(
        `SELECT p.id, p.sku, p.name FROM products p WHERE p.store_id=$1 AND p.status='active'
         AND (p.sku=$2 OR EXISTS (SELECT 1 FROM product_extra_barcodes eb WHERE eb.store_id=p.store_id AND eb.product_id=p.id AND eb.barcode=$2)
              OR EXISTS (SELECT 1 FROM channel_product_mappings cm WHERE cm.store_id=p.store_id AND cm.product_id=p.id AND cm.external_sku=$2 AND cm.status='active'))
         LIMIT 1`,
        [s, extSku]
      );
      if (!prod.rowCount) unmapped = true;
      resolved.push({ externalSku: extSku, productId: prod.rows[0]?.id || null, quantity: Number(item.quantity || 1) });
    }
    const status = unmapped ? 'unmapped_sku' : 'ingested';
    const ins = await c.query(
      `INSERT INTO channel_inbound_webhooks(store_id, channel_code, external_order_id, status, payload_json)
       VALUES($1,$2,$3,$4,$5::jsonb) RETURNING id, channel_code, external_order_id, status`,
      [s, channelCode, externalOrderId, status, JSON.stringify({ items: resolved })]
    );
    await audit(c, s, u, 'channel_webhook_' + status, 'channel_inbound_webhook', ins.rows[0].id, `${channelCode}:${externalOrderId}`);
    return { code: 201, data: { webhook: ins.rows[0], resolvedItems: resolved, deduplicated: false } };
  });

  // Cụm 76 (KS-13): Lodging OTA webhook sync (create reservation + cancel sync + dedupe)
  add('POST', '/lodging/ota-sync', async (c, s, u, req) => {
    const b = req.body || {};
    const otaChannel = txt(b.otaChannel || 'booking_com', 1, 40, 'Kênh OTA').toLowerCase();
    const otaBookingRef = txt(b.otaBookingRef, 1, 80, 'Mã đặt phòng OTA');
    const action = b.action === 'cancel' ? 'cancel' : 'create';

    const existing = await c.query('SELECT id, reservation_id, status FROM lodging_ota_webhooks WHERE store_id=$1 AND ota_channel=$2 AND ota_booking_ref=$3', [s, otaChannel, otaBookingRef]);
    if (action === 'cancel') {
      await lockLodging(c, s);
      if (!existing.rowCount || !existing.rows[0].reservation_id) fail(404, 'ota_booking_not_found', 'Không tìm thấy booking OTA.');
      const resId = existing.rows[0].reservation_id;
      const curRes = await c.query('SELECT status FROM lodging_reservations WHERE store_id=$1 AND id=$2 FOR UPDATE', [s, resId]);
      if (!curRes.rowCount) fail(404, 'reservation_not_found', 'Không tìm thấy đặt phòng.');
      if (curRes.rows[0].status !== 'reserved') {
        fail(409, 'invalid_transition', 'Chỉ hủy được đặt phòng OTA ở trạng thái chờ nhận phòng (reserved).');
      }
      await c.query('DELETE FROM lodging_room_nights WHERE store_id=$1 AND reservation_id=$2', [s, resId]);
      await c.query("UPDATE lodging_reservations SET status='cancelled', reason='Hủy từ OTA', version=version+1 WHERE store_id=$1 AND id=$2", [s, resId]);
      await c.query("UPDATE lodging_ota_webhooks SET status='cancelled' WHERE store_id=$1 AND id=$2", [s, existing.rows[0].id]);
      await audit(c, s, u, 'ota_cancelled', 'lodging_reservation', resId, otaBookingRef);
      return { data: { status: 'cancelled', reservationId: resId } };
    }
    if (existing.rowCount) {
      return { data: { status: 'duplicate', reservationId: existing.rows[0].reservation_id, deduplicated: true } };
    }

    const roomType = txt(b.roomType, 1, 80, 'Loại phòng OTA');
    const guestName = txt(b.guestName, 1, 120, 'Tên khách OTA');
    const arrival = txt(b.arrival, 10, 10, 'Ngày nhận'), departure = txt(b.departure, 10, 10, 'Ngày trả');
    const nightlyVnd = vnd(b.nightlyVnd ?? 0, 'Giá đêm OTA');
    const commissionBps = intRange(b.commissionBps ?? 1500, 0, 10000, 'Hoa hồng OTA');
    const guestCount = intRange(b.guestCount ?? 1, 1, 50, 'Số khách');
    const res = await c.query(
      `INSERT INTO lodging_reservations(store_id, room_id, requested_room_type, stay_mode, submission_id, guest_name, guest_count, arrival, departure, nightly_vnd, channel_source, commission_bps)
       VALUES($1,NULL,$2,'nightly',$3,$4,$5,$6::date,$7::date,$8::bigint,$9,$10)
       RETURNING id, requested_room_type, guest_name, arrival::text, departure::text, channel_source, commission_bps, status`,
      [s, roomType, randomUUID(), guestName, guestCount, arrival, departure, nightlyVnd, otaChannel, commissionBps]
    );
    await c.query(
      `INSERT INTO lodging_ota_webhooks(store_id, ota_channel, ota_booking_ref, reservation_id, status, commission_bps)
       VALUES($1,$2,$3,$4,'synced',$5)`,
      [s, otaChannel, otaBookingRef, res.rows[0].id, commissionBps]
    );
    await audit(c, s, u, 'ota_synced', 'lodging_reservation', res.rows[0].id, `${otaChannel}:${otaBookingRef}`);
    return { code: 201, data: { status: 'synced', reservation: res.rows[0], deduplicated: false } };
  });
}

module.exports = { registerOpsWave22Routes };
