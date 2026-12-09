'use strict';

const { authenticate, requireCsrf, ApiError } = require('./auth');
const { withStore, UUID_PATTERN } = require('./db');

const MODELS = new Set(['general', 'cafe', 'restaurant', 'hotel', 'fashion', 'wholesale', 'warehouse']);
const SCALES = new Set(['', 'solo', 'small_2_5', 'medium_6_20', 'chain_20_plus']);
const MANAGERS = new Set(['owner', 'manager']);

const FEATURE_KEYS = [
  'pos', 'dining', 'lodging', 'wholesale', 'inventory', 'multiWarehouse',
  'promotions', 'channels', 'staff', 'recipes', 'hourlyRates', 'housekeeping', 'holds', 'qrOrdering',
];

const MODEL_DEFAULTS = {
  cafe: {
    businessProfile: 'retail',
    dining: true,
    lodging: false,
    features: { pos: true, dining: true, lodging: false, wholesale: false, inventory: true, multiWarehouse: false, promotions: true, channels: false, staff: true, recipes: true, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: true },
  },
  restaurant: {
    businessProfile: 'retail',
    dining: true,
    lodging: false,
    features: { pos: true, dining: true, lodging: false, wholesale: false, inventory: true, multiWarehouse: false, promotions: true, channels: false, staff: true, recipes: true, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: true },
  },
  hotel: {
    businessProfile: 'retail',
    dining: false,
    lodging: true,
    features: { pos: false, dining: false, lodging: true, wholesale: false, inventory: false, multiWarehouse: false, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: true, housekeeping: true, holds: false, qrOrdering: false },
  },
  fashion: {
    businessProfile: 'retail',
    dining: false,
    lodging: false,
    features: { pos: true, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: true, channels: true, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: true, qrOrdering: false },
  },
  wholesale: {
    businessProfile: 'large_business',
    dining: false,
    lodging: false,
    features: { pos: false, dining: false, lodging: false, wholesale: true, inventory: true, multiWarehouse: true, promotions: true, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
  },
  warehouse: {
    businessProfile: 'warehouse',
    dining: false,
    lodging: false,
    features: { pos: false, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: false, channels: false, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
  },
  general: {
    businessProfile: 'retail',
    dining: false,
    lodging: false,
    features: { pos: true, dining: false, lodging: false, wholesale: false, inventory: true, multiWarehouse: true, promotions: true, channels: true, staff: true, recipes: false, hourlyRates: false, housekeeping: false, holds: false, qrOrdering: false },
  },
};

function sanitizeFeatures(model, raw) {
  const base = MODEL_DEFAULTS[model] || MODEL_DEFAULTS.general;
  const out = { ...base.features };
  const input = raw && typeof raw === 'object' ? raw : {};
  for (const key of FEATURE_KEYS) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
  }
  // Enforce non-negotiable per-model boundaries
  if (model === 'hotel') {
    out.lodging = true;
    out.wholesale = false;
    if (!out.dining) out.pos = Boolean(out.pos && out.dining);
    else out.pos = true;
  } else {
    out.lodging = false;
    out.hourlyRates = false;
    out.housekeeping = false;
  }
  if (model === 'wholesale') {
    out.wholesale = true;
    out.dining = false;
  } else {
    out.wholesale = false;
  }
  if (model === 'restaurant') out.dining = true;
  if (model === 'fashion' || model === 'general' || model === 'warehouse') out.dining = false;
  if (out.dining) out.pos = true;
  return out;
}

function normalizePhoneForValidation(raw) {
  return String(raw || '').trim().replace(/[\s.\-()]/g, '');
}

function registerWorkflowProfileRoutes(app, { pool, env }) {
  app.put('/api/stores/:storeId/workflow-profile', async (req, reply) => {
    const who = await authenticate(pool, req);
    requireCsrf(req, env);
    const s = req.params.storeId;
    const b = req.body || {};
    if (!UUID_PATTERN.test(s) || !MODELS.has(b.model) || typeof b.dining !== 'boolean' || typeof b.lodging !== 'boolean' ||
       !Number.isInteger(b.version) || b.version < 1 || b.version >= 2147483647) {
      throw new ApiError(400, 'validation_error', 'Cấu hình nghiệp vụ không hợp lệ.');
    }
    const out = await withStore(pool, who.userId, s, async (c, m) => {
      if (!MANAGERS.has(m.role)) throw new ApiError(403, 'forbidden', 'Chỉ quản lý được đổi chức năng trên menu.');
      const cur = await c.query('SELECT workflow_locked FROM stores WHERE id = $1 AND status = \'active\'', [s]);
      if (!cur.rowCount) throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng đang hoạt động.');
      if (cur.rows[0].workflow_locked) {
        throw new ApiError(409, 'workflow_profile_locked', 'Mô hình kinh doanh đã được khóa sau thiết lập ban đầu và không thể thay đổi.');
      }
      const features = sanitizeFeatures(b.model, { ...(b.features && typeof b.features === 'object' ? b.features : {}), dining: b.dining, lodging: b.lodging });
      const r = await c.query(
        `UPDATE stores
         SET workflow_model = $2, workflow_dining = $3, workflow_lodging = $4,
             workflow_features = $6::jsonb, workflow_version = workflow_version + 1, updated_at = now()
         WHERE id = $1 AND workflow_version = $5 AND COALESCE(workflow_locked, false) = false
         RETURNING workflow_model, workflow_dining, workflow_lodging, workflow_version,
                   COALESCE(workflow_locked, false) AS workflow_locked, COALESCE(workflow_features, '{}'::jsonb) AS workflow_features`,
        [s, b.model, b.dining, b.lodging, b.version, JSON.stringify(features)]
      );
      if (!r.rowCount) throw new ApiError(409, 'stale_record', 'Cấu hình đã đổi. Tải lại trước khi lưu.');
      await c.query(
        `INSERT INTO audit_events(store_id, actor_user_id, action, entity_type, entity_id, reason)
         VALUES($1, $2, 'workflow.profile_updated', 'store', $1, $3)`,
        [s, who.userId, b.model]
      );
      return r.rows[0];
    });
    return reply.header('cache-control', 'no-store').send({ profile: out });
  });

  app.post('/api/stores/:storeId/onboarding/complete', async (req, reply) => {
    const who = await authenticate(pool, req);
    requireCsrf(req, env);
    const s = req.params.storeId;
    const b = req.body || {};
    if (!UUID_PATTERN.test(s)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');

    const model = typeof b.model === 'string' ? b.model.trim() : '';
    if (!MODELS.has(model)) throw new ApiError(400, 'validation_error', 'Hãy chọn một loại hình kinh doanh hợp lệ.');

    const storeName = typeof b.storeName === 'string' ? b.storeName.trim() : '';
    if (storeName.length < 2 || storeName.length > 160) {
      throw new ApiError(400, 'validation_error', 'Tên cửa hàng cần từ 2 đến 160 ký tự.');
    }

    const phone = typeof b.phone === 'string' ? b.phone.trim() : '';
    const phoneDigits = normalizePhoneForValidation(phone);
    if (!/^(0|\+84)[1-9]\d{7,9}$/.test(phoneDigits)) {
      throw new ApiError(400, 'validation_error', 'Số điện thoại cửa hàng bắt buộc và phải hợp lệ (VD: 0912345678 hoặc +84912345678).');
    }

    const address = typeof b.address === 'string' ? b.address.trim() : '';
    if (address.length < 3 || address.length > 300) {
      throw new ApiError(400, 'validation_error', 'Địa chỉ cửa hàng cần từ 3 đến 300 ký tự.');
    }

    const businessScale = typeof b.businessScale === 'string' ? b.businessScale.trim() : '';
    if (!SCALES.has(businessScale)) {
      throw new ApiError(400, 'validation_error', 'Quy mô cửa hàng không hợp lệ.');
    }

    const taxCode = typeof b.taxCode === 'string' ? b.taxCode.trim() : '';
    if (taxCode.length > 32) throw new ApiError(400, 'validation_error', 'Mã số thuế tối đa 32 ký tự.');

    const receiptFooter = typeof b.receiptFooter === 'string' ? b.receiptFooter.trim() : '';
    if (receiptFooter.length > 240) throw new ApiError(400, 'validation_error', 'Lời chào cuối hóa đơn tối đa 240 ký tự.');

    const features = sanitizeFeatures(model, b.features);
    const defaults = MODEL_DEFAULTS[model];
    const dining = Boolean(features.dining);
    const lodging = Boolean(features.lodging);

    const out = await withStore(pool, who.userId, s, async (c, m) => {
      if (m.role !== 'owner') {
        throw new ApiError(403, 'forbidden', 'Chỉ Chủ cửa hàng mới có thể hoàn tất thiết lập mô hình ban đầu.');
      }
      const cur = await c.query(
        'SELECT workflow_locked FROM stores WHERE id = $1 AND status = \'active\' FOR UPDATE',
        [s]
      );
      if (!cur.rowCount) throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng đang hoạt động.');
      if (cur.rows[0].workflow_locked) {
        throw new ApiError(409, 'workflow_profile_locked', 'Mô hình kinh doanh đã được khóa sau thiết lập ban đầu và không thể thay đổi.');
      }

      const updated = await c.query(
        `UPDATE stores
         SET name = $2,
             phone = $3,
             address = $4,
             receipt_footer = COALESCE(NULLIF($5, ''), receipt_footer),
             business_scale = $6,
             tax_code = $7,
             business_profile = $8,
             workflow_model = $9,
             workflow_dining = $10,
             workflow_lodging = $11,
             workflow_features = $12::jsonb,
             workflow_locked = true,
             workflow_locked_at = now(),
             onboarding_completed_at = COALESCE(onboarding_completed_at, now()),
             version = version + 1,
             workflow_version = workflow_version + 1,
             updated_at = now()
         WHERE id = $1 AND status = 'active' AND COALESCE(workflow_locked, false) = false
         RETURNING id, name, phone, address, receipt_footer, version,
                   business_profile, onboarding_completed_at,
                   workflow_model, workflow_dining, workflow_lodging, workflow_version,
                   workflow_locked, workflow_locked_at, workflow_features,
                   business_scale, tax_code`,
        [s, storeName, phone, address, receiptFooter, businessScale, taxCode,
          defaults.businessProfile, model, dining, lodging, JSON.stringify(features)]
      );
      if (!updated.rowCount) {
        throw new ApiError(409, 'workflow_profile_locked', 'Mô hình kinh doanh đã được khóa sau thiết lập ban đầu và không thể thay đổi.');
      }
      await c.query(
        `INSERT INTO audit_events(store_id, actor_user_id, action, entity_type, entity_id, reason, metadata)
         VALUES($1, $2, 'store.onboarding_completed', 'store', $1, $3, $4::jsonb)`,
        [s, who.userId, model, JSON.stringify({ model, dining, lodging, businessScale, locked: true })]
      );
      return updated.rows[0];
    });
    return reply.header('cache-control', 'no-store').send({ store: out });
  });
}

module.exports = { MODEL_DEFAULTS, registerWorkflowProfileRoutes, sanitizeFeatures };
