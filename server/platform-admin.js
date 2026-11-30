'use strict';
const path = require('node:path');
const { createHmac, randomInt } = require('node:crypto');
const { authenticate, requireCsrf, ApiError, deliverEmail } = require('./auth');
const { withUser } = require('./db');
const { validateConfig } = require('./platform-config');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADMIN_PATH = '/quan-tri-noi-bo';
const CONFIRMATION = 'XAC NHAN';
const isInteger = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function registerPlatformAdminRoutes(app, { pool, env, sendOtp = deliverEmail }) {
  const superEmails = new Set(String(env.SLINK_SUPER_ADMIN_EMAILS || '').toLowerCase().split(',').map(email => email.trim()).filter(Boolean));

  async function identify(request, requireOtp = true) {
    const auth = await authenticate(pool, request);
    if (request.method !== 'GET') requireCsrf(request, env);
    const role = await withUser(pool, auth.userId, async client => {
      const result = await client.query('SELECT public.platform_admin_role() AS role');
      return result.rows[0].role;
    });
    if (!role || (role === 'super' && !superEmails.has(auth.email.toLowerCase()))) {
      throw new ApiError(403, 'admin_required', 'Tài khoản này không có quyền quản trị hệ thống.');
    }
    if (requireOtp && !auth.platformVerified) throw new ApiError(403, 'otp_required', 'Hãy xác thực mã qua email để vào quản trị.');
    return { auth, role };
  }

  function otpDigest(auth, code) {
    const secret = env.SLINK_ADMIN_OTP_SECRET;
    if (typeof secret !== 'string' || secret.length < 32) throw new ApiError(503, 'otp_unavailable', 'Xác thực quản trị chưa được cấu hình.');
    return createHmac('sha256', secret).update(auth.tokenDigest).update(code).digest();
  }

  async function execute(request, action, target = null, payload = {}) {
    const { auth } = await identify(request);
    try {
      return await withUser(pool, auth.userId, async client => {
        await client.query("SELECT set_config('app.platform_session',$1,true)", [auth.tokenDigest.toString('hex')]);
        if (action === 'admin-role') {
          await client.query("SELECT set_config('app.platform_super_emails',$1,true)", [JSON.stringify([...superEmails])]);
        }
        const result = await client.query('SELECT public.platform_admin_execute($1, $2, $3::jsonb) AS value', [action, target, JSON.stringify(payload)]);
        return result.rows[0].value;
      });
    } catch (error) {
      if (error.message === 'super_email_not_allowed') throw new ApiError(403, 'super_email_not_allowed', 'Email chưa có trong danh sách được phép làm Super Admin.');
      if (error.message === 'admin_account_protected') throw new ApiError(400, 'admin_account_protected', 'Bạn không thể tự đổi quyền quản trị của mình.');
      if (error.code === '42501') throw new ApiError(403, 'admin_required', 'Bạn không có quyền thực hiện thao tác này.');
      if (error.message === 'subscription_checkout_requires_review') throw new ApiError(409,'subscription_checkout_requires_review','Cửa hàng còn giao dịch payOS cần đối soát. Kiểm tra mục Đối soát payOS trước khi ghi tiền thủ công.');
      if (error.message === 'refund_entitlement_changed') throw new ApiError(409,'refund_entitlement_changed','Không thể khôi phục hạn cũ vì thời hạn gói đã đổi hoặc chưa có mốc đối chiếu. Kiểm tra riêng quyền sử dụng trước khi ghi nhận.');
      if (error.message === 'refund_exceeds_received') throw new ApiError(400,'refund_exceeds_received','Số tiền hoàn vượt phần còn có thể hoàn của giao dịch.');
      if (error.code === '40001') throw new ApiError(409, 'stale_status', 'Dữ liệu đã thay đổi. Hãy tải lại trước khi thực hiện.');
      if (error.code === '23505') throw new ApiError(409, 'duplicate_reference', 'Mã giao dịch đã được ghi nhận.');
      if (error.code === 'P0002') throw new ApiError(404, 'not_found', 'Không tìm thấy dữ liệu.');
      if (error.message === 'privacy_evidence_required') throw new ApiError(400,'privacy_evidence_required','Cần nội dung phản hồi và mã hồ sơ đối chiếu khi đánh dấu đã xử lý.');
      if (error.code === '22023') throw new ApiError(400, 'invalid_action', 'Kiểm tra trạng thái, hạn mức và lý do.');
      throw error;
    }
  }

  app.get(ADMIN_PATH, async (request, reply) => {
    try { await identify(request, false); }
    catch (error) {
      if (error.statusCode === 401) return reply.header('cache-control', 'no-store').redirect('/');
      if (error.statusCode === 403) return reply.callNotFound();
      throw error;
    }
    return reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex, nofollow').sendFile('admin.html', path.join(__dirname, '..', 'admin'));
  });
  for (const file of ['admin.js', 'admin.css']) {
    app.get(ADMIN_PATH + '/' + file, async (_request, reply) => reply.header('cache-control', 'no-store').sendFile(file, path.join(__dirname, '..', 'admin')));
  }

  app.get('/api/platform/session', async request => {
    const { auth, role } = await identify(request, false);
    return { role, verified: auth.platformVerified, userId: auth.userId };
  });
  app.post('/api/platform/session/request', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async request => {
    const { auth } = await identify(request, false);
    const code = String(randomInt(100000, 1000000));
    const digest = otpDigest(auth, code);
    const reserved = await pool.query(
      `UPDATE sessions SET platform_otp_digest=$2, platform_otp_expires_at=now()+interval '5 minutes', platform_otp_attempts=0
       WHERE token_digest=$1 AND revoked_at IS NULL AND expires_at>now()
       AND (platform_otp_expires_at IS NULL OR platform_otp_expires_at<now()+interval '4 minutes')
       RETURNING id`, [auth.tokenDigest, digest]);
    if (!reserved.rowCount) throw new ApiError(429, 'otp_wait', 'Chờ một phút trước khi yêu cầu gửi mã mới.');
    try {
      const sent = await sendOtp(env, auth.email, 'Mã xác thực quản trị Slink', 'Mã của bạn là ' + code + '. Mã có hiệu lực trong 5 phút.');
      if (!sent?.delivered) throw new ApiError(503, 'otp_unavailable', 'Dịch vụ gửi mã chưa được cấu hình.');
    } catch (error) {
      await pool.query('UPDATE sessions SET platform_otp_digest=NULL,platform_otp_expires_at=NULL WHERE token_digest=$1 AND platform_otp_digest=$2', [auth.tokenDigest, digest]);
      throw error;
    }
    return { status: 'sent' };
  });
  app.post('/api/platform/session/verify', { config: { rateLimit: { max: 15, timeWindow: '15 minutes' } } }, async request => {
    const { auth } = await identify(request, false);
    const code = request.body?.code;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new ApiError(400, 'otp_invalid', 'Nhập mã gồm 6 chữ số.');
    const result = await pool.query(
      `UPDATE sessions SET platform_otp_attempts=platform_otp_attempts+1,
         platform_verified_until=CASE WHEN platform_otp_digest=$2 THEN now()+interval '30 minutes' ELSE platform_verified_until END,
         platform_otp_digest=CASE WHEN platform_otp_digest=$2 THEN NULL ELSE platform_otp_digest END
       WHERE token_digest=$1 AND revoked_at IS NULL AND expires_at>now() AND platform_otp_digest IS NOT NULL
         AND platform_otp_expires_at>now() AND platform_otp_attempts<5
       RETURNING platform_otp_digest IS NULL AS verified`, [auth.tokenDigest, otpDigest(auth, code)]);
    if (!result.rows[0]?.verified) throw new ApiError(400, 'otp_invalid', 'Mã không đúng, đã hết hạn hoặc đã hết lượt thử.');
    return { status: 'verified' };
  });

  const dateValue = value => {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
      throw new ApiError(400, 'invalid_date', 'Ngày không hợp lệ.');
    }
    const date = new Date(value + 'T00:00:00Z');
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0,10) !== value) throw new ApiError(400,'invalid_date','Ngày không hợp lệ.');
    return value;
  };
  app.get('/api/platform/payments.csv', async (request, reply) => {
    const from = dateValue(request.query.from), to = dateValue(request.query.to);
    if (!from || !to || to < from || Date.parse(to) - Date.parse(from) > 366 * 86400000) throw new ApiError(400,'invalid_range','Chọn khoảng thời gian tối đa một năm.');
    const rows = await execute(request, 'payment-export', null, { from, to });
    if (rows.length > 50000) throw new ApiError(422,'too_many_rows','Chọn khoảng thời gian ngắn hơn.');
    const cell = (value, numeric = false) => {
      let data = String(value ?? '');
      if (!numeric && /^[\s]*[=+@-]/.test(data)) data = "'" + data;
      return '"' + data.replaceAll('"','""') + '"';
    };
    const lines = rows.map(row => [
      cell(row.reference),cell(row.store_name),cell(row.amount_vnd,true),cell(row.months,true),cell(row.paid_at),
      cell({receipt:'Thu gói',refund:'Hoàn tiền gói','checkout-refund':'Trả tiền thừa/thiếu chưa ghi doanh thu'}[row.kind]),
    ].join(','));
    return reply.header('content-disposition','attachment; filename="slink-subscription-revenue.csv"')
      .type('text/csv; charset=utf-8').send('\uFEFFMã giao dịch,Cửa hàng,Số tiền VND,Số tháng,Ngày ghi nhận,Loại giao dịch\r\n' + lines.join('\r\n'));
  });
  for (const view of ['overview','traction','settings']) app.get('/api/platform/' + view, request => execute(request, view));
  for (const resource of ['users', 'stores', 'events', 'payments', 'ai-usage', 'referrals', 'subscription-checkouts', 'privacy-requests']) {
    app.get('/api/platform/' + resource, async request => {
      const offset = Number(request.query.offset || 0);
      if (!isInteger(offset, 0, 100000)) throw new ApiError(400, 'invalid_page', 'Trang không hợp lệ.');
      const rows = await execute(request, resource, null, { offset, search: String(request.query.search || '').slice(0, 120), from: dateValue(request.query.from), to: dateValue(request.query.to), filter: ['trial','pro','expiring','free','locked'].includes(request.query.filter) ? request.query.filter : null });
      const items = rows.slice(0, 50);
      if (resource === 'users') {
        for (const item of items) {
          item.can_be_super = item.verified && item.status === 'active' && superEmails.has(item.email.toLowerCase());
          item.is_current_admin = item.id === request.auth.userId;
        }
      }
      return { items, hasMore: rows.length > 50 };
    });
  }
  const writes = [
    ['privacy-requests/:id/review','privacy-review'], ['payments/:id/refund','subscription-refund'], ['subscription-checkouts/refund','checkout-refund'],
    ['users/:id/status','user-status'], ['users/:id/revoke-sessions','revoke-sessions'], ['users/:id/admin-role','admin-role'],
    ['stores/:id/status','store-status'], ['stores/:id/trial','trial-extension'], ['stores/:id/pro','pro-extension'],
    ['stores/:id/ai-bonus','ai-bonus'], ['stores/:id/referral','referral-link'], ['referrals/:id/propose','referral-proposal'], ['referrals/:id/review','referral-review'], ['stores/:id/payment','payment'], ['settings','config'],
  ];
  for (const [route, action] of writes) {
    app.post('/api/platform/' + route, { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, request => {
      const target = request.params?.id || null;
      if (target && !UUID.test(target)) throw new ApiError(400, 'invalid_id', 'Mã không hợp lệ.');
      const body = request.body || {};
      const { requestId, reason, expectedStatus, status, duration, reference, amountVnd, role, key, revision, value, confirmation, referrerId, orderCode, revokeEntitlement, reply, evidenceRef } = body;
      if (typeof requestId !== 'string' || !UUID.test(requestId)) throw new ApiError(400, 'invalid_request', 'Mã thao tác không hợp lệ.');
      if (!['trial-extension','ai-bonus'].includes(action) && confirmation !== CONFIRMATION) {
        throw new ApiError(400, 'confirmation_required', 'Nhập XAC NHAN để tiếp tục.');
      }
      if (['trial-extension','pro-extension','payment','ai-bonus'].includes(action) && !isInteger(duration,1,10000)) {
        throw new ApiError(400, 'invalid_duration', 'Số ngày, tháng hoặc lượt không hợp lệ.');
      }
      if (action === 'payment' && (typeof reference !== 'string' || typeof amountVnd !== 'string' || !/^[1-9]\d{0,9}$/.test(amountVnd))) {
        throw new ApiError(400, 'invalid_payment', 'Nhập mã giao dịch và số tiền nguyên VND.');
      }
      if (action === 'referral-link' && (typeof referrerId !== 'string' || !UUID.test(referrerId))) throw new ApiError(400,'invalid_referrer','Mã cửa hàng giới thiệu không hợp lệ.');
      if (action === 'referral-review' && !['approved','rejected'].includes(status)) throw new ApiError(400,'invalid_status','Chọn duyệt hoặc từ chối.');
      if (action === 'admin-role' && !['ops','super','revoked'].includes(role)) {
        throw new ApiError(400, 'invalid_admin_role', 'Chọn đúng vai trò quản trị.');
      }
      if (['subscription-refund','checkout-refund'].includes(action) && (
        typeof amountVnd !== 'string' || !/^[1-9]\d{0,9}$/.test(amountVnd) || Number(amountVnd)>1000000000
        || typeof reference !== 'string' || !/^[A-Z0-9_-]{3,120}$/i.test(reference.trim())
        || (revokeEntitlement !== undefined && typeof revokeEntitlement !== 'boolean')
        || (action === 'checkout-refund' && (!Number.isSafeInteger(orderCode) || orderCode<1000000000000 || revokeEntitlement))
        || (action === 'subscription-refund' && orderCode !== undefined)
      )) throw new ApiError(400,'invalid_refund','Kiểm tra mã giao dịch hoàn và số tiền đã trả.');
      if (action === 'privacy-review' && (!isInteger(revision,0,2147483646)
        || !['reviewing','awaiting-user','approved','declined','fulfilled'].includes(status)
        || (reply !== undefined && (typeof reply !== 'string' || reply.length>1000))
        || (evidenceRef !== undefined && (typeof evidenceRef !== 'string' || evidenceRef.length>120)))) {
        throw new ApiError(400,'privacy_invalid_review','Kiểm tra trạng thái, nội dung phản hồi và mã hồ sơ.');
      }
      const payload = { orderCode, revokeEntitlement, referrerId, requestId, reason, expectedStatus, status, duration, reference, amountVnd, role };
      if (action === 'privacy-review') Object.assign(payload,{revision,reply,evidenceRef});
      if (action === 'config') Object.assign(payload, { key, revision, value: validateConfig(key, revision, value) });
      return execute(request, action, target, payload);
    });
  }
}
module.exports = { registerPlatformAdminRoutes, ADMIN_PATH };
