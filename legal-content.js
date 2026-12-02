(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SlinkLegalContent = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const LAST_UPDATED = '19/11/2026';
  const LAST_UPDATED_ISO = '2026-11-19';

  const TERMS_SECTIONS = [
    {
      title: '1. Phạm vi dịch vụ Slink',
      body: 'Slink cung cấp phần mềm quản lý bán hàng tại quầy (POS), hàng hóa, mã vạch / Serial-IMEI, tồn kho, thu chi, sổ quỹ và công nợ cho hộ kinh doanh và cửa hàng bán lẻ tại Việt Nam.',
    },
    {
      title: '2. Tài khoản và phân quyền cửa hàng',
      body: 'Chủ cửa hàng chịu trách nhiệm quản lý mật khẩu, danh sách nhân viên và phân quyền truy cập (Chủ cửa hàng, Quản lý, Thu ngân, Thủ kho, Kế toán). Mọi thao tác bán hàng, thu chi, hủy đơn và kiểm kê đều được ghi nhật ký theo tài khoản thực hiện.',
    },
    {
      title: '3. Tính toàn vẹn dữ liệu và sao lưu',
      body: 'Mọi giao dịch tiền mặt, chuyển khoản, tồn kho và công nợ được lưu theo đơn vị đồng Việt Nam (VND nguyên) trên cơ sở dữ liệu máy chủ. Slink duy trì cơ chế sao lưu mã hóa định kỳ; người dùng vẫn có quyền chủ động xuất toàn bộ dữ liệu cửa hàng bất cứ lúc nào.',
    },
    {
      title: '4. Thanh toán VietQR và kết nối bên thứ ba',
      body: 'Tính năng tạo mã VietQR tại quầy hiển thị thông tin tài khoản do cửa hàng tự khai báo để khách quét chuyển khoản trực tiếp; Slink không giữ tiền hộ và không thay thế xác nhận biến động số dư của ngân hàng trừ khi cửa hàng kích hoạt đối soát tự động hợp lệ.',
    },
    {
      title: '5. Nghĩa vụ thuế và hóa đơn',
      body: 'Biên nhận bán hàng in từ Slink phục vụ đối chiếu nội bộ và giao cho khách tại quầy, không thay thế hóa đơn điện tử theo quy định cơ quan thuế trừ khi cửa hàng tích hợp nhà cung cấp HĐĐT được cấp phép.',
    },
    {
      title: '6. Chấm dứt sử dụng và hỗ trợ',
      body: 'Chủ cửa hàng có thể ngừng sử dụng bất kỳ lúc nào, xuất toàn bộ dữ liệu của mình trước khi yêu cầu đóng tài khoản. Mọi yêu cầu hỗ trợ kỹ thuật hoặc khiếu nại dữ liệu được tiếp nhận qua kênh hỗ trợ chính thức của Slink.',
    },
  ];

  const PRIVACY_SECTIONS = [
    {
      title: '1. Tuân thủ Nghị định 13/2023/NĐ-CP',
      body: 'Slink xử lý dữ liệu cá nhân theo nguyên tắc minh bạch, đúng mục đích và bảo mật phù hợp với quy định về bảo vệ dữ liệu cá nhân tại Việt Nam.',
    },
    {
      title: '2. Dữ liệu chúng tôi thu thập',
      body: 'Bao gồm thông tin tài khoản đăng nhập (họ tên, email, mật khẩu đã băm một chiều), thông tin cửa hàng (tên, số điện thoại, địa chỉ, tài khoản ngân hàng VietQR nếu bạn khai báo), và dữ liệu nghiệp vụ do cửa hàng tự nhập (hàng hóa, đơn hàng, khách hàng, nhà cung cấp, sổ quỹ).',
    },
    {
      title: '3. Mục đích sử dụng dữ liệu',
      body: 'Dữ liệu chỉ được dùng để vận hành phần mềm bán hàng, đồng bộ giữa các thiết bị của cửa hàng, gửi email xác thực/đặt lại mật khẩu và sao lưu phục hồi sự cố. Slink không bán, cho thuê hoặc chia sẻ danh sách khách hàng hay doanh thu của bạn cho bên thứ ba.',
    },
    {
      title: '4. Biện pháp bảo vệ kỹ thuật',
      body: 'Kết nối được mã hóa HTTPS/TLS; dữ liệu từng cửa hàng được cô lập ở tầng cơ sở dữ liệu (Row-Level Security); phiên đăng nhập có bảo vệ chống CSRF và cho phép thu hồi từ xa; bản sao lưu được mã hóa AES-256-GCM.',
    },
    {
      title: '5. Quyền của chủ thể dữ liệu (Xuất & Xóa dữ liệu)',
      body: 'Chủ cửa hàng có quyền truy cập, chỉnh sửa, tự xuất toàn bộ dữ liệu cửa hàng trong mục Cài đặt → Dữ liệu & sao lưu, hoặc gửi yêu cầu xóa vĩnh viễn tài khoản và dữ liệu cửa hàng (xử lý tối đa trong 72 giờ làm việc sau khi xác minh chủ sở hữu).',
    },
  ];

  const PAYMENT_POLICY_SECTIONS = [
    {
      title: '1. Gói dịch vụ & dùng thử miễn phí',
      body: 'Mỗi cửa hàng mới được cấp thời gian dùng thử đầy đủ tính năng trước khi lựa chọn nâng cấp lên gói Pro theo chu kỳ tháng hoặc nhiều tháng. Giá niêm yết luôn hiển thị bằng đồng Việt Nam (VND) và đã thông báo rõ trước khi thanh toán.',
    },
    {
      title: '2. Phương thức thanh toán hợp lệ',
      body: 'Slink hỗ trợ thanh toán trực tuyến qua cổng payOS (tự động gia hạn ngay khi nhận webhook xác nhận) và chuyển khoản VietQR theo mã tham chiếu đơn hàng được duyệt bởi bộ phận vận hành.',
    },
    {
      title: '3. Thời gian kích hoạt & hóa đơn đối soát',
      body: 'Giao dịch payOS thành công được cộng ngày Pro ngay lập tức. Giao dịch chuyển khoản VietQR thủ công được đối soát và kích hoạt trong vòng 15–60 phút làm việc sau khi chủ cửa hàng bấm xác nhận đã chuyển khoản.',
    },
    {
      title: '4. Chính sách hoàn tiền & xử lý thanh toán nhầm/thừa',
      body: 'Trong vòng 7 ngày đầu kể từ lần thanh toán đầu tiên, nếu hệ thống phát sinh lỗi kỹ thuật nghiêm trọng từ phía Slink mà không thể khắc phục trong 48 giờ, khách hàng được hoàn 100% số tiền đã thanh toán. Trường hợp chuyển thừa hoặc sai số tiền qua payOS, Slink đối soát và hoàn trả phần chênh lệch qua kênh hỗ trợ chính thức.',
    },
  ];

  const SERVICE_POLICY_SECTIONS = [
    {
      title: '1. Phạm vi cung cấp dịch vụ SaaS',
      body: 'Slink cung cấp phần mềm quản lý bán hàng đa thiết bị (Web PWA & Android) theo mô hình dịch vụ trực tuyến (SaaS), cam kết duy trì khả năng bán hàng ngoại tuyến (Offline POS) và đồng bộ máy chủ khi kết nối internet ổn định.',
    },
    {
      title: '2. Giới hạn trách nhiệm & bảo trì hệ thống',
      body: 'Khi thực hiện bảo trì nâng cấp định kỳ, Slink thông báo trước trên banner ứng dụng. Slink không chịu trách nhiệm đối với gián đoạn phát sinh do mất kết nối mạng nội bộ, thiết bị phần cứng hỏng hóc hoặc khóa API bên thứ ba do cửa hàng tự cấu hình.',
    },
    {
      title: '3. Hỗ trợ kỹ thuật & tiếp nhận khiếu nại',
      body: 'Mọi yêu cầu hỗ trợ, hướng dẫn sử dụng hoặc khiếu nại chất lượng dịch vụ được tiếp nhận qua email hỗ trợ chính thức và trang Hướng dẫn sử dụng của Slink.',
    },
  ];

  const LEGAL_META = {
    terms: { title: 'Điều khoản sử dụng Slink', docTitle: 'Điều khoản sử dụng — Slink', description: 'Điều khoản sử dụng phần mềm quản lý bán hàng POS, tồn kho, sổ quỹ số nguyên VND và phân quyền cửa hàng Slink.', sections: TERMS_SECTIONS },
    privacy: { title: 'Chính sách bảo mật & Dữ liệu cá nhân', docTitle: 'Chính sách bảo mật — Slink', description: 'Chính sách bảo mật, cô lập dữ liệu cửa hàng và quyền xuất/xóa dữ liệu cá nhân của Slink theo Nghị định 13/2023/NĐ-CP.', sections: PRIVACY_SECTIONS },
    'payment-policy': { title: 'Chính sách thanh toán, gia hạn & hoàn tiền', docTitle: 'Chính sách thanh toán — Slink', description: 'Quy định thanh toán gói dịch vụ Slink qua payOS, VietQR, thời gian kích hoạt và hoàn tiền minh bạch.', sections: PAYMENT_POLICY_SECTIONS },
    'service-policy': { title: 'Chính sách cung cấp dịch vụ Slink', docTitle: 'Chính sách cung cấp dịch vụ — Slink', description: 'Cam kết chất lượng vận hành SaaS, bảo trì hệ thống và tiếp nhận hỗ trợ khách hàng của Slink.', sections: SERVICE_POLICY_SECTIONS },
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

  return {
    LAST_UPDATED,
    LAST_UPDATED_ISO,
    TERMS_SECTIONS,
    PRIVACY_SECTIONS,
    PAYMENT_POLICY_SECTIONS,
    SERVICE_POLICY_SECTIONS,
    LEGAL_META,
    renderLegalSectionsHtml,
    renderStandaloneLegalPage,
  };
}));
