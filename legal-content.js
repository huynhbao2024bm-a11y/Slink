(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SlinkLegalContent = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const LAST_UPDATED = '03/12/2026';
  const LAST_UPDATED_ISO = '2026-12-03';

  const TERMS_SECTIONS = [
    {
      title: '1. Phạm vi dịch vụ',
      body: 'Slink cung cấp phần mềm quản lý bán hàng POS, tồn kho đa chi nhánh, sổ quỹ và công nợ bằng số nguyên VND cho cửa hàng tại Việt Nam.',
    },
    {
      title: '2. Tài khoản & phân quyền',
      body: 'Chủ cửa hàng quản lý tài khoản, phân quyền 5 vai trò và chịu trách nhiệm đối với các thao tác phát sinh từ nhân viên được cấp quyền.',
    },
    {
      title: '3. Toàn vẹn dữ liệu & VietQR',
      body: 'Dữ liệu bán hàng được lưu theo VND nguyên trên máy chủ. Mã VietQR tại quầy chuyển khoản trực tiếp vào tài khoản cửa hàng khai báo; Slink không giữ tiền hộ.',
    },
    {
      title: '4. Hóa đơn điện tử & thuế',
      body: 'Biên nhận in từ Slink phục vụ đối chiếu nội bộ. Việc lập hóa đơn điện tử thực hiện theo Nghị định 254/2026/NĐ-CP (hiệu lực từ 01/07/2026) thông qua nhà cung cấp HĐĐT kết nối hợp lệ.',
    },
    {
      title: '5. Ngừng sử dụng',
      body: 'Chủ cửa hàng có thể xuất toàn bộ dữ liệu bất kỳ lúc nào trong Cài đặt hoặc yêu cầu đóng tài khoản qua kênh hỗ trợ chính thức.',
    },
  ];

  const PRIVACY_SECTIONS = [
    {
      title: '1. Tuân thủ Luật Bảo vệ dữ liệu cá nhân 2026',
      body: 'Slink xử lý dữ liệu cá nhân theo Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15 và Nghị định 356/2025/NĐ-CP (hiệu lực 01/01/2026), bảo đảm minh bạch và đúng mục đích vận hành.',
    },
    {
      title: '2. Dữ liệu thu thập & mục đích',
      body: 'Chỉ thu thập thông tin đăng nhập (tên, email, mật khẩu băm), cấu hình cửa hàng và dữ liệu nghiệp vụ do bạn nhập để đồng bộ POS, xác thực tài khoản và sao lưu. Slink không bán hay chia sẻ dữ liệu kinh doanh cho bên thứ ba.',
    },
    {
      title: '3. Bảo vệ kỹ thuật & lưu trữ',
      body: 'Mã hóa HTTPS/TLS, cô lập dữ liệu từng cửa hàng bằng Postgres Row-Level Security (RLS), chống CSRF và mã hóa sao lưu AES-256-GCM. Hạ tầng dữ liệu sử dụng Supabase, Render và Resend (xem chi tiết tại Thỏa thuận xử lý dữ liệu /legal/dpa).',
    },
    {
      title: '4. Quyền xuất & xóa dữ liệu',
      body: 'Chủ cửa hàng có thể tự xuất dữ liệu hoặc gửi yêu cầu xóa tài khoản/dữ liệu cá nhân; Slink tiếp nhận, xác minh chủ sở hữu và xử lý tối đa trong 72 giờ làm việc.',
    },
  ];

  const PAYMENT_POLICY_SECTIONS = [
    {
      title: '1. Dùng thử & quy tắc khi hết hạn',
      body: 'Cửa hàng mới có 14 ngày dùng thử miễn phí. Khi gói Trial/Pro hết hạn, Slink áp dụng 3 ngày ân hạn; sau 3 ngày hệ thống tự động chuyển về gói Miễn phí, giữ nguyên toàn bộ dữ liệu vô thời hạn và chỉ giới hạn tính năng nâng cao.',
    },
    {
      title: '2. Phương thức thanh toán',
      body: 'Hỗ trợ payOS (kích hoạt tự động ngay khi nhận webhook) và chuyển khoản VietQR thủ công theo mã tham chiếu (đối soát kích hoạt trong 15–60 phút làm việc).',
    },
    {
      title: '3. Hoàn tiền & chứng từ',
      body: 'Hoàn 100% trong 7 ngày đầu nếu phát sinh lỗi kỹ thuật nghiêm trọng từ Slink không khắc phục được trong 48 giờ, hoặc hoàn phần chênh lệch nếu chuyển thừa. Hóa đơn/chứng từ tuân thủ Nghị định 254/2026/NĐ-CP.',
    },
  ];

  const SERVICE_POLICY_SECTIONS = [
    {
      title: '1. Vận hành đa thiết bị & Offline POS',
      body: 'Slink hoạt động trên Web PWA và Android 10+, hỗ trợ lưu đơn ngoại tuyến và tự động đồng bộ khi có mạng.',
    },
    {
      title: '2. Cam kết hỗ trợ (SLA)',
      body: 'Giờ hỗ trợ: 08:30–21:00 (Thứ 2 – Chủ nhật). Thời gian phản hồi lần đầu ≤ 4 giờ làm việc; sự cố thanh toán hoặc gián đoạn hệ thống ≤ 1 giờ.',
    },
    {
      title: '3. Bảo trì định kỳ',
      body: 'Slink thông báo trước trên banner ứng dụng và email khi có lịch bảo trì nâng cấp hệ thống.',
    },
  ];

  const DPA_SECTIONS = [
    {
      title: '1. Phân định vai trò (Luật 91/2025/QH15)',
      body: 'Chủ cửa hàng là Bên kiểm soát dữ liệu đối với thông tin khách hàng, nhân viên và giao dịch của cửa hàng. Slink đóng vai trò Bên xử lý dữ liệu, chỉ xử lý trong phạm vi cần thiết để cung cấp phần mềm.',
    },
    {
      title: '2. Nhà cung cấp hạ tầng phụ (Sub-processors)',
      body: 'Slink sử dụng Supabase (cơ sở dữ liệu PostgreSQL), Render (máy chủ ứng dụng) và Resend (email giao dịch). Trường hợp dữ liệu lưu trữ trên máy chủ ngoài Việt Nam, Slink thực hiện đánh giá tác động chuyển dữ liệu xuyên biên giới theo quy định.',
    },
    {
      title: '3. Ứng phó sự cố & hoàn trả dữ liệu',
      body: 'Khi phát sinh sự cố rò rỉ dữ liệu, Slink thông báo cho chủ cửa hàng và cơ quan chức năng trong thời hạn luật định. Khi chấm dứt dịch vụ, chủ cửa hàng được xuất toàn bộ dữ liệu trước khi xóa khỏi hệ thống.',
    },
  ];

  const LEGAL_META = {
    terms: { title: 'Điều khoản sử dụng Slink', docTitle: 'Điều khoản sử dụng — Slink', description: 'Điều khoản sử dụng phần mềm bán hàng POS, tồn kho và sổ quỹ Slink.', sections: TERMS_SECTIONS },
    privacy: { title: 'Chính sách bảo vệ dữ liệu cá nhân', docTitle: 'Bảo mật & DLCN — Slink', description: 'Chính sách bảo vệ dữ liệu cá nhân Slink theo Luật 91/2025/QH15 và NĐ 356/2025/NĐ-CP.', sections: PRIVACY_SECTIONS },
    'payment-policy': { title: 'Chính sách thanh toán & hoàn tiền', docTitle: 'Chính sách thanh toán — Slink', description: 'Quy định payOS, VietQR, 3 ngày ân hạn và hoàn tiền minh bạch.', sections: PAYMENT_POLICY_SECTIONS },
    'service-policy': { title: 'Chính sách cung cấp dịch vụ & SLA', docTitle: 'Chính sách dịch vụ — Slink', description: 'Cam kết vận hành SaaS, Offline POS và SLA hỗ trợ của Slink.', sections: SERVICE_POLICY_SECTIONS },
    dpa: { title: 'Thỏa thuận xử lý dữ liệu (DPA)', docTitle: 'Thỏa thuận xử lý dữ liệu (DPA) — Slink', description: 'Phân định trách nhiệm Bên kiểm soát / Bên xử lý dữ liệu và hạ tầng lưu trữ Slink.', sections: DPA_SECTIONS },
  };

  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderLegalSectionsHtml(kind) {
    const meta = LEGAL_META[kind] || LEGAL_META.terms;
    return `<div class='legal-doc'>
      <p class='muted' style='margin:0 0 12px'>Cập nhật lần cuối: ${esc(LAST_UPDATED)}</p>
      ${meta.sections.map((s) => `<section class='legal-section'><h3>${esc(s.title)}</h3><p>${esc(s.body)}</p></section>`).join('')}
    </div>`;
  }

  function renderStandaloneLegalPage(kind, options) {
    const meta = LEGAL_META[kind] || LEGAL_META.terms;
    const pathSegment = '/legal/' + (LEGAL_META[kind] ? kind : 'terms');
    const title = options?.published ? options.title + ' — Slink' : meta.docTitle;
    const heading = options?.published ? options.title : meta.title;
    const description = meta.description;
    const rawOrigin = options && typeof options.origin === 'string' ? options.origin.replace(/\/+$/, '') : '';
    const canonicalUrl = rawOrigin ? `${rawOrigin}${pathSegment}` : '';
    const identity = options?.identity || {};
    const identityParts = [identity.legalName, identity.registrationNumber ? `Mã số: ${identity.registrationNumber}` : '', identity.address, identity.phone ? `Hotline: ${identity.phone}` : '', identity.email].filter(Boolean);
    const navLinks = Object.entries(LEGAL_META)
      .filter(([k]) => k !== kind)
      .map(([k, item]) => `<a href="/legal/${k}">${esc(item.title)}</a>`)
      .join('');
    return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#0F6B4E" />
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="index,follow" />
  <meta property="og:type" content="article" />
  <meta property="og:locale" content="vi_VN" />
  <meta property="og:site_name" content="Slink" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  ${canonicalUrl ? `<meta property="og:url" content="${esc(canonicalUrl)}" />\n  <link rel="canonical" href="${esc(canonicalUrl)}" />` : ''}
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <title>${esc(title)}</title>
  ${canonicalUrl ? `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: title,
    description,
    url: canonicalUrl,
    inLanguage: 'vi',
    dateModified: options?.published?.updatedAt || LAST_UPDATED_ISO,
    isPartOf: { '@type': 'WebSite', name: 'Slink', url: `${rawOrigin}/` },
  }).replace(/</g, '\\u003c')}</script>` : ''}
  <style>
    body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f7f8f6;color:#1b2621;line-height:1.6}
    main{max-width:760px;margin:32px auto;padding:28px 24px;background:#fff;border:1px solid #e2e8e4;border-radius:14px}
    h1{margin:0 0 8px;font-size:24px;color:#123f35}
    h3{margin:18px 0 6px;font-size:16px;color:#123f35}
    p{margin:0 0 10px;font-size:14.5px;color:#33423b}
    .muted{color:#64746c;font-size:13px}
    .nav{display:flex;gap:14px;flex-wrap:wrap;margin-top:24px;padding-top:16px;border-top:1px solid #e6ece8}
    a{color:#185c46;font-weight:600;text-decoration:none}
    a:hover{text-decoration:underline}
  </style>
</head>
<body>
  <main>
    <h1>${esc(heading)}</h1>
    ${options?.published ? `<div class="legal-doc"><p>Phiên bản ${esc(options.published.revision)} · ${esc(options.published.updatedAt?.slice(0,10))}</p>${typeof options.publishedMarkup === 'string' ? `<div style="overflow-wrap:anywhere">${options.publishedMarkup}</div>` : `<div style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(options.published.value.body)}</div>`}</div>` : renderLegalSectionsHtml(kind)}
    ${identityParts.length ? `<p class="muted" style="margin-top:18px;padding-top:12px;border-top:1px solid #e6ece8">${esc(identityParts.join(' · '))}</p>` : ''}
    <nav class="nav">
      <a href="/">← Quay lại Slink</a>
      <a href="/huong-dan">Hướng dẫn sử dụng</a>
      ${navLinks}
    </nav>
  </main>
</body>
</html>`;
  }

  function renderStandaloneContactPage(options) {
    const opts = options || {};
    const origin = String(opts.origin || '').replace(/\/+$/, '');
    const identity = opts.identity || {};
    const supportEmail = identity.email || 'support@slink.com.vn';
    const canonical = origin ? `<link rel="canonical" href="${esc(origin + '/lien-he')}">` : '';
    return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Liên hệ &amp; Hỗ trợ — Slink</title>
  <meta name="description" content="Kênh liên hệ hỗ trợ kỹ thuật, thanh toán và hợp tác kinh doanh chính thức của Slink.">
  ${canonical}
  <link rel="icon" href="/favicon.ico" sizes="any">
  <style>
    body{margin:0;background:#f4f7f5;color:#111d18;font:15px/1.65 system-ui,-apple-system,Segoe UI,sans-serif}
    main{max-width:740px;margin:0 auto;padding:32px 18px 48px}
    h1{margin:0 0 8px;font-size:26px;line-height:1.25}
    .card{background:#fff;border:1px solid #d5e0d9;border-radius:14px;padding:16px 18px;margin-top:14px}
    .card h2{margin:0 0 6px;font-size:16px}
    .nav{display:flex;gap:14px;flex-wrap:wrap;margin-top:24px;font-size:14px}
    a{color:#1b634b;font-weight:600;text-decoration:none}
    a:hover{text-decoration:underline}
  </style>
</head>
<body>
  <main>
    <h1>Liên hệ &amp; Hỗ trợ Slink</h1>
    <p style="margin:0;color:#4f6159">Giờ làm việc: 08:30 – 21:00 (Thứ 2 – Chủ nhật) · Phản hồi lần đầu ≤ 4 giờ · Sự cố thanh toán/hệ thống ≤ 1 giờ.</p>
    <section class="card">
      <h2>Kênh tiếp nhận chính thức</h2>
      <p>Hỗ trợ kỹ thuật &amp; Thanh toán: <a href="mailto:${esc(supportEmail)}">${esc(supportEmail)}</a></p>
      <p>Hợp tác kinh doanh: <a href="mailto:business@slink.com.vn">business@slink.com.vn</a></p>
      ${identity.phone ? `<p>Điện thoại: <strong>${esc(identity.phone)}</strong></p>` : ''}
      ${identity.zalo ? `<p>Zalo CSKH: <a href="${esc(identity.zalo)}" rel="noreferrer">${esc(identity.zalo)}</a></p>` : ''}
      ${identity.fanpage ? `<p>Fanpage: <a href="${esc(identity.fanpage)}" rel="noreferrer">${esc(identity.fanpage)}</a></p>` : ''}
      ${identity.address ? `<p>Địa chỉ: ${esc(identity.address)}</p>` : ''}
    </section>
    <nav class="nav">
      <a href="/">← Quay lại Slink</a>
      <a href="/huong-dan">Hướng dẫn sử dụng</a>
      <a href="/legal/privacy">Bảo mật &amp; DLCN</a>
      <a href="/legal/dpa">Thỏa thuận DPA</a>
    </nav>
  </main>
</body>
</html>`;
  }

  return {
    LAST_UPDATED,
    LAST_UPDATED_ISO,
    TERMS_SECTIONS,
    PRIVACY_SECTIONS,
    PAYMENT_POLICY_SECTIONS,
    SERVICE_POLICY_SECTIONS,
    DPA_SECTIONS,
    LEGAL_META,
    renderLegalSectionsHtml,
    renderStandaloneLegalPage,
    renderStandaloneContactPage,
  };
}));
