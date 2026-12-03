'use strict';

const {
  ApiError, authenticate, authenticateAdmin, requireCsrf,
} = require('./auth');
const { withStore, withUser } = require('./db');
const {
  DOCUMENTS, DEFAULT_CONFIG_ENTRIES, validateConfig, readPublicConfig,
  clearPublicConfigCache, publicBanner, sanitizePublicPricing, sanitizePublicFeatureFlags,
  computeConfigRevision,
} = require('./platform-config');
const { sendLifecycleEmail } = require('./lifecycle-emails');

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
      <a href="/goi-slink">Bảng giá gói Slink</a>
      <a href="/lien-he">Liên hệ &amp; Hỗ trợ</a>
      <a href="/legal/terms">Điều khoản</a>
      <a href="/legal/privacy">Bảo mật</a>
      <a href="/legal/dpa">DPA</a>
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

  async function withVerifiedAdmin(auth, work) {
    return withUser(pool, auth.userId, async (client) => {
      await client.query("SELECT set_config('app.platform_session', $1, true)", [auth.tokenDigest.toString('hex')]);
      return work(client);
    });
  }

  async function callAdmin(auth, operation, args = {}) {
    try {
      return await withVerifiedAdmin(auth, async (client) => {
        const result = await client.query('SELECT public.platform_control_plane_admin($1, $2::jsonb) AS value', [operation, JSON.stringify(args)]);
        return result.rows[0].value;
      });
    } catch (error) {
      if (error.code === '42501') throw new ApiError(403, 'admin_role_forbidden', 'Phiên quản trị hết hạn hoặc không có quyền thực hiện thao tác này.');
      if (error.code === 'P0002') throw new ApiError(404, 'not_found', 'Không tìm thấy bản ghi.');
      if (error.code === '22023') throw new ApiError(400, 'invalid_input', 'Dữ liệu không hợp lệ. Kiểm tra lại các giá trị đã nhập.');
      throw error;
    }
  }

  async function callStore(client, operation, storeId, args = {}) {
    try {
      const result = await client.query('SELECT public.platform_control_plane_store($1, $2, $3::jsonb) AS value', [operation, storeId, JSON.stringify(args)]);
      return result.rows[0].value;
    } catch (error) {
      if (error.code === '42501') {
        if (operation === 'vietqr-order-create' || operation === 'vietqr-orders-list') {
          throw new ApiError(403, 'owner_required', 'Chỉ chủ cửa hàng được quản lý thanh toán gói.');
        }
        throw new ApiError(403, 'forbidden', 'Bạn không có quyền truy cập tài nguyên của cửa hàng này.');
      }
      if (error.code === 'P0002') throw new ApiError(404, error.message, 'Không tìm thấy mã khuyến mãi hoặc gói đã chọn.');
      if (error.code === '22023') {
        const messages = {
          invalid_promo: 'Mã khuyến mãi không hợp lệ hoặc đã hết lượt sử dụng.',
          promo_expired: 'Mã khuyến mãi đã hết hạn.',
          promo_not_started: 'Mã khuyến mãi chưa đến thời gian áp dụng.',
          promo_exhausted: 'Mã khuyến mãi đã hết lượt sử dụng.',
          vietqr_disabled: 'Thanh toán VietQR thủ công chưa được bật.',
        };
        throw new ApiError(400, messages[error.message] ? error.message : 'invalid_input', messages[error.message] || 'Thông tin yêu cầu không hợp lệ.');
      }
      throw error;
    }
  }

  // 1. Zero-Downtime ETag Bootstrap Endpoint
  app.get('/api/platform/bootstrap', async (request, reply) => {
    const config = await readPublicConfig(pool, 'public');
    const revision = computeConfigRevision(config);
    const etag = `"cfg-${revision}"`;
    const ifNoneMatch = String(request.headers['if-none-match'] || '');
    const etagMatches = ifNoneMatch.split(',').map((s) => s.trim().replace(/^W\//, '')).includes(etag);
    if (etagMatches) {
      return reply.code(304).header('etag', etag).send();
    }
    const vietqrCfg = config.vietqr?.value || DEFAULT_CONFIG_ENTRIES.vietqr;
    const rawTax = config['tax-rules']?.value || DEFAULT_CONFIG_ENTRIES['tax-rules'];
    const rawRemote = config['remote-config']?.value || DEFAULT_CONFIG_ENTRIES['remote-config'];
    return reply
      .header('etag', etag)
      .header('cache-control', 'no-cache')
      .send({
        revision,
        maintenance: config.maintenance?.value || { enabled: false, message: '' },
        banner: publicBanner(config),
        identity: config.identity?.value || {},
        pricing: sanitizePublicPricing(config.pricing?.value),
        flags: config.flags?.value || DEFAULT_CONFIG_ENTRIES.flags,
        featureFlags: sanitizePublicFeatureFlags(config['feature-flags']?.value),
        vietqrPublic: vietqrCfg.enabled ? vietqrCfg : { enabled: false },
        cmsHome: config['cms-home']?.value || DEFAULT_CONFIG_ENTRIES['cms-home'],
        taxRules: {
          rules: Array.isArray(rawTax.rules) ? rawTax.rules : [],
          reportHeaderNote: rawTax.reportHeaderNote || '',
        },
        remoteConfig: {
          maxImageUploadMb: rawRemote.maxImageUploadMb ?? 5,
          defaultTrialDays: rawRemote.defaultTrialDays ?? 14,
          pwaVersionNote: rawRemote.pwaVersionNote || '',
        },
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
    return withStore(pool, auth.userId, storeId, async (client) => ({ items: await callStore(client, 'announcements', storeId) }));
  });

  app.post('/api/stores/:storeId/promo-preview', async (request) => {
    const auth = await authenticate(pool, request, env);
    requireCsrf(request, env);
    const { storeId } = request.params;
    const code = String(request.body?.code || '').trim().toUpperCase();
    const amount = Number(request.body?.amountVnd || 0);
    if (!/^[A-Z0-9_-]{3,32}$/.test(code) || !Number.isSafeInteger(amount) || amount <= 0) {
      throw new ApiError(400, 'invalid_promo', 'Nhập mã khuyến mãi và số tiền hợp lệ.');
    }
    return withStore(pool, auth.userId, storeId, (client) => callStore(client, 'promo-preview', storeId, { code, amount }));
  });

  app.get('/api/stores/:storeId/vietqr-orders', async (request) => {
    const auth = await authenticate(pool, request, env);
    const { storeId } = request.params;
    return withStore(pool, auth.userId, storeId, async (client) => ({ items: await callStore(client, 'orders', storeId) }));
  });

  app.post('/api/stores/:storeId/vietqr-orders', async (request) => {
    const auth = await authenticate(pool, request, env);
    requireCsrf(request, env);
    const { storeId } = request.params;
    const months = Number(request.body?.months);
    const code = String(request.body?.promoCode || '').trim().toUpperCase() || null;
    const senderNote = String(request.body?.senderNote || '').trim().slice(0, 300);
    if (!Number.isInteger(months) || months < 1 || months > 60) {
      throw new ApiError(400, 'invalid_plan', 'Gói nâng cấp không hợp lệ.');
    }
    if (code && !/^[A-Z0-9_-]{3,32}$/.test(code)) throw new ApiError(400, 'invalid_promo', 'Mã khuyến mãi không hợp lệ.');
    return withStore(pool, auth.userId, storeId, (client) => callStore(client, 'create-order', storeId, { months, code, senderNote }));
  });

  // 4. Admin Global Search (Ctrl/Cmd + K)
  app.get('/api/platform/search', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const query = String(request.query.q || '').trim().slice(0, 80);
    if (!query) return { items: [] };
    const { stores, users, promos } = await callAdmin(auth, 'search', { query });
    return { items: [
      ...stores.map((s) => ({ kind: 'store', id: s.id, title: s.name, subtitle: 'Cửa hàng (' + s.status + ')' })),
      ...users.map((u) => ({ kind: 'user', id: u.id, title: u.email, subtitle: (u.name || 'Người dùng') + ' (' + u.status + ')' })),
      ...promos.map((p) => ({ kind: 'promo', id: p.code, title: 'Mã ' + p.code, subtitle: p.discount_value + (p.discount_type === 'percent' ? '%' : 'đ') })),
    ] };
  });

  app.get('/api/platform/stores/:id/detail', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã cửa hàng không hợp lệ.');
    return callAdmin(auth, 'store-detail', { storeId: id });
  });

  app.post('/api/platform/stores/:id/override', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã cửa hàng không hợp lệ.');
    const tags = Array.isArray(request.body?.tags) ? request.body.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean).slice(0, 20) : [];
    const crmNote = String(request.body?.crmNote || '').trim().slice(0, 2000);
    const featureOverrides = request.body?.featureOverrides && typeof request.body.featureOverrides === 'object' && !Array.isArray(request.body.featureOverrides)
      ? request.body.featureOverrides : {};
    await callAdmin(auth, 'store-override', { storeId: id, tags, crmNote, featureOverrides });
    return { saved: true };
  });

  app.post('/api/platform/stores/:id/impersonate', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã cửa hàng không hợp lệ.');
    const reason = String(request.body?.reason || '').trim();
    if (reason.length < 3 || reason.length > 500) throw new ApiError(400, 'reason_required', 'Nhập lý do hỗ trợ (từ 3 đến 500 ký tự).');
    return callAdmin(auth, 'impersonate', { storeId: id, reason });
  });

  app.post('/api/platform/impersonate/exit', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    return callAdmin(auth, 'impersonate-exit');
  });

  app.get('/api/platform/promos', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops', 'auditor']);
    return { items: await callAdmin(auth, 'promo-list') };
  });

  app.post('/api/platform/promos', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const code = String(request.body?.code || '').trim().toUpperCase();
    const discountType = request.body?.discountType === 'fixed' ? 'fixed' : 'percent';
    const discountValue = Number(request.body?.discountValue);
    const maxUses = request.body?.maxUses == null || request.body?.maxUses === '' ? null : Number(request.body.maxUses);
    const validUntil = request.body?.validUntil ? new Date(request.body.validUntil) : null;
    const note = String(request.body?.note || '').trim().slice(0, 240);
    if (!/^[A-Z0-9_-]{3,32}$/.test(code) || !Number.isSafeInteger(discountValue) || discountValue <= 0
      || (discountType === 'percent' && discountValue > 99)
      || (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 2147483647))
      || (validUntil && !Number.isFinite(validUntil.getTime()))) {
      throw new ApiError(400, 'invalid_promo', 'Kiểm tra mã, giá trị giảm, giới hạn sử dụng và thời hạn.');
    }
    await callAdmin(auth, 'promo-upsert', { code, discountType, discountValue, maxUses, validUntil, note });
    return { saved: true, code };
  });

  app.post('/api/platform/promos/:code/toggle', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const code = String(request.params.code || '').trim().toUpperCase();
    return callAdmin(auth, 'promo-toggle', { code });
  });

  app.get('/api/platform/vietqr-orders', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops', 'auditor']);
    return { items: await callAdmin(auth, 'vietqr-list') };
  });

  app.post('/api/platform/vietqr-orders/:id/review', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã đơn VietQR không hợp lệ.');
    const decision = request.body?.status === 'approved' ? 'approved' : request.body?.status === 'rejected' ? 'rejected' : null;
    const reviewNote = String(request.body?.note || '').trim().slice(0, 300);
    if (!decision) throw new ApiError(400, 'invalid_status', 'Chọn duyệt hoặc từ chối.');

    try {
      const reviewed = await withVerifiedAdmin(auth, async (client) => {
        const res = await client.query('SELECT public.platform_control_plane_review_vietqr($1, $2, $3) AS value', [id, decision, reviewNote]);
        return res.rows[0].value;
      });
      if (reviewed?.storeId) {
        sendLifecycleEmail(pool, env, decision === 'approved' ? 'payment_success' : 'payment_failed', {
          storeId: reviewed.storeId,
          reference: reviewed.transferRef || id,
          amountVnd: reviewed.amountVnd,
          months: reviewed.planMonths,
          channel: 'vietqr',
          reason: reviewNote || undefined,
          eventKey: `vietqr:${id}:${decision}`,
        }).catch(() => {});
      }
      return reviewed;
    } catch (error) {
      if (error.code === 'P0002') throw new ApiError(404, 'not_found', 'Không tìm thấy giao dịch VietQR.');
      if (error.code === '42501') throw new ApiError(403, 'admin_role_forbidden', 'Xác thực lại quyền quản trị.');
      if (error.code === '40001' && error.message === 'promo_reconciliation_required') {
        throw new ApiError(409, 'promo_reconciliation_required', 'Mã giảm giá đã hết hiệu lực hoặc hết lượt. Phiếu vẫn chờ xử lý. Nếu đã nhận tiền, hãy đối soát với khách trước khi quyết định.');
      }
      if (error.code === '40001') throw new ApiError(409, 'already_reviewed', 'Giao dịch này đã được xử lý.');
      throw error;
    }
  });

  app.get('/api/platform/announcements', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops', 'auditor']);
    return { items: await callAdmin(auth, 'announcement-list') };
  });

  app.post('/api/platform/announcements', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const title = String(request.body?.title || '').trim().slice(0, 160);
    const body = String(request.body?.body || '').trim().slice(0, 2000);
    const channel = ['in_app', 'banner', 'email'].includes(request.body?.channel) ? request.body.channel : 'in_app';
    const targetSegment = ['all', 'trial', 'pro', 'expiring_soon', 'store'].includes(request.body?.targetSegment) ? request.body.targetSegment : 'all';
    const storeId = targetSegment === 'store' ? String(request.body?.storeId || request.body?.targetStoreId || '') : null;
    if (!title || !body || (targetSegment === 'store' && !UUID.test(storeId))) {
      throw new ApiError(400, 'invalid_announcement', 'Nhập tiêu đề, nội dung và cửa hàng nhận nếu áp dụng.');
    }
    return { item: await callAdmin(auth, 'announcement-create', { title, body, channel, targetSegment, storeId }) };
  });

  async function saveConfig(auth, key, revision, value, reason) {
    const validated = validateConfig(key, revision, value);
    try {
      const result = await withVerifiedAdmin(auth, async (client) => {
        const res = await client.query('SELECT public.platform_control_plane_save_config($1, $2, $3::jsonb, $4) AS value',
          [key, revision, JSON.stringify(validated), reason]);
        return res.rows[0].value;
      });
      clearPublicConfigCache(pool);
      return result;
    } catch (error) {
      if (error.code === '40001') throw new ApiError(409, 'revision_conflict', 'Cấu hình vừa thay đổi. Tải lại trước khi lưu.');
      if (error.code === '42501') throw new ApiError(403, 'admin_role_forbidden', 'Xác thực lại quyền quản trị.');
      throw error;
    }
  }

  app.post('/api/platform/config/extended', async (request) => {
    const { auth } = await identifyAdmin(request, ['super']);
    const { key, revision, value, reason } = request.body || {};
    return saveConfig(auth, key, Number(revision ?? 0), value, String(reason || 'Cập nhật cấu hình'));
  });

  app.post('/api/platform/config/rollback', async (request) => {
    const { auth } = await identifyAdmin(request, ['super']);
    const eventId = String(request.body?.eventId || '');
    if (!UUID.test(eventId)) throw new ApiError(400, 'invalid_id', 'Mã nhật ký không hợp lệ.');
    const previous = await callAdmin(auth, 'config-history', { eventId });
    if (!previous?.key || previous.value == null) {
      throw new ApiError(400, 'rollback_unavailable', 'Chỉ có thể khôi phục bản ghi có cấu hình trước đó.');
    }
    const result = await saveConfig(auth, previous.key, previous.revision, previous.value, 'Khôi phục từ sự kiện ' + eventId);
    return { rolledBack: true, key: previous.key, result };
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

  app.get('/api/platform/ops/inspector', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'auditor']);
    return callAdmin(auth, 'inspector');
  });

  // 8. Support Tickets (Store & Admin)
  async function callStoreTicket(userId, operation, storeId, args = {}) {
    try {
      return await withUser(pool, userId, async (client) => {
        const res = await client.query('SELECT public.platform_store_tickets_rpc($1, $2, $3::jsonb) AS value', [operation, storeId, JSON.stringify(args)]);
        return res.rows[0].value;
      });
    } catch (error) {
      if (error.code === '42501') throw new ApiError(403, 'forbidden', 'Bạn không có quyền truy cập hỗ trợ của cửa hàng này.');
      if (error.code === 'P0002') throw new ApiError(404, 'not_found', 'Không tìm thấy yêu cầu hỗ trợ.');
      if (error.code === '22023') throw new ApiError(400, error.message || 'invalid_input', 'Thông tin yêu cầu hỗ trợ chưa hợp lệ hoặc đã đóng.');
      throw error;
    }
  }

  app.get('/api/stores/:storeId/support-tickets', async (request) => {
    const auth = await authenticate(pool, request, env);
    const { storeId } = request.params;
    if (!UUID.test(storeId)) throw new ApiError(400, 'invalid_store', 'Cửa hàng không hợp lệ.');
    return { items: await callStoreTicket(auth.userId, 'list', storeId) };
  });

  app.post('/api/stores/:storeId/support-tickets', async (request) => {
    const auth = await authenticate(pool, request, env);
    requireCsrf(request, env);
    const { storeId } = request.params;
    if (!UUID.test(storeId)) throw new ApiError(400, 'invalid_store', 'Cửa hàng không hợp lệ.');
    const item = await callStoreTicket(auth.userId, 'create', storeId, {
      category: request.body?.category,
      subject: request.body?.subject,
      body: request.body?.body,
      priority: request.body?.priority,
    });
    return { item };
  });

  app.post('/api/stores/:storeId/support-tickets/:ticketId/reply', async (request) => {
    const auth = await authenticate(pool, request, env);
    requireCsrf(request, env);
    const { storeId, ticketId } = request.params;
    if (!UUID.test(storeId) || !UUID.test(ticketId)) throw new ApiError(400, 'invalid_id', 'Mã cửa hàng hoặc yêu cầu không hợp lệ.');
    const item = await callStoreTicket(auth.userId, 'reply', storeId, { ticketId, body: request.body?.body });
    return { item };
  });

  app.get('/api/platform/support-tickets', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const status = request.query?.status ? String(request.query.status) : null;
    const items = await withVerifiedAdmin(auth, async (client) => {
      const res = await client.query('SELECT public.platform_admin_tickets_rpc($1, $2::jsonb) AS value', ['list', JSON.stringify({ status })]);
      return res.rows[0].value;
    });
    return { items };
  });

  app.post('/api/platform/support-tickets/:id/reply', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã ticket không hợp lệ.');
    const item = await withVerifiedAdmin(auth, async (client) => {
      const res = await client.query('SELECT public.platform_admin_tickets_rpc($1, $2::jsonb) AS value', ['reply', JSON.stringify({
        ticketId: id,
        body: request.body?.body,
        nextStatus: request.body?.nextStatus,
        assignedTo: request.body?.assignedTo,
      })]);
      return res.rows[0].value;
    });
    return { item };
  });

  app.post('/api/platform/support-tickets/:id/status', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'ops']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã ticket không hợp lệ.');
    const item = await withVerifiedAdmin(auth, async (client) => {
      const res = await client.query('SELECT public.platform_admin_tickets_rpc($1, $2::jsonb) AS value', ['update', JSON.stringify({
        ticketId: id,
        nextStatus: request.body?.status,
        assignedTo: request.body?.assignedTo,
      })]);
      return res.rows[0].value;
    });
    return { item };
  });

  // 9. SaaS Finance & Infrastructure Cost Ledger
  app.get('/api/platform/saas-finance', async (request) => {
    const { auth } = await identifyAdmin(request, ['super', 'auditor']);
    return withVerifiedAdmin(auth, async (client) => {
      const res = await client.query('SELECT public.platform_admin_finance_rpc($1, $2::jsonb) AS value', ['summary', '{}']);
      return res.rows[0].value;
    });
  });

  app.post('/api/platform/saas-finance/costs', async (request) => {
    const { auth } = await identifyAdmin(request, ['super']);
    const vendor = String(request.body?.vendor || '').trim();
    if (!vendor) throw new ApiError(400, 'invalid_vendor', 'Nhập tên nhà cung cấp hạ tầng.');
    return withVerifiedAdmin(auth, async (client) => {
      const res = await client.query('SELECT public.platform_admin_finance_rpc($1, $2::jsonb) AS value', ['upsert-cost', JSON.stringify({
        id: request.body?.id || null,
        vendor,
        category: request.body?.category || 'hosting',
        cycle: request.body?.cycle || 'monthly',
        amountVnd: Number(request.body?.amountVnd || 0),
        billingDay: request.body?.billingDay ? Number(request.body.billingDay) : null,
        ownerEmail: String(request.body?.ownerEmail || '').trim(),
        note: String(request.body?.note || '').trim(),
      })]);
      return res.rows[0].value;
    });
  });

  app.post('/api/platform/saas-finance/costs/:id/delete', async (request) => {
    const { auth } = await identifyAdmin(request, ['super']);
    const { id } = request.params;
    if (!UUID.test(id)) throw new ApiError(400, 'invalid_id', 'Mã chi phí không hợp lệ.');
    return withVerifiedAdmin(auth, async (client) => {
      const res = await client.query('SELECT public.platform_admin_finance_rpc($1, $2::jsonb) AS value', ['delete-cost', JSON.stringify({ id })]);
      return res.rows[0].value;
    });
  });

}

module.exports = { registerControlPlaneRoutes, renderGuidesHtml };
