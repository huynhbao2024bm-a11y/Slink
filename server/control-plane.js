'use strict';

const {
  ApiError, authenticate, authenticateAdmin, requireCsrf,
} = require('./auth');
const { createHash } = require('node:crypto');
const { requireKey, reserveIdempotency, saveResponse } = require('./stock-request');
const { withStore, withUser } = require('./db');
const {
  DOCUMENTS, DEFAULT_CONFIG_ENTRIES, validateConfig, readPublicConfig,
  clearPublicConfigCache, publicBanner, sanitizePublicPricing, sanitizePublicFeatureFlags,
  computeConfigRevision, checkSubscriptionPlan,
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

const GUIDE_MODEL_CARDS = [
  {
    id: 'model-cafe',
    title: 'Quán cà phê / Đồ uống',
    badge: 'F&B · Bar',
    summary: 'Gọi món nhanh tại quầy hoặc mã QR tại bàn, đẩy đơn thẳng ra màn hình pha chế (Bar) và trừ định lượng nguyên liệu tự động.',
    body: '1. Tạo thực đơn đồ uống, topping và công thức định lượng nguyên liệu.\n2. Thu ngân nhận đơn tại quầy hoặc khách quét QR tại bàn; màn hình Bar cập nhật trạng thái pha chế theo thời gian thực.\n3. Cuối ca đối chiếu tiền mặt, chuyển khoản VietQR và chi phí trong ngày.',
  },
  {
    id: 'model-restaurant',
    title: 'Nhà hàng phục vụ bàn',
    badge: 'Sơ đồ bàn · KDS',
    summary: 'Quản lý sơ đồ khu vực bàn, đặt bàn trước, tách/gộp bàn và gửi phiếu chế biến xuống bếp (KDS) theo lượt phục vụ.',
    body: '1. Thiết lập khu vực và sơ đồ bàn trống, đang phục vụ hoặc đã đặt trước.\n2. Phục vụ chọn bàn, gọi thêm món nhiều đợt vào cùng hóa đơn và đẩy lệnh xuống bếp (KDS).\n3. Tách, gộp hoặc chuyển bàn linh hoạt và thanh toán gộp nhiều hình thức kèm VietQR.',
  },
  {
    id: 'model-hotel',
    title: 'Khách sạn / Lưu trú',
    badge: 'Phòng · Buồng',
    summary: 'Theo dõi sơ đồ phòng 4 trạng thái, tính giá theo giờ, qua đêm hoặc dài ngày và điều phối buồng phòng đồng bộ.',
    body: '1. Quản lý hạng phòng và bảng giá theo giờ, qua đêm, dài ngày trên cùng một giao diện.\n2. Tiếp tân thao tác nhận phòng, thêm phụ thu/minibar, trả phòng và in hóa đơn rõ tiền cọc.\n3. Bộ phận buồng phòng cập nhật trạng thái Cần dọn / Sẵn sàng ngay khi khách trả phòng.',
  },
  {
    id: 'model-fashion',
    title: 'Shop thời trang / Bán lẻ',
    badge: 'Màu × Size · Tem',
    summary: 'Quản lý biến thể Màu × Size, in tem mã vạch, nhận đặt cọc giữ hàng, xử lý đổi trả và tra cứu bảo hành Serial/IMEI.',
    body: '1. Sinh ma trận biến thể Màu sắc × Kích cỡ hàng loạt và in tem mã vạch dán sản phẩm.\n2. Bán nhanh tại quầy POS, nhận đặt cọc giữ hàng hoặc điều chuyển hàng giữa các chi nhánh.\n3. Xử lý đổi trả hoàn tiền minh bạch và theo dõi mã Serial/IMEI cho mặt hàng giá trị cao.',
  },
  {
    id: 'model-wholesale',
    title: 'Đại lý / Bán sỉ',
    badge: 'B2B · Công nợ',
    summary: 'Lên báo giá theo bảng giá cấp đại lý, giao hàng nhiều đợt và kiểm soát hạn mức, tuổi nợ phải thu chính xác.',
    body: '1. Cấu hình bảng giá chiết khấu theo nhóm đại lý và bậc số lượng.\n2. Lập báo giá nhanh, chuyển thành đơn bán sỉ và ghi nhận xuất kho giao hàng nhiều đợt.\n3. Theo dõi hạn mức tín dụng và báo cáo tuổi nợ 0–30 / 31–60 / >60 ngày.',
  },
];

function renderGuidesHtml(guides, identity, origin) {
  const title = guides?.title || DEFAULT_CONFIG_ENTRIES.guides.title;
  const subtitle = guides?.subtitle || DEFAULT_CONFIG_ENTRIES.guides.subtitle;
  const categories = Array.isArray(guides?.categories) && guides.categories.length
    ? guides.categories
    : DEFAULT_CONFIG_ENTRIES.guides.categories;
  const email = identity?.email || 'hotro@slink.com.vn';
  const baseOrigin = origin ? origin.replace(/\/+$/, '') : '';
  const canonical = baseOrigin ? `${baseOrigin}/huong-dan` : '';
  const seoTitle = title === DEFAULT_CONFIG_ENTRIES.guides.title
    ? 'Hướng dẫn sử dụng Slink cho 5 mô hình bán hàng | Slink'
    : `${title} — Slink`;
  const seoDescription = subtitle === DEFAULT_CONFIG_ENTRIES.guides.subtitle
    ? 'Hướng dẫn sử dụng Slink từ A-Z cho Quán cà phê, Nhà hàng, Khách sạn, Shop thời trang và Đại lý bán sỉ: bán hàng POS, tồn kho, sổ quỹ VND và in bill.'
    : subtitle;
  const ogImage = baseOrigin ? `${baseOrigin}/assets/slink-og-cover.png` : '/assets/slink-og-cover.png';

  const modelCardsHtml = `
    <section class="guide-cat" data-cat="business-models">
      <h2>Hướng dẫn vận hành 5 mô hình kinh doanh trên Slink</h2>
      <div class="guide-grid">
        ${GUIDE_MODEL_CARDS.map((m) => `
          <article class="guide-card" id="${esc(m.id)}" data-search="${esc(('5 mô hình kinh doanh ' + m.title + ' ' + m.summary + ' ' + m.body).toLowerCase())}">
            <div class="guide-head">
              <h3>${esc(m.title)}</h3>
              <span class="guide-badge">${esc(m.badge)}</span>
            </div>
            <p class="guide-summary">${esc(m.summary)}</p>
            <div class="guide-body">${esc(m.body)}</div>
          </article>`).join('')}
      </div>
    </section>`;

  const sectionsHtml = modelCardsHtml + categories.map((cat) => `
    <section class="guide-cat" data-cat="${esc(cat.id)}">
      <h2>${esc(cat.name)}</h2>
      <div class="guide-grid">
        ${(cat.articles || []).map((a) => `
          <article class="guide-card" data-search="${esc((cat.name + ' ' + a.title + ' ' + a.summary + ' ' + a.body).toLowerCase())}">
            <div class="guide-head">
              <h3>${esc(a.title)}</h3>
              ${a.shortcut ? `<span class="guide-badge">${esc(a.shortcut)}</span>` : ''}
            </div>
            <p class="guide-summary">${esc(a.summary)}</p>
            <div class="guide-body">${esc(a.body)}</div>
          </article>`).join('')}
      </div>
    </section>`).join('');

  const howToSteps = [
    ...GUIDE_MODEL_CARDS.map((m) => ({
      '@type': 'HowToStep',
      name: m.title,
      text: `${m.summary} ${m.body.replace(/\n+/g, ' ')}`,
      url: canonical ? `${canonical}#${m.id}` : undefined,
    })),
    ...categories.flatMap((cat) => (cat.articles || []).map((a) => ({
      '@type': 'HowToStep',
      name: `${cat.name}: ${a.title}`,
      text: `${a.summary} ${a.body}`,
    }))),
  ];

  const jsonLd = canonical ? {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Trang chủ', item: `${baseOrigin}/` },
          { '@type': 'ListItem', position: 2, name: 'Hướng dẫn sử dụng', item: canonical },
        ],
      },
      {
        '@type': 'Article',
        headline: title,
        description: seoDescription,
        inLanguage: 'vi',
        mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
        author: { '@type': 'Organization', name: 'Slink', url: `${baseOrigin}/` },
        publisher: {
          '@type': 'Organization',
          name: 'Slink',
          url: `${baseOrigin}/`,
          logo: { '@type': 'ImageObject', url: `${baseOrigin}/assets/slink-icon-512.png` },
        },
        image: ogImage,
      },
      {
        '@type': 'HowTo',
        name: 'Hướng dẫn thiết lập và vận hành 5 mô hình kinh doanh trên Slink',
        description: seoDescription,
        inLanguage: 'vi',
        step: howToSteps,
      },
    ],
  } : null;

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#0F6B4E" />
  <title>${esc(seoTitle)}</title>
  <meta name="description" content="${esc(seoDescription)}" />
  <meta name="robots" content="index,follow" />
  <meta property="og:type" content="article" />
  <meta property="og:locale" content="vi_VN" />
  <meta property="og:site_name" content="Slink" />
  <meta property="og:title" content="${esc(seoTitle)}" />
  <meta property="og:description" content="${esc(seoDescription)}" />
  ${canonical ? `<meta property="og:url" content="${esc(canonical)}" />\n  <link rel="canonical" href="${esc(canonical)}" />\n  <link rel="alternate" hreflang="vi-VN" href="${esc(canonical)}" />\n  <link rel="alternate" hreflang="x-default" href="${esc(canonical)}" />` : ''}
  <meta property="og:image" content="${esc(ogImage)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="Trung tâm Hướng dẫn Sử dụng phần mềm bán hàng đa mô hình Slink" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(seoTitle)}" />
  <meta name="twitter:description" content="${esc(seoDescription)}" />
  <meta name="twitter:image" content="${esc(ogImage)}" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  ${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
  <style>
    body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#F5F6F8;color:#1D1D1F;line-height:1.6}
    .wrap{max-width:1040px;margin:0 auto;padding:28px 18px 48px}
    .breadcrumb{display:flex;gap:8px;align-items:center;font-size:13px;color:#55585E;margin-bottom:14px}
    .breadcrumb a{color:#0F6B4E;font-weight:600;text-decoration:none}
    .hero{background:rgba(255,255,255,.82);backdrop-filter:blur(16px);border:1px solid rgba(190,198,208,.55);border-radius:16px;padding:24px;margin-bottom:20px}
    h1{margin:0 0 6px;font-size:26px}
    .sub{margin:0 0 14px;color:#55585E;font-size:15px}
    .search{width:100%;box-sizing:border-box;padding:11px 14px;border:1px solid #CFD5DE;border-radius:10px;font-size:15px;background:#fff}
    .guide-cat{margin-top:24px}
    .guide-cat h2{font-size:18px;margin:0 0 12px;color:#1D1D1F}
    .guide-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(290px,100%),1fr));gap:14px}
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
    <nav class="breadcrumb" aria-label="Đường dẫn">
      <a href="/">Trang chủ Slink</a>
      <span aria-hidden="true">›</span>
      <span aria-current="page">Hướng dẫn sử dụng</span>
    </nav>
    <header class="hero">
      <h1>${esc(title)}</h1>
      <p class="sub">${esc(subtitle)}</p>
      <input id="guide-q" class="search" type="search" placeholder="Tìm hướng dẫn nhanh (VD: cà phê, nhà hàng, khách sạn, thời trang, bán sỉ, in bill, TT152, VietQR)..." aria-label="Tìm hướng dẫn" />
    </header>
    <div id="guide-list">${sectionsHtml}</div>
    <p id="guide-empty" role="status" hidden>Không tìm thấy hướng dẫn phù hợp.</p>
    <nav class="nav" aria-label="Liên kết hữu ích Slink">
      <a href="/">← Quay lại Slink POS</a>
      <a href="/lien-he">Liên hệ &amp; Hỗ trợ</a>
      <a href="/legal/terms">Điều khoản sử dụng</a>
      <a href="/legal/privacy">Chính sách bảo mật</a>
      <a href="/legal/payment-policy">Chính sách thanh toán</a>
      <a href="/legal/service-policy">Cam kết dịch vụ SLA</a>
      <a href="/legal/dpa">Thỏa thuận DPA</a>
      <a href="/goi-slink">Bảng giá gói Slink</a>
      <span style="color:#666">Hỗ trợ: ${esc(email)}</span>
    </nav>
  </main>
  <script src="/guides.js" defer></script>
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
        if (operation === 'create-order' || operation === 'orders') {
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
          maxImageUploadMb: Math.min(8, rawRemote.maxImageUploadMb ?? 8),
          defaultTrialDays: config.pricing?.value?.trialDays ?? 14,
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
    const tier = request.body?.tier == null || request.body?.tier === '' ? 'pro' : String(request.body.tier).trim().toLowerCase();
    const planCode = request.body?.planCode ? String(request.body.planCode).trim().toLowerCase() : null;
    const code = String(request.body?.promoCode || '').trim().toUpperCase() || null;
    const senderNote = String(request.body?.senderNote || '').trim().slice(0, 300);
    if (!Number.isInteger(months) || months < 1 || months > 60 || !['pro', 'business'].includes(tier)) {
      throw new ApiError(400, 'invalid_plan', 'Gói nâng cấp không hợp lệ.');
    }
    if (planCode && !/^[a-z0-9_-]{2,40}$/.test(planCode)) {
      throw new ApiError(400, 'invalid_plan', 'Mã gói không hợp lệ.');
    }
    if (code && !/^[A-Z0-9_-]{3,32}$/.test(code)) throw new ApiError(400, 'invalid_promo', 'Mã khuyến mãi không hợp lệ.');
    const { expectedAmount } = request.body;
    const key = request.headers['idempotency-key'] === undefined ? null : requireKey(request);
    const selection = { months, tier, planCode, code, senderNote };
    return withStore(pool, auth.userId, storeId, async client => {
      if (key) {
        const digest = createHash('sha256').update(JSON.stringify(['subscription-vietqr', selection, expectedAmount])).digest();
        const saved = await reserveIdempotency(client, storeId, auth.userId, key, digest);
        if (saved) {
          // Re-check ownership and status rather than replaying payment instructions for a closed order.
          const orders = await callStore(client, 'orders', storeId);
          const order = orders.find(item => item.id === saved.body.order.id);
          if (!order || order.status !== 'pending') {
            throw new ApiError(409, 'subscription_order_closed', 'Yêu cầu đã thay đổi. Hãy kiểm tra lịch sử giao dịch.');
          }
          return saved.body;
        }
      }
      await checkSubscriptionPlan(client, { months, tier, planCode });
      const result = await callStore(client, 'create-order', storeId, selection);
      if (expectedAmount !== undefined && expectedAmount !== Number(result.order.amount_vnd)) {
        throw new ApiError(409, 'subscription_price_changed', 'Giá hoặc ưu đãi đã thay đổi. Hãy tải lại bảng giá.');
      }
      if (key) await saveResponse(client, storeId, auth.userId, key, 200, result);
      return result;
    });
  });

  // 4. Admin Global Search (Ctrl/Cmd + K)
  app.get('/api/platform/search', async (request) => {
    const { auth, role } = await identifyAdmin(request, ['super', 'ops', 'auditor']);
    const query = String(request.query.q || '').trim().slice(0, 80);
    if (!query) return { items: [] };
    const { stores, users, promos } = await callAdmin(auth, 'search', { query });
    return { items: [
      ...stores.map((s) => ({ kind: 'store', id: s.id, title: s.name, subtitle: 'Cửa hàng (' + s.status + ')' })),
      ...(role === 'super' ? users : []).map((u) => ({ kind: 'user', id: u.id, title: u.email, subtitle: (u.name || 'Người dùng') + ' (' + u.status + ')' })),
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
    const featureOverrides = request.body?.featureOverrides;
    if (!featureOverrides || typeof featureOverrides !== 'object' || Array.isArray(featureOverrides) ||
        Object.entries(featureOverrides).some(([key, enabled]) =>
          !Object.hasOwn(DEFAULT_CONFIG_ENTRIES['feature-flags'], key) || typeof enabled !== 'boolean')) {
      throw new ApiError(400, 'invalid_feature_override', 'Kiểm tra quyền sử dụng tính năng của cửa hàng.');
    }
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
    return withVerifiedAdmin(auth, async client => {
      const result = await client.query('SELECT public.platform_admin_vietqr_queue() AS items');
      return result.rows[0];
    });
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
    const targetSegment = request.body?.targetSegment ?? 'all';
    if (!['all', 'trial', 'pro', 'expiring_soon', 'store'].includes(targetSegment)) {
      throw new ApiError(400, 'invalid_announcement', 'Chọn nhóm cửa hàng nhận thông báo.');
    }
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
