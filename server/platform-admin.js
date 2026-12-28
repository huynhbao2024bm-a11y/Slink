'use strict';
const path = require('node:path');
const { createHmac, randomInt } = require('node:crypto');
const {
  ApiError, DUMMY_PASSWORD_HASH, assertSameOrigin, authenticateAdmin, clearAdminSessionCookies,
  createUserSession, deliverEmail, emailVerificationDisabled, requireCsrf, verifyPassword,
} = require('./auth');
const { withUser } = require('./db');
const { validateConfig, clearPublicConfigCache, DEFAULT_PRICING_PLANS } = require('./platform-config');
const { AI_SAMPLE_TASKS } = require('./platform-ai-samples');
const {
  buildTotpUri, decryptTotpSecret, encryptTotpSecret, generateTotpSecret, renderTotpQrSvg, verifyTotp,
} = require('./security-totp');
const {
  parseStrict, adminLoginSchema, adminTotpCodeSchema, adminWriteBodySchema,
} = require('./security-validation');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ADMIN_PATH = '/quan-tri-noi-bo';
const CONFIRMATION = 'XAC NHAN';
const isInteger = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function registerPlatformAdminRoutes(app, { pool, env, sendOtp = deliverEmail, anomalyTracker = null }) {
  const superEmails = new Set(String(env.SLINK_SUPER_ADMIN_EMAILS || '').toLowerCase().split(',').map(email => email.trim()).filter(Boolean));
  const idleMinutes = Math.max(5, Math.min(240, Number(env.SLINK_ADMIN_IDLE_MINUTES || 180)));

  async function identify(request, requireOtp = true) {
    const auth = await authenticateAdmin(pool, request, env);
    if (request.method !== 'GET') requireCsrf(request, env, { adminCookie: auth.isAdminCookie });
    const role = await withUser(pool, auth.userId, async client => {
      const result = await client.query('SELECT public.platform_admin_role() AS role');
      return result.rows[0].role;
    });
    if (!role || (role === 'super' && !superEmails.has(auth.email.toLowerCase()))) {
      throw new ApiError(403, 'admin_required', 'Tài khoản này không có quyền quản trị hệ thống.');
    }
    if (requireOtp && !auth.platformVerified) throw new ApiError(403, 'otp_required', 'Hãy xác thực 2FA để vào quản trị.');
    return { auth, role };
  }

  function requireOtpSecret() {
    const secret = env.SLINK_ADMIN_OTP_SECRET;
    if (typeof secret !== 'string' || secret.length < 32) {
      throw new ApiError(503, 'otp_unavailable', 'Xác thực quản trị chưa được cấu hình.');
    }
    return secret;
  }

  function otpDigest(auth, code) {
    return createHmac('sha256', requireOtpSecret()).update(auth.tokenDigest).update(code).digest();
  }

  async function totpCall(auth, op, payload = {}) {
    return withUser(pool, auth.userId, async client => {
      await client.query("SELECT set_config('app.platform_session', $1, true)", [auth.tokenDigest.toString('hex')]);
      const result = await client.query('SELECT public.platform_admin_totp($1, $2::jsonb) AS value', [op, JSON.stringify(payload)]);
      return result.rows[0].value;
    });
  }

  async function execute(request, action, target = null, payload = {}) {
    const { auth, role } = await identify(request);
    if (role === 'auditor' && !['overview','traction','stores','payments','payment-export','events',
      'ai-usage','referrals','subscription-checkouts'].includes(action)) {
      throw new ApiError(403, 'read_only', 'Tài khoản đối soát chỉ được xem dữ liệu vận hành.');
    }
    if (action === 'settings' && role !== 'super') throw new ApiError(403, 'admin_required', 'Cần quyền quản trị hệ thống.');
    try {
      return await withUser(pool, auth.userId, async client => {
        await client.query("SELECT set_config('app.platform_session',$1,true)", [auth.tokenDigest.toString('hex')]);
        if (action === 'admin-role') {
          await client.query("SELECT set_config('app.platform_super_emails',$1,true)", [JSON.stringify([...superEmails])]);
        }
        const result = await client.query('SELECT public.platform_admin_execute($1, $2, $3::jsonb) AS value', [action, target, JSON.stringify(payload)]);
        if (action === 'config' || action === 'cache-clear' || action === 'ai-killswitch-reset') {
          clearPublicConfigCache(pool);
        }
        return result.rows[0].value;
      });
    } catch (error) {
      if (error.message === 'super_email_not_allowed') throw new ApiError(403, 'super_email_not_allowed', 'Email chưa có trong danh sách được phép làm Super Admin.');
      if (error.message === 'admin_account_protected') throw new ApiError(400, 'admin_account_protected', 'Bạn không thể tự đổi quyền quản trị của mình.');
      if (error.message === 'demo_reset_not_sandbox') throw new ApiError(400, 'demo_reset_not_sandbox', 'Chỉ có thể đặt lại cửa hàng Demo riêng biệt (sandbox).');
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

  app.get(ADMIN_PATH + '/dang-nhap', async (_request, reply) => {
    return reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex, nofollow').sendFile('login.html', path.join(__dirname, '..', 'admin'));
  });

  app.get(ADMIN_PATH, async (request, reply) => {
    try { await identify(request, false); }
    catch (error) {
      if (error.statusCode === 401) return reply.header('cache-control', 'no-store').redirect(ADMIN_PATH + '/dang-nhap');
      if (error.statusCode === 403) return reply.header('cache-control', 'no-store').redirect('/');
      throw error;
    }
    return reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex, nofollow').sendFile('admin.html', path.join(__dirname, '..', 'admin'));
  });
  for (const file of ['admin.css', 'admin.js', 'admin-api.js', 'admin-charts.js', 'admin-views.js', 'control-plane-ui.js', 'login.js']) {
    app.get(ADMIN_PATH + '/' + file, async (_request, reply) => reply.header('cache-control', 'no-store').sendFile(file, path.join(__dirname, '..', 'admin')));
  }

  const adminLoginMax = Number(env.SLINK_ADMIN_LOGIN_RATE_MAX || (env.NODE_ENV === 'test' ? 100 : 5));
  app.post('/api/platform/auth/login', {
    config: { rateLimit: { max: adminLoginMax, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    assertSameOrigin(request, env);
    let parsed;
    try {
      parsed = parseStrict(adminLoginSchema, request.body, 'Thông tin đăng nhập không chính xác.');
    } catch {
      anomalyTracker?.recordAdminLoginFailure({ ip: request.ip });
      throw new ApiError(401, 'invalid_credentials', 'Thông tin đăng nhập không chính xác.');
    }
    const email = parsed.email.toLowerCase();
    const password = parsed.password;
    const found = await pool.query(
      `SELECT id, email, password_hash, status, email_verified_at FROM users
       WHERE email_normalized = $1 AND status = 'active'`,
      [email]
    );
    const candidate = found.rows[0];
    const encoded = found.rowCount ? candidate.password_hash : DUMMY_PASSWORD_HASH;
    const ok = await verifyPassword(password, encoded);
    const demoBypass = emailVerificationDisabled(env);
    if (!found.rowCount || !ok || (!candidate.email_verified_at && !demoBypass)) {
      anomalyTracker?.recordAdminLoginFailure({ ip: request.ip });
      if (found.rowCount) {
        await withUser(pool, candidate.id, client => client.query(
          `INSERT INTO user_security_events (store_id, user_id, event_type) VALUES (NULL, $1, 'login_failed')`,
          [candidate.id]
        )).catch(() => {});
      }
      throw new ApiError(401, 'invalid_credentials', 'Thông tin đăng nhập không chính xác.');
    }
    const adminCheck = await withUser(pool, candidate.id, async client => {
      const r = await client.query('SELECT public.platform_admin_role() AS role');
      return r.rows[0].role;
    });
    if (!adminCheck || (adminCheck === 'super' && !superEmails.has(candidate.email.toLowerCase()))) {
      anomalyTracker?.recordAdminLoginFailure({ ip: request.ip });
      throw new ApiError(401, 'invalid_credentials', 'Thông tin đăng nhập không chính xác.');
    }
    await createUserSession(pool, candidate.id, reply, env, { sessionKind: 'admin' });
    return { status: 'authenticated', role: adminCheck };
  });

  app.post('/api/platform/auth/logout', async (request, reply) => {
    const auth = await authenticateAdmin(pool, request, env);
    requireCsrf(request, env, { adminCookie: auth.isAdminCookie });
    await withUser(pool, auth.userId, async client => {
      await client.query(
        'UPDATE sessions SET revoked_at = now(), platform_verified_until = NULL WHERE token_digest = $1 AND user_id = $2 AND revoked_at IS NULL',
        [auth.tokenDigest, auth.userId]
      );
    });
    clearAdminSessionCookies(reply, env);
    return { status: 'signed_out' };
  });

  app.get('/api/platform/session', async request => {
    const { auth, role } = await identify(request, false);
    const totp = await totpCall(auth, 'status');
    return {
      role,
      verified: auth.platformVerified,
      userId: auth.userId,
      email: auth.email,
      totpEnabled: Boolean(totp?.totpEnabled),
      hasPendingTotp: Boolean(totp?.hasPending),
    };
  });

  app.post('/api/platform/session/totp/setup', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async request => {
    const { auth } = await identify(request, false);
    const masterSecret = requireOtpSecret();
    const existing = await totpCall(auth, 'get-secret');
    if (existing?.totpEnabled) {
      if (!auth.platformVerified) {
        throw new ApiError(403, 'totp_reauth_required', 'Cần xác thực 2FA hiện tại trước khi đổi khóa Google Authenticator.');
      }
      const { code: currentCode } = parseStrict(adminTotpCodeSchema, { code: request.body?.currentCode || '' }, 'Nhập mã 6 chữ số hiện tại để xác nhận đổi khóa 2FA.');
      const curSecret = decryptTotpSecret(existing.secretEnc, masterSecret);
      const curCheck = verifyTotp(curSecret, currentCode, { window: 1 });
      if (!curCheck.valid) throw new ApiError(400, 'otp_invalid', 'Mã 2FA hiện tại không đúng.');
    }
    const secret = generateTotpSecret();
    const secretEnc = encryptTotpSecret(secret, masterSecret);
    await totpCall(auth, 'save-pending', { secretEnc, reauthed: Boolean(auth.platformVerified) });
    const uri = buildTotpUri({ issuer: 'Slink Admin', accountName: auth.email, secret });
    const qrSvg = renderTotpQrSvg(uri);
    return { secret, uri, qrSvg };
  });

  app.post('/api/platform/session/totp/enable', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async request => {
    const { auth } = await identify(request, false);
    const { code } = parseStrict(adminTotpCodeSchema, request.body, 'Nhập mã 6 chữ số từ Google Authenticator.');
    const masterSecret = requireOtpSecret();
    const state = await totpCall(auth, 'get-secret');
    if (state?.totpEnabled && !auth.platformVerified) {
      throw new ApiError(403, 'totp_reauth_required', 'Tài khoản đã bật 2FA. Hãy xác thực phiên hiện tại trước khi thay thế.');
    }
    if (!state?.pendingSecretEnc || !state.pendingExpiresAt || Date.parse(state.pendingExpiresAt) <= Date.now()) {
      throw new ApiError(400, 'totp_setup_expired', 'Phiên thiết lập mã 2FA đã hết hạn. Hãy tạo mã QR mới.');
    }
    const secret = decryptTotpSecret(state.pendingSecretEnc, masterSecret);
    const check = verifyTotp(secret, code, { window: 1 });
    if (!check.valid) throw new ApiError(400, 'otp_invalid', 'Mã 6 chữ số không đúng. Kiểm tra lại đồng hồ thiết bị.');
    await totpCall(auth, 'enable', { step: check.step, reauthed: Boolean(auth.platformVerified) });
    await pool.query(
      `UPDATE sessions SET platform_verified_until = now() + ($2::text || ' minutes')::interval, platform_otp_digest = NULL
       WHERE token_digest = $1 AND revoked_at IS NULL AND expires_at > now()`,
      [auth.tokenDigest, idleMinutes]
    );
    return { status: 'totp_enabled' };
  });

  app.post('/api/platform/session/totp/verify', { config: { rateLimit: { max: 15, timeWindow: '15 minutes' } } }, async request => {
    const { auth } = await identify(request, false);
    const { code } = parseStrict(adminTotpCodeSchema, request.body, 'Nhập mã 6 chữ số từ Google Authenticator.');
    const masterSecret = requireOtpSecret();
    const state = await totpCall(auth, 'get-secret');
    if (!state?.totpEnabled || !state.secretEnc) {
      throw new ApiError(400, 'totp_not_configured', 'Tài khoản chưa kích hoạt Google Authenticator.');
    }
    const secret = decryptTotpSecret(state.secretEnc, masterSecret);
    const minStep = state.lastStep == null ? null : Number(state.lastStep);
    const check = verifyTotp(secret, code, { window: 1, minStep });
    if (!check.valid) throw new ApiError(400, 'otp_invalid', 'Mã không đúng hoặc đã được sử dụng.');
    const marked = await totpCall(auth, 'mark-step', { step: check.step });
    if (!marked?.accepted) throw new ApiError(400, 'otp_invalid', 'Mã xác thực này đã được sử dụng. Chờ mã kế tiếp.');
    await pool.query(
      `UPDATE sessions SET platform_verified_until = now() + ($2::text || ' minutes')::interval, platform_otp_digest = NULL
       WHERE token_digest = $1 AND revoked_at IS NULL AND expires_at > now()`,
      [auth.tokenDigest, idleMinutes]
    );
    return { status: 'verified' };
  });

  app.post('/api/platform/session/request', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async request => {
    const { auth } = await identify(request, false);
    const totpState = await totpCall(auth, 'status');
    if (totpState?.totpEnabled) {
      throw new ApiError(403, 'totp_required', 'Tài khoản đã bật 2FA Google Authenticator. Hãy nhập mã từ ứng dụng xác thực.');
    }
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
    const totpState = await totpCall(auth, 'status');
    if (totpState?.totpEnabled) {
      throw new ApiError(403, 'totp_required', 'Tài khoản đã bật 2FA Google Authenticator. Hãy nhập mã từ ứng dụng xác thực.');
    }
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
      if (!numeric && /^[=+\-@\t\r]/.test(data)) data = "'" + data;
      return '"' + data.replaceAll('"', '""') + '"';
    };
    const kind = value => value === 'checkout-refund' ? 'Trả tiền thừa/thiếu chưa ghi doanh thu' : value === 'refund' ? 'Hoàn tiền gói' : 'Thu tiền gói';
    const csv = ['\ufeffMã tham chiếu,Cửa hàng,Số tiền VND,Số tháng,Loại giao dịch,Thời điểm GMT+7'].concat(rows.map(row =>
      [cell(row.reference),cell(row.store_name),cell(row.amount_vnd,true),cell(row.months ?? '',true),cell(kind(row.kind)),cell(new Date(row.paid_at).toLocaleString('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}))].join(','))).join('\r\n');
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="slink-goi-${from}-${to}.csv"`).send(csv);
  });

  app.get('/api/platform/overview', request => execute(request, 'overview'));
  app.get('/api/platform/traction', request => execute(request, 'traction'));
  app.get('/api/platform/settings', async request => {
    const settings = await execute(request, 'settings');
    if (!settings.pricing?.value?.plans) {
      settings.pricing = { revision: settings.pricing?.revision ?? 0,
        value: { ...settings.pricing?.value, plans: DEFAULT_PRICING_PLANS } };
    }
    if (settings) settings.limits = { idleMinutes, loginAttempts:5, productImageMb:8 };
    return settings;
  });
  app.get('/api/platform/security-summary', request => execute(request, 'security-summary'));
  app.get('/api/platform/ai-samples/:id', request => {
    if (!UUID.test(request.params.id)) throw new ApiError(400, 'invalid_id', 'Mã mẫu không hợp lệ.');
    return execute(request, 'ai-sample-detail', request.params.id);
  });
  app.post('/api/platform/ai-samples/export', { config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const { task, after, reason, confirmation } = request.body || {};
    if (!AI_SAMPLE_TASKS.has(task) || (after != null && !UUID.test(after)) || confirmation !== CONFIRMATION
      || typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500) {
      throw new ApiError(400, 'invalid_action', 'Kiểm tra loại mẫu, lý do và mã xác nhận.');
    }
    const batch = await execute(request, 'ai-sample-export', null, { task, after: after || null, reason });
    const lines = batch.samples.map(sample => JSON.stringify({ task, input: sample.input, output: sample.output })).join('\n');
    if (batch.next) reply.header('x-slink-next-sample', batch.next);
    return reply.header('cache-control', 'no-store').header('content-type', 'application/x-ndjson; charset=utf-8')
      .header('content-disposition', `attachment; filename="slink-mau-${task}.jsonl"`).send(lines ? lines + '\n' : '');
  });

  for (const endpoint of ['stores', 'users', 'events', 'payments', 'ai-usage', 'ai-samples', 'referrals', 'subscription-checkouts', 'privacy-requests']) {
    app.get('/api/platform/' + endpoint, async request => {
      const offset = Number(request.query.offset || 0);
      const search = typeof request.query.search === 'string' ? request.query.search.trim().slice(0, 120) : '';
      const filter = ['trial', 'pro', 'expiring', 'free', 'locked'].includes(request.query.filter) ? request.query.filter : null;
      const from = endpoint === 'events' ? dateValue(request.query.from) : null;
      const to = endpoint === 'events' ? dateValue(request.query.to) : null;
      if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw new ApiError(400, 'invalid_offset', 'Trang không hợp lệ.');
      const rows = await execute(request, endpoint, null, { offset, search, filter, from, to });
      const items = endpoint === 'users'
        ? rows.slice(0, 50).map(row => ({
          ...row,
          is_current_admin: row.id === request.auth?.userId,
          can_be_super: Boolean(row.verified && row.status === 'active' && superEmails.has(String(row.email || '').toLowerCase())),
        }))
        : rows.slice(0, 50);
      return { items, hasMore: rows.length > 50 };
    });
  }

  const writes = [
    ['privacy-requests/:id/review','privacy-review'], ['privacy-requests/:id/execute-erasure','privacy-execute-erasure'],
    ['ai-samples/:id/review','ai-sample-review'],
    ['payments/:id/refund','subscription-refund'], ['subscription-checkouts/refund','checkout-refund'],
    ['users/:id/status','user-status'], ['users/:id/revoke-sessions','revoke-sessions'], ['users/:id/admin-role','admin-role'],
    ['stores/:id/status','store-status'], ['stores/:id/demo-reset','demo-reset'], ['stores/:id/trial','trial-extension'], ['stores/:id/pro','pro-extension'],
    ['stores/:id/ai-bonus','ai-bonus'], ['stores/:id/referral','referral-link'], ['referrals/:id/propose','referral-proposal'], ['referrals/:id/review','referral-review'],
    ['stores/:id/payment','payment'], ['settings','config'], ['cache/clear','cache-clear'], ['ai-killswitch/reset','ai-killswitch-reset'],
  ];
  for (const [route, action] of writes) {
    app.post('/api/platform/' + route, { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, request => {
      const target = request.params?.id || null;
      if (target && !UUID.test(target)) throw new ApiError(400, 'invalid_id', 'Mã không hợp lệ.');
      const body = parseStrict(adminWriteBodySchema, request.body, 'Dữ liệu thao tác quản trị không hợp lệ.');
      const {
        requestId, reason, expectedStatus, status, duration, reference, amountVnd,
        role, key, revision, value, confirmation, referrerId, orderCode, revokeEntitlement,
        reply, evidenceRef, reEnableFlags,
      } = body;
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
      if (action === 'ai-sample-review' && (!['approved','rejected'].includes(status) || !['pending','approved'].includes(expectedStatus))) {
        throw new ApiError(400,'invalid_status','Chọn duyệt hoặc loại mẫu.');
      }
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
      if (action === 'privacy-execute-erasure' && (!isInteger(revision,0,2147483646)
        || typeof reply !== 'string' || reply.length>1000
        || typeof evidenceRef !== 'string' || evidenceRef.length>120)) {
        throw new ApiError(400,'privacy_invalid_review','Kiểm tra nội dung phản hồi và mã hồ sơ đối chiếu.');
      }
      const payload = { orderCode, revokeEntitlement, referrerId, requestId, reason, expectedStatus, status, duration, reference, amountVnd, role, reEnableFlags };
      if (action === 'privacy-review' || action === 'privacy-execute-erasure') Object.assign(payload,{revision,reply,evidenceRef});
      if (action === 'config') Object.assign(payload, { key, revision, value: validateConfig(key, revision, value) });
      return execute(request, action, target, payload);
    });
  }
}
module.exports = { registerPlatformAdminRoutes, ADMIN_PATH };
