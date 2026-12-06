'use strict';

const { ApiError, authenticate, requireCsrf } = require('./auth');
const { UUID_PATTERN, withStore } = require('./db');

const STORE_ADMIN_ROLES = new Set(['owner', 'manager']);
const BUSINESS_PROFILES = new Set(['retail', 'online', 'warehouse', 'large_business', 'unsure']);
const BUSINESS_SCALES = new Set(['', 'solo', 'small_2_5', 'medium_6_20', 'chain_20_plus']);

function storeProfile(input) {
  const source = input || {};
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  const phone = typeof source.phone === 'string' ? source.phone.trim() : '';
  const address = typeof source.address === 'string' ? source.address.trim() : '';
  const receiptFooter = typeof source.receiptFooter === 'string' ? source.receiptFooter.trim() : '';
  const businessScale = typeof source.businessScale === 'string' ? source.businessScale.trim() : null;
  const taxCode = typeof source.taxCode === 'string' ? source.taxCode.trim() : null;
  if (name.length < 2 || name.length > 160) throw new ApiError(400, 'validation_error', 'Tên cửa hàng cần từ 2 đến 160 ký tự.');
  if (phone.length > 40 || address.length > 300 || receiptFooter.length > 240) throw new ApiError(400, 'validation_error', 'Thông tin cửa hàng hoặc lời chào cuối hóa đơn vượt giới hạn.');
  if (businessScale !== null && !BUSINESS_SCALES.has(businessScale)) throw new ApiError(400, 'validation_error', 'Quy mô cửa hàng không hợp lệ.');
  if (taxCode !== null && taxCode.length > 32) throw new ApiError(400, 'validation_error', 'Mã số thuế tối đa 32 ký tự.');
  return { name, phone, address, receiptFooter, businessScale, taxCode };
}

function storeLoyaltySettings(input) {
  const source = input || {};
  let earnUnit = null;
  if (source.loyaltyEarnUnitVnd !== undefined && source.loyaltyEarnUnitVnd !== null && source.loyaltyEarnUnitVnd !== '') {
    const raw = String(source.loyaltyEarnUnitVnd).trim();
    if (!/^[1-9]\d{0,10}$/.test(raw)) throw new ApiError(400, 'validation_error', 'Mức chi tiêu tích 1 điểm không hợp lệ.');
    const num = BigInt(raw);
    if (num < 1000n || num > 100000000n) throw new ApiError(400, 'validation_error', 'Mức chi tiêu tích 1 điểm cần từ 1.000đ đến 100.000.000đ.');
    earnUnit = num.toString();
  }
  let redeemValue = null;
  if (source.loyaltyRedeemValueVnd !== undefined && source.loyaltyRedeemValueVnd !== null && source.loyaltyRedeemValueVnd !== '') {
    const raw = String(source.loyaltyRedeemValueVnd).trim();
    if (!/^[1-9]\d{0,10}$/.test(raw)) throw new ApiError(400, 'validation_error', 'Giá trị quy đổi 1 điểm không hợp lệ.');
    const num = BigInt(raw);
    if (num < 100n || num > 10000000n) throw new ApiError(400, 'validation_error', 'Giá trị quy đổi 1 điểm cần từ 100đ đến 10.000.000đ.');
    redeemValue = num.toString();
  }
  const protectCostMargin = typeof source.protectCostMargin === 'boolean' ? source.protectCostMargin : null;
  const allowDuplicateBarcodes = typeof source.allowDuplicateBarcodes === 'boolean' ? source.allowDuplicateBarcodes : null;
  const autoGenerateBarcode = typeof source.autoGenerateBarcode === 'boolean' ? source.autoGenerateBarcode : null;
  return { earnUnit, redeemValue, protectCostMargin, allowDuplicateBarcodes, autoGenerateBarcode };
}

function registerStoreSettingsRoutes(app, { pool, env }) {
  app.post('/api/stores/:storeId/referral-code', async request => {
    const auth = await authenticate(pool,request);
    requireCsrf(request,env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400,'validation_error','Cửa hàng không hợp lệ.');
    return withStore(pool,auth.userId,storeId,async (client,{role}) => {
      if (role !== 'owner') throw new ApiError(403,'forbidden','Chỉ chủ cửa hàng được lấy mã giới thiệu.');
      try {
        const result = await client.query('SELECT public.platform_referral_code_for_owner($1) AS code',[storeId]);
        return {code:result.rows[0].code};
      } catch (error) {
        if (error.code==='42501') throw new ApiError(403,'referral_owner_required','Xác minh email chủ cửa hàng trước khi lấy mã giới thiệu.');
        throw error;
      }
    });
  });

  app.put('/api/stores/:storeId/business-profile', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const profile = typeof request.body?.businessProfile === 'string' ? request.body.businessProfile : '';
    if (!BUSINESS_PROFILES.has(profile)) throw new ApiError(400, 'validation_error', 'Hãy chọn cách sử dụng cửa hàng.');
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!STORE_ADMIN_ROLES.has(membership.role)) throw new ApiError(403, 'forbidden', 'Chỉ chủ cửa hàng hoặc quản lý mới có thể đổi cách sắp xếp cửa hàng.');
      const current = await client.query(
        'SELECT business_profile, onboarding_completed_at, COALESCE(workflow_locked, false) AS workflow_locked FROM stores WHERE id = $1 AND status = \'active\' FOR UPDATE',
        [storeId]
      );
      if (!current.rowCount) throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng đang hoạt động.');
      if (current.rows[0].workflow_locked) {
        throw new ApiError(409, 'workflow_profile_locked', 'Mô hình kinh doanh đã được khóa sau thiết lập ban đầu và không thể thay đổi.');
      }
      const changedProfile = current.rows[0].business_profile !== profile || !current.rows[0].onboarding_completed_at;
      if (!changedProfile) return { businessProfile: current.rows[0].business_profile, onboardingCompletedAt: current.rows[0].onboarding_completed_at };
      const changed = await client.query(
        `UPDATE stores
         SET business_profile = $2, onboarding_completed_at = COALESCE(onboarding_completed_at, now()),
             updated_at = CASE WHEN business_profile IS DISTINCT FROM $2 THEN now() ELSE updated_at END
         WHERE id = $1 AND status = 'active'
         RETURNING business_profile, onboarding_completed_at`,
        [storeId, profile]
      );
      if (!changed.rowCount) throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng đang hoạt động.');
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'store.business_profile_updated', 'store', $1,
                 jsonb_build_object('businessProfile', $3::text))`,
        [storeId, auth.userId, changed.rows[0].business_profile]
      );
      return { businessProfile: changed.rows[0].business_profile, onboardingCompletedAt: changed.rows[0].onboarding_completed_at };
    });
  });

  app.get('/api/stores/:storeId/settings', async (request) => {
    const auth = await authenticate(pool, request);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    return withStore(pool, auth.userId, storeId, async (client) => {
      const result = await client.query(
        `SELECT id, name, phone, address, receipt_footer, version,
                COALESCE(business_scale, '') AS business_scale,
                COALESCE(tax_code, '') AS tax_code,
                workflow_model, workflow_dining, workflow_lodging, workflow_version,
                COALESCE(workflow_locked, false) AS workflow_locked, workflow_locked_at,
                COALESCE(workflow_features, '{}'::jsonb) AS workflow_features,
                COALESCE(loyalty_earn_unit_vnd, 100000)::text AS loyalty_earn_unit_vnd,
                COALESCE(loyalty_redeem_value_vnd, 1000)::text AS loyalty_redeem_value_vnd,
                COALESCE(protect_cost_margin, true) AS protect_cost_margin,
                COALESCE(allow_duplicate_barcodes, false) AS allow_duplicate_barcodes,
                COALESCE(auto_generate_barcode, false) AS auto_generate_barcode
         FROM stores WHERE id = $1 AND status = 'active'`,
        [storeId]
      );
      if (!result.rowCount) throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng đang hoạt động.');
      return { settings: result.rows[0] };
    });
  });

  app.put('/api/stores/:storeId/settings', async (request) => {
    const auth = await authenticate(pool, request);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw new ApiError(400, 'validation_error', 'Cửa hàng không hợp lệ.');
    const expectedVersion = request.body?.version;
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new ApiError(400, 'validation_error', 'Phiên bản cửa hàng không hợp lệ. Hãy tải lại rồi thử lại.');
    const profile = storeProfile(request.body);
    const loyalty = storeLoyaltySettings(request.body);
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (!STORE_ADMIN_ROLES.has(membership.role)) throw new ApiError(403, 'forbidden', 'Tài khoản này không có quyền thay đổi cài đặt cửa hàng.');
      const result = await client.query(
        `UPDATE stores SET name = $3, phone = $4, address = $5, receipt_footer = $6,
             loyalty_earn_unit_vnd = COALESCE($7::bigint, loyalty_earn_unit_vnd),
             loyalty_redeem_value_vnd = COALESCE($8::bigint, loyalty_redeem_value_vnd),
             protect_cost_margin = COALESCE($9::boolean, protect_cost_margin),
             allow_duplicate_barcodes = COALESCE($10::boolean, allow_duplicate_barcodes),
             auto_generate_barcode = COALESCE($11::boolean, auto_generate_barcode),
             business_scale = COALESCE($12::text, business_scale),
             tax_code = COALESCE($13::text, tax_code),
             version = version + 1, updated_at = now()
         WHERE id = $1 AND status = 'active' AND version = $2
         RETURNING id, name, phone, address, receipt_footer, version,
                   COALESCE(business_scale, '') AS business_scale,
                   COALESCE(tax_code, '') AS tax_code,
                   workflow_model, workflow_dining, workflow_lodging, workflow_version,
                   COALESCE(workflow_locked, false) AS workflow_locked, workflow_locked_at,
                   COALESCE(workflow_features, '{}'::jsonb) AS workflow_features,
                   COALESCE(loyalty_earn_unit_vnd, 100000)::text AS loyalty_earn_unit_vnd,
                   COALESCE(loyalty_redeem_value_vnd, 1000)::text AS loyalty_redeem_value_vnd,
                   COALESCE(protect_cost_margin, true) AS protect_cost_margin,
                   COALESCE(allow_duplicate_barcodes, false) AS allow_duplicate_barcodes,
                   COALESCE(auto_generate_barcode, false) AS auto_generate_barcode`,
        [storeId, expectedVersion, profile.name, profile.phone, profile.address, profile.receiptFooter,
          loyalty.earnUnit, loyalty.redeemValue, loyalty.protectCostMargin,
          loyalty.allowDuplicateBarcodes, loyalty.autoGenerateBarcode,
          profile.businessScale, profile.taxCode]
      );
      if (!result.rowCount) throw new ApiError(409, 'version_conflict', 'Cài đặt đã được thay đổi trên thiết bị khác. Hãy tải lại rồi thử lại.');
      await client.query(
        `INSERT INTO audit_events (store_id, actor_user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'store.settings_updated', 'store', $1, jsonb_build_object('version', $3::integer))`,
        [storeId, auth.userId, result.rows[0].version]
      );
      return { settings: result.rows[0] };
    });
  });
}

module.exports = { registerStoreSettingsRoutes, storeProfile };
