'use strict';

const { randomBytes } = require('node:crypto');
const {
  ApiError, authenticate, authenticateAdmin, requireCsrf,
} = require('./auth');
const { withStore, withUser } = require('./db');
const {
  DOCUMENTS, DEFAULT_CONFIG_ENTRIES, validateConfig, readPublicConfig,
  clearPublicConfigCache, publicBanner, computeConfigRevision,
} = require('./platform-config');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderGuidesHtml(guides, identity, origin) {
  const title = guides?.title || DEFAULT_CONFIG_ENTRIES.guides.title;
  const subtitle = guides?.subtitle || DEFAULT_CONFIG_ENTRIES.guides.subtitle;
  const categories = Array.isArray(guides?.categories) && guides.categories.length
    ? guides.categories
    : DEFAULT_CONFIG_ENTRIES.guides.categories;
  const email = identity?.email || 'hotro@slink.com.vn';
  const canonical = origin ? `${origin.replace(/\/+$/, '')}/huong-dan` : '';

  const sectionsHtml = categories.map((cat) => `
    <section class="guide-cat" data-cat="${esc(cat.id)}">
      <h2>${esc(cat.name)}</h2>
      <div class="guide-grid">
        ${(cat.articles || []).map((a) => `
          <article class="guide-card" data-search="${esc((a.title + ' ' + a.summary + ' ' + a.body).toLowerCase())}">
            <div class="guide-head">
              <h3>${esc(a.title)}</h3>
              ${a.shortcut ? `<span class="guide-badge">${esc(a.shortcut)}</span>` : ''}
            </div>
            <p class="guide-summary">${esc(a.summary)}</p>
            <div class="guide-body">${esc(a.body)}</div>
          </article>`).join('')}
      </div>
    </section>`).join('');

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)} — Slink</title>
  <meta name="description" content="${esc(subtitle)}" />
  ${canonical ? `<link rel="canonical" href="${esc(canonical)}" />` : ''}
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <style>
    body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#F5F6F8;color:#1D1D1F;line-height:1.6}
    .wrap{max-width:1040px;margin:0 auto;padding:28px 18px 48px}
    .hero{background:rgba(255,255,255,.82);backdrop-filter:blur(16px);border:1px solid rgba(190,198,208,.55);border-radius:16px;padding:24px;margin-bottom:20px}
    h1{margin:0 0 6px;font-size:26px}
    .sub{margin:0 0 14px;color:#55585E;font-size:15px}
    .search{width:100%;box-sizing:border-box;padding:11px 14px;border:1px solid #CFD5DE;border-radius:10px;font-size:15px;background:#fff}
    .guide-cat{margin-top:24px}
    .guide-cat h2{font-size:18px;margin:0 0 12px;color:#1D1D1F}
    .guide-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:14px}
    .guide-card{background:rgba(255,255,255,.85);border:1px solid rgba(190,198,208,.5);border-radius:14px;padding:16px}
    .guide-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start}
    .guide-card h3{margin:0 0 6px;font-size:16px}
    .guide-badge{font-size:11px;font-weight:700;padding:3px 8px;border-radius:999px;background:#E9EDF3;color:#1D1D1F;white-space:nowrap}
    .guide-summary{margin:0 0 8px;font-size:13.5px;color:#55585E}
    .guide-body{font-size:14px;color:#2C2F36;white-space:pre-line}
    .nav{display:flex;gap:16px;flex-wrap:wrap;margin-top:28px;padding-top:16px;border-top:1px solid #DDE2E8;font-size:14px}
    a{color:#1D1D1F;font-weight:600;text-decoration:none}
    a:hover{text-decoration:underline}
  </style>
</head>
<body>
  <main class="wrap">
    <header class="hero">
      <h1>${esc(title)}</h1>
      <p class="sub">${esc(subtitle)}</p>
      <input id="guide-q" class="search" type="search" placeholder="Tìm hướng dẫn nhanh (VD: in bill, kiểm kê, TT152, AI, VietQR)..." aria-label="Tìm hướng dẫn" />
    </header>
    <div id="guide-list">${sectionsHtml}</div>
    <nav class="nav">
      <a href="/">← Quay lại Slink POS</a>
      <a href="/goi-slink">Bảng giá &amp; Nâng cấp gói</a>
      <a href="/legal/terms">Điều khoản</a>
      <a href="/legal/privacy">Bảo mật</a>
      <span style="color:#666">Hỗ trợ: ${esc(email)}</span>
    </nav>
  </main>
  <script>
    (function(){
      var input = document.getElementById('guide-q');
      if (!input) return;
      input.addEventListener('input', function () {
        var q = String(input.value || '').trim().toLowerCase();
        document.querySelectorAll('.guide-card').forEach(function (card) {
          var hay = card.getAttribute('data-search') || '';
          card.style.display = !q || hay.indexOf(q) !== -1 ? '' : 'none';
        });
        document.querySelectorAll('.guide-cat').forEach(function (sec) {
          var visible = Array.prototype.some.call(sec.querySelectorAll('.guide-card'), function (c) { return c.style.display !== 'none'; });
          sec.style.display = visible ? '' : 'none';
        });
      });
    })();
  </script>
</body>
</html>`;
}

function registerControlPlaneRoutes(app, { pool, env }) {
  const superEmails = new Set(String(env.SLINK_SUPER_ADMIN_EMAILS || '').toLowerCase().split(',').map((e) => e.trim()).filter(Boolean));

  async function identifyAdmin(request, allowedRoles = ['super']) {
    const auth = await authenticateAdmin(pool, request, env);
    if (request.method !== 'GET') requireCsrf(request, env, { adminCookie: auth.isAdminCookie });
    const role = await withUser(pool, auth.userId, async (client) => {
      const res = await client.query('SELECT public.platform_admin_role() AS role');
      return res.rows[0]?.role || null;
    });
    if (!role || (role === 'super' && !superEmails.has(auth.email.toLowerCase()))) {
      throw new ApiError(403, 'admin_required', 'Tài khoản này không có quyền quản trị hệ thống.');
    }
    if (!auth.platformVerified) throw new ApiError(403, 'otp_required', 'Hãy xác thực 2FA để tiếp tục.');
    if (!allowedRoles.includes(role)) {
      throw new ApiError(403, 'admin_role_forbidden', 'Vai trò hiện tại không có quyền thực hiện thao tác này.');
    }
    return { auth, role };
  }

  async function logAdminEvent(userId, action, targetId, reason, afterObj) {
    await withUser(pool, userId, (client) => client.query(
      'SELECT public.platform_control_plane_log($1, $2, $3, $4::jsonb)',
      [action, targetId || null, reason, JSON.stringify(afterObj || {})]
    ));
  }

  // 1. Zero-Downtime ETag Bootstrap Endpoint
  app.get('/api/platform/bootstrap', async (request, reply) => {
    const config = await readPublicConfig(pool, 'public');
    const revision = computeConfigRevision(config);
    const etag = `"cfg-${revision}"`;
    if (request.headers['if-none-match'] === etag) {
      return reply.code(304).header('etag', etag).send();
    }
    const vietqrCfg = config.vietqr?.value || DEFAULT_CONFIG_ENTRIES.vietqr;
    return reply
      .header('etag', etag)
      .header('cache-control', 'no-cache')
      .send({
        revision,
        maintenance: config.maintenance?.value || { enabled: false, message: '' },
        banner: publicBanner(config),
        identity: config.identity?.value || {},
        pricing: config.pricing?.value || null,
        flags: config.flags?.value || DEFAULT_CONFIG_ENTRIES.flags,
        featureFlags: config['feature-flags']?.value || DEFAULT_CONFIG_ENTRIES['feature-flags'],
        vietqrPublic: vietqrCfg.enabled ? vietqrCfg : { enabled: false },
        cmsHome: config['cms-home']?.value || DEFAULT_CONFIG_ENTRIES['cms-home'],
        guides: config.guides?.value || DEFAULT_CONFIG_ENTRIES.guides,
        taxRules: config['tax-rules']?.value || DEFAULT_CONFIG_ENTRIES['tax-rules'],
        remoteConfig: config['remote-config']?.value || DEFAULT_CONFIG_ENTRIES['remote-config'],
        documents: Array.from(DOCUMENTS.keys()),
      });
  });

  // 2. Public SEO Guide Center (/huong-dan)
  app.get('/huong-dan', async (request, reply) => {
    const config = pool ? await readPublicConfig(pool, 'public') : {};
    const guides = config.guides?.value || DEFAULT_CONFIG_ENTRIES.guides;
    const identity = config.identity?.value || {};
    const origin = env.PUBLIC_ORIGIN || `https://${request.headers.host || 'slink.com.vn'}`;
    return reply
      .header('cache-control', 'no-cache')
      .type('text/html; charset=utf-8')
      .send(renderGuidesHtml(guides, identity, origin));
  });

  // 3. Store-level Announcements, Promo Preview & Manual VietQR Orders
  app.get('/api/stores/:storeId/announcements', async (request) => {
    const auth = await authenticate(pool, request, env);
    const { storeId } = request.params;
    return withStore(pool, auth.userId, storeId, async (client) => {
      const accessRes = await client.query('SELECT trial_until, pro_until FROM public.platform_store_access WHERE store_id = $1', [storeId]);
      const access = accessRes.rows[0] || {};
      const now = Date.now();
      const proActive = access.pro_until && Date.parse(access.pro_until) > now;
      const trialActive = !proActive && access.trial_until && Date.parse(access.trial_until) > now;
      const expiringSoon = proActive && (Date.parse(access.pro_until) - now <= 3 * 86400000);
      const segments = ['all'];
      if (proActive) segments.push('pro');
      if (trialActive) segments.push('trial');
      if (expiringSoon) segments.push('expiring_soon');

      const res = await client.query(
        `SELECT id, title, body, channel, target_segment, starts_at, ends_at, created_at
         FROM public.platform_announcements
         WHERE enabled = true
           AND (starts_at IS NULL OR starts_at <= now())
           AND (ends_at IS NULL OR ends_at > now())
           AND (target_segment = ANY($1::text[]) OR (target_segment = 'store' AND target_store_id = $2))
         ORDER BY created_at DESC LIMIT 10`,
        [segments, storeId]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/stores/:storeId/promo-preview', async (request) => {
    const auth = await authenticate(pool, request, env);
    requireCsrf(request, env);
    const { storeId } = request.params;
    const code = String(request.body?.code || '').trim().toUpperCase();
    const baseAmountVnd = Number(request.body?.amountVnd || 0);
    if (!code || !Number.isInteger(baseAmountVnd) || baseAmountVnd <= 0) {
      throw new ApiError(400, 'invalid_promo', 'Nhập mã khuyến mãi và số tiền hợp lệ.');
    }
    return withStore(pool, auth.userId, storeId, async (client) => {
      const res = await client.query(
        `SELECT code, discount_type, discount_value::text, max_uses, used_count, valid_from, valid_until, enabled
         FROM public.platform_promo_codes WHERE code = $1`,
        [code]
      );
      const promo = res.rows[0];
      if (!promo || !promo.enabled) throw new ApiError(404, 'promo_not_found', 'Mã khuyến mãi không tồn tại hoặc đã tắt.');
      const now = Date.now();
      if (promo.valid_from && Date.parse(promo.valid_from) > now) throw new ApiError(400, 'promo_not_started', 'Mã khuyến mãi chưa đến thời gian áp dụng.');
      if (promo.valid_until && Date.parse(promo.valid_until) <= now) throw new ApiError(400, 'promo_expired', 'Mã khuyến mãi đã hết hạn.');
      if (promo.max_uses != null && promo.used_count >= promo.max_uses) throw new ApiError(400, 'promo_exhausted', 'Mã khuyến mãi đã hết lượt sử dụng.');
      const val = BigInt(promo.discount_value);
      const base = BigInt(baseAmountVnd);
      const discount = promo.discount_type === 'percent' ? (base * val) / 100n : (val > base ? base - 1n : val);
      const finalVnd = base - discount > 0n ? base - discount : 1n;
      return {
        code: promo.code,
        discountType: promo.discount_type,
        discountVnd: discount.toString(),
        finalAmountVnd: finalVnd.toString(),
      };
    });
  });

  app.get('/api/stores/:storeId/vietqr-orders', async (request) => {
    const auth = await authenticate(pool, request, env);
    const { storeId } = request.params;
    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (membership.role !== 'owner') throw new ApiError(403, 'owner_required', 'Chỉ chủ cửa hàng được xem giao dịch gói.');
      const res = await client.query(
        `SELECT id, plan_months, amount_vnd::text, promo_code, transfer_ref, sender_note, status, review_note, created_at, reviewed_at
         FROM public.platform_vietqr_orders WHERE store_id = $1 ORDER BY created_at DESC LIMIT 20`,
        [storeId]
      );
      return { items: res.rows };
    });
  });

  app.post('/api/stores/:storeId/vietqr-orders', async (request) => {
    const auth = await authenticate(pool, request, env);
    requireCsrf(request, env);
    const { storeId } = request.params;
    const months = Number(request.body?.months);
    const promoCode = String(request.body?.promoCode || '').trim().toUpperCase() || null;
    const senderNote = String(request.body?.senderNote || '').trim().slice(0, 300);
    if (!Number.isInteger(months) || months < 1 || months > 60) {
      throw new ApiError(400, 'invalid_plan', 'Gói nâng cấp không hợp lệ.');
    }
    const config = await readPublicConfig(pool, 'public');
    const vietqr = config.vietqr?.value || DEFAULT_CONFIG_ENTRIES.vietqr;
    if (!vietqr.enabled || !vietqr.bankBin || !vietqr.accountNo) {
      throw new ApiError(400, 'vietqr_disabled', 'Thanh toán VietQR thủ công chưa được bật.');
    }
    const plans = config.pricing?.value?.plans || [
      { months: 1, priceVnd: 99000 }, { months: 6, priceVnd: 500000 }, { months: 12, priceVnd: 900000 },
    ];
    const plan = plans.find((p) => Number(p.months) === months && !p.hidden);
    if (!plan) throw new ApiError(404, 'plan_not_found', 'Không tìm thấy gói cước đã chọn.');
    let finalVnd = BigInt(plan.promoVnd || plan.priceVnd);

    return withStore(pool, auth.userId, storeId, async (client, membership) => {
      if (membership.role !== 'owner') throw new ApiError(403, 'owner_required', 'Chỉ chủ cửa hàng được tạo yêu cầu thanh toán gói.');
      if (promoCode) {
        const pRes = await client.query(
          `SELECT code, discount_type, discount_value::text, max_uses, used_count, valid_from, valid_until, enabled
           FROM public.platform_promo_codes WHERE code = $1 FOR UPDATE`,
          [promoCode]
        );
        const promo = pRes.rows[0];
        const now = Date.now();
        if (!promo || !promo.enabled || (promo.valid_from && Date.parse(promo.valid_from) > now)
          || (promo.valid_until && Date.parse(promo.valid_until) <= now)
          || (promo.max_uses != null && promo.used_count >= promo.max_uses)) {
          throw new ApiError(400, 'invalid_promo', 'Mã khuyến mãi không hợp lệ hoặc đã hết hạn.');
        }
        const val = BigInt(promo.discount_value);
        const discount = promo.discount_type === 'percent' ? (finalVnd * val) / 100n : (val > finalVnd ? finalVnd - 1n : val);
        finalVnd = finalVnd - discount > 0n ? finalVnd - discount : 1n;
      }
      const prefix = String(vietqr.transferPrefix || 'SLK').replace(/[^A-Z0-9]/gi, '').toUpperCase() || 'SLK';
      const transferRef = `${prefix}${randomBytes(4).toString('hex').toUpperCase()}`;
      const inserted = await client.query(
        `INSERT INTO public.platform_vietqr_orders(store_id, plan_months, amount_vnd, promo_code, transfer_ref, sender_note)
         VALUES($1, $2, $3, $4, $5, $6)
         RETURNING id, plan_months, amount_vnd::text, promo_code, transfer_ref, sender_note, status, created_at`,
        [storeId, months, finalVnd.toString(), promoCode, transferRef, senderNote]
      );
      return { order: inserted.rows[0], bank: vietqr };
    });
  });

  // 4. Admin Global Search (Ctrl/Cmd + K)
  app.get('/api/platform/search', async (request) => {
    await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const q = String(request.query.q || '').trim().slice(0, 80);
    if (!q) return { items: [] };
    const like = `%${q}%`;
    const [stores, users, promos] = await Promise.all([
      pool.query('SELECT id, name, status FROM public.stores WHERE name ILIKE $1 OR id::text ILIKE $1 ORDER BY created_at DESC LIMIT 8', [like]),
      pool.query('SELECT id, email, name, status FROM public.users WHERE email ILIKE $1 OR name ILIKE $1 ORDER BY created_at DESC LIMIT 8', [like]),
      pool.query('SELECT code, discount_type, discount_value::text, enabled FROM public.platform_promo_codes WHERE code ILIKE $1 LIMIT 5', [like]),
    ]);
    const items = [
      ...stores.rows.map((s) => ({ kind: 'store', id: s.id, title: s.name, subtitle: `Cửa hàng (${s.status})` })),
      ...users.rows.map((u) => ({ kind: 'user', id: u.id, title: u.email, subtitle: `${u.name || 'Người dùng'} (${u.status})` })),
      ...promos.rows.map((p) => ({ kind: 'promo', id: p.code, title: `Mã ${p.code}`, subtitle: `${p.discount_type === 'percent' ? p.discount_value + '%' : p.discount_value + 'đ'}` })),
    ];
    return { items };
  });

  // 5. Admin Store Deep CRM Detail + Per-Store Override + Read-Only Impersonation
  app.get('/api/platform/stores/:id/detail', async (request) => {
    await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã cửa hàng không hợp lệ.');
    const [storeRes, countsRes, accessRes, overrideRes, paymentsRes, eventsRes] = await Promise.all([
      pool.query('SELECT id, name, status, is_demo_sandbox, created_at FROM public.stores WHERE id = $1', [id]),
      pool.query(`SELECT
        (SELECT COUNT(*)::int FROM public.products WHERE store_id = $1) AS products,
        (SELECT COUNT(*)::int FROM public.orders WHERE store_id = $1) AS orders,
        (SELECT COUNT(*)::int FROM public.memberships WHERE store_id = $1 AND status = 'active') AS staff`, [id]),
      pool.query('SELECT trial_until, pro_until, ai_bonus FROM public.platform_store_access WHERE store_id = $1', [id]),
      pool.query('SELECT tags, crm_note, feature_overrides, updated_at FROM public.platform_store_overrides WHERE store_id = $1', [id]),
      pool.query('SELECT id, reference, amount_vnd::text, months, paid_at FROM public.platform_subscription_payments WHERE store_id = $1 ORDER BY paid_at DESC LIMIT 10', [id]),
      pool.query('SELECT id, action, reason, created_at FROM public.platform_admin_events WHERE target_id = $1 ORDER BY created_at DESC LIMIT 15', [id]),
    ]);
    if (!storeRes.rowCount) throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng.');
    return {
      store: storeRes.rows[0],
      counts: countsRes.rows[0],
      access: accessRes.rows[0] || null,
      override: overrideRes.rows[0] || { tags: [], crm_note: '', feature_overrides: {} },
      payments: paymentsRes.rows,
      events: eventsRes.rows,
    };
  });

  app.post('/api/platform/stores/:id/override', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã cửa hàng không hợp lệ.');
    const tags = Array.isArray(request.body?.tags) ? request.body.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean).slice(0, 20) : [];
    const crmNote = String(request.body?.crmNote || '').trim().slice(0, 2000);
    const featureOverrides = request.body?.featureOverrides && typeof request.body.featureOverrides === 'object' && !Array.isArray(request.body.featureOverrides)
      ? request.body.featureOverrides : {};
    await pool.query(
      `INSERT INTO public.platform_store_overrides(store_id, tags, crm_note, feature_overrides, updated_by, updated_at)
       VALUES($1, $2::text[], $3, $4::jsonb, $5, now())
       ON CONFLICT (store_id) DO UPDATE SET tags = EXCLUDED.tags, crm_note = EXCLUDED.crm_note, feature_overrides = EXCLUDED.feature_overrides, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [id, tags, crmNote, JSON.stringify(featureOverrides), auth.userId]
    );
    await logAdminEvent(auth.userId, 'store-override', id, 'Cập nhật nhãn CRM / phân quyền riêng cửa hàng', { tags, featureOverrides });
    return { saved: true };
  });

  app.post('/api/platform/stores/:id/impersonate', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã cửa hàng không hợp lệ.');
    const reason = String(request.body?.reason || '').trim();
    if (reason.length < 3 || reason.length > 500) {
      throw new ApiError(400, 'reason_required', 'Nhập lý do hỗ trợ (tối thiểu 3 ký tự).');
    }
    const storeRes = await pool.query('SELECT id, name FROM public.stores WHERE id = $1', [id]);
    if (!storeRes.rowCount) throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng.');
    await pool.query(
      `UPDATE public.sessions SET impersonate_store_id = $1, impersonation_reason = $2
       WHERE token_digest = $3 AND revoked_at IS NULL`,
      [id, reason, auth.tokenDigest]
    );
    await logAdminEvent(auth.userId, 'store-impersonate-readonly', id, reason, { storeName: storeRes.rows[0].name, mode: 'read_only' });
    return { status: 'impersonating_read_only', store: storeRes.rows[0] };
  });

  app.post('/api/platform/impersonate/exit', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    await pool.query('UPDATE public.sessions SET impersonate_store_id = NULL, impersonation_reason = NULL WHERE token_digest = $1', [auth.tokenDigest]);
    return { status: 'exited' };
  });

  // 6. Promo Codes & VietQR Review
  app.get('/api/platform/promos', async (request) => {
    await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const res = await pool.query('SELECT code, discount_type, discount_value::text, max_uses, used_count, valid_from, valid_until, enabled, note, created_at FROM public.platform_promo_codes ORDER BY created_at DESC LIMIT 100');
    return { items: res.rows };
  });

  app.post('/api/platform/promos', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const code = String(request.body?.code || '').trim().toUpperCase();
    const discountType = request.body?.discountType === 'fixed' ? 'fixed' : 'percent';
    const discountValue = Number(request.body?.discountValue);
    const maxUses = request.body?.maxUses == null || request.body?.maxUses === '' ? null : Number(request.body.maxUses);
    const validUntil = request.body?.validUntil ? new Date(request.body.validUntil).toISOString() : null;
    const note = String(request.body?.note || '').trim().slice(0, 240);
    if (!/^[A-Z0-9_-]{3,32}$/.test(code) || !Number.isInteger(discountValue) || discountValue <= 0 || (discountType === 'percent' && discountValue > 99)) {
      throw new ApiError(400, 'invalid_promo', 'Mã khuyến mãi (3-32 ký tự A-Z/0-9) hoặc giá trị giảm không hợp lệ.');
    }
    await pool.query(
      `INSERT INTO public.platform_promo_codes(code, discount_type, discount_value, max_uses, valid_until, note, created_by)
       VALUES($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (code) DO UPDATE SET discount_type = EXCLUDED.discount_type, discount_value = EXCLUDED.discount_value, max_uses = EXCLUDED.max_uses, valid_until = EXCLUDED.valid_until, note = EXCLUDED.note, enabled = true`,
      [code, discountType, discountValue, maxUses, validUntil, note, auth.userId]
    );
    await logAdminEvent(auth.userId, 'promo-upsert', null, `Cập nhật mã khuyến mãi ${code}`, { code, discountType, discountValue, maxUses, validUntil });
    return { saved: true, code };
  });

  app.post('/api/platform/promos/:code/toggle', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const code = String(request.params.code || '').trim().toUpperCase();
    const res = await pool.query('UPDATE public.platform_promo_codes SET enabled = NOT enabled WHERE code = $1 RETURNING code, enabled', [code]);
    if (!res.rowCount) throw new ApiError(404, 'promo_not_found', 'Không tìm thấy mã khuyến mãi.');
    await logAdminEvent(auth.userId, 'promo-toggle', null, `Đổi trạng thái mã ${code}`, res.rows[0]);
    return res.rows[0];
  });

  app.get('/api/platform/vietqr-orders', async (request) => {
    await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const res = await pool.query(
      `SELECT v.id, v.store_id, s.name AS store_name, v.plan_months, v.amount_vnd::text, v.promo_code, v.transfer_ref, v.sender_note, v.status, v.review_note, v.created_at, v.reviewed_at
       FROM public.platform_vietqr_orders v JOIN public.stores s ON s.id = v.store_id
       ORDER BY (v.status = 'pending') DESC, v.created_at DESC LIMIT 100`
    );
    return { items: res.rows };
  });

  app.post('/api/platform/vietqr-orders/:id/review', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã đơn VietQR không hợp lệ.');
    const decision = request.body?.status === 'approved' ? 'approved' : request.body?.status === 'rejected' ? 'rejected' : null;
    const reviewNote = String(request.body?.note || '').trim().slice(0, 300);
    if (!decision) throw new ApiError(400, 'invalid_status', 'Chọn duyệt hoặc từ chối.');

    try {
      return await withUser(pool, auth.userId, async (client) => {
        const res = await client.query('SELECT public.platform_control_plane_review_vietqr($1, $2, $3) AS value', [id, decision, reviewNote]);
        return res.rows[0].value;
      });
    } catch (error) {
      if (error.code === 'P0002') throw new ApiError(404, 'not_found', 'Không tìm thấy giao dịch VietQR.');
      if (error.code === '40001') throw new ApiError(409, 'already_reviewed', 'Giao dịch này đã được xử lý.');
      throw error;
    }
  });

  // 7. Broadcast Announcements
  app.get('/api/platform/announcements', async (request) => {
    await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const res = await pool.query('SELECT id, title, body, channel, target_segment, target_store_id, enabled, starts_at, ends_at, created_at FROM public.platform_announcements ORDER BY created_at DESC LIMIT 50');
    return { items: res.rows };
  });

  app.post('/api/platform/announcements', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const title = String(request.body?.title || '').trim().slice(0, 160);
    const body = String(request.body?.body || '').trim().slice(0, 2000);
    const channel = ['in_app', 'banner', 'email'].includes(request.body?.channel) ? request.body.channel : 'in_app';
    const targetSegment = ['all', 'trial', 'pro', 'expiring_soon', 'store'].includes(request.body?.targetSegment) ? request.body.targetSegment : 'all';
    const targetStoreId = targetSegment === 'store' && UUID.test(String(request.body?.targetStoreId || '')) ? request.body.targetStoreId : null;
    if (!title || !body) throw new ApiError(400, 'invalid_announcement', 'Nhập tiêu đề và nội dung thông báo.');
    const res = await pool.query(
      `INSERT INTO public.platform_announcements(title, body, channel, target_segment, target_store_id, created_by)
       VALUES($1, $2, $3, $4, $5, $6) RETURNING *`,
      [title, body, channel, targetSegment, targetStoreId, auth.userId]
    );
    await logAdminEvent(auth.userId, 'announcement-create', targetStoreId, title, { channel, targetSegment });
    return { item: res.rows[0] };
  });

  // 8. Extended Config Save (all 10 modules) + 1-Click Rollback + AI Playground
  app.post('/api/platform/config/extended', async (request) => {
    const { auth } = await identifyAdmin(request, ['super']);
    const { key, revision, value, reason } = request.body || {};
    const validated = validateConfig(key, Number(revision ?? 0), value);
    return withUser(pool, auth.userId, async (client) => {
      await client.query("SELECT set_config('app.platform_session', $1, true)", [auth.tokenDigest.toString('hex')]);
      const res = await client.query(
        'SELECT public.platform_control_plane_save_config($1, $2, $3::jsonb, $4) AS value',
        [key, Number(revision ?? 0), JSON.stringify(validated), String(reason || 'Cập nhật cấu hình')]
      );
      clearPublicConfigCache(pool);
      return res.rows[0].value;
    });
  });

  app.post('/api/platform/config/rollback', async (request) => {
    const { auth } = await identifyAdmin(request, ['super']);
    const eventId = request.body?.eventId;
    if (!UUID.test(String(eventId || ''))) throw new ApiError(400, 'invalid_id', 'Mã nhật ký không hợp lệ.');
    const evRes = await pool.query('SELECT id, action, before_value FROM public.platform_admin_events WHERE id = $1', [eventId]);
    const ev = evRes.rows[0];
    if (!ev || ev.action !== 'config' || !ev.before_value?.key || ev.before_value?.value == null) {
      throw new ApiError(400, 'rollback_unavailable', 'Chỉ có thể khôi phục các bản ghi thay đổi cấu hình có dữ liệu trước đó.');
    }
    const key = ev.before_value.key;
    const prevValue = ev.before_value.value;
    const curRes = await pool.query('SELECT revision FROM public.platform_config WHERE key = $1', [key]);
    const currentRevision = curRes.rows[0]?.revision ?? 0;
    const validated = validateConfig(key, currentRevision, prevValue);
    return withUser(pool, auth.userId, async (client) => {
      await client.query("SELECT set_config('app.platform_session', $1, true)", [auth.tokenDigest.toString('hex')]);
      const res = await client.query(
        'SELECT public.platform_control_plane_save_config($1, $2, $3::jsonb, $4) AS value',
        [key, currentRevision, JSON.stringify(validated), `Khôi phục 1 chạm từ sự kiện ${eventId}`]
      );
      clearPublicConfigCache(pool);
      return { rolledBack: true, key, result: res.rows[0].value };
    });
  });

  app.post('/api/platform/ai-playground', async (request) => {
    await identifyAdmin(request, ['super']);
    const task = ['ai-voice', 'ai-invoice', 'ai-order'].includes(request.body?.task) ? request.body.task : 'ai-voice';
    const sampleText = String(request.body?.sampleText || '').trim().slice(0, 1000);
    const prompt = String(request.body?.prompt || '').trim().slice(0, 4000);
    const model = String(request.body?.model || env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
    if (!sampleText) throw new ApiError(400, 'sample_required', 'Nhập câu mẫu để chạy thử.');
    const started = Date.now();
    const apiKey = env.GEMINI_API_KEY || env.GEMINI_PURCHASE_API_KEY || '';
    if (!apiKey) {
      return {
        mode: 'dry_run_no_api_key',
        task,
        model,
        latencyMs: Date.now() - started,
        output: { previewNote: 'Chưa gắn GEMINI_API_KEY trên server — hiển thị mô phỏng cấu trúc JSON hợp lệ.', sampleText, items: [] },
      };
    }
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: prompt ? { parts: [{ text: prompt }] } : undefined,
        contents: [{ role: 'user', parts: [{ text: sampleText }] }],
        generationConfig: { temperature: Number(request.body?.temperature ?? 0.2), maxOutputTokens: Number(request.body?.maxTokens ?? 1024) },
      }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      mode: res.ok ? 'live_gemini' : 'gemini_error',
      status: res.status,
      task,
      model,
      latencyMs: Date.now() - started,
      output: data?.candidates?.[0]?.content?.parts?.[0]?.text || data,
    };
  });

  // 9. Data / Webhook / Error Inspector (Module 8)
  app.get('/api/platform/ops/inspector', async (request) => {
    await identifyAdmin(request, ['super', 'auditor']);
    const [checkouts, vietqr, events] = await Promise.all([
      pool.query('SELECT id, order_code, store_id, amount_vnd::text, status, created_at FROM public.platform_payos_checkouts ORDER BY created_at DESC LIMIT 20').catch(() => ({ rows: [] })),
      pool.query('SELECT id, store_id, transfer_ref, amount_vnd::text, status, created_at FROM public.platform_vietqr_orders ORDER BY created_at DESC LIMIT 20').catch(() => ({ rows: [] })),
      pool.query('SELECT id, action, target_id, reason, before_value, after_value, created_at FROM public.platform_admin_events ORDER BY created_at DESC LIMIT 30').catch(() => ({ rows: [] })),
    ]);
    return { checkouts: checkouts.rows, vietqr: vietqr.rows, events: events.rows };
  });
}

module.exports = { registerControlPlaneRoutes, renderGuidesHtml };
