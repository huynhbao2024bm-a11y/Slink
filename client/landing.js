(function (S) {
  'use strict';

  const esc = value => S.fn.esc(value);
  const icon = (name, size) => S.fn.icon(name, size);
  let landingIndustry = 'cafe';
  let landingStageView = 'pos';
  let quickStoreName = '';
  let platformPublic = null;
  let cms = {};
  let fetchNumber = 0;
  function applyLandingContent() {
    const fields = [
      ['#lp-hero-heading', cms.heroTitle], ['.lp-hero-lead', cms.heroSubtitle],
      ['.lp-quickstart-form button[type=submit]', cms.heroCtaPrimary],
      ['.lp-nav-link[href="/goi-slink"]', cms.heroCtaSecondary],
    ];
    for (const [selector, text] of fields) {
      const el = document.querySelector(selector);
      if (!el) continue;
      if (el.dataset.defaultHtml == null) el.dataset.defaultHtml = el.innerHTML;
      if (text) el.textContent = text;
      else el.innerHTML = el.dataset.defaultHtml;
    }
    const footer = document.getElementById('platform-public-footer');
    if (footer) footer.innerHTML = publicFooter();
  }

  function publicFooter() {
    if (!platformPublic) return '';
    const { identity = {}, documents = [], pricing } = platformPublic;
    const detail = [identity.legalName, identity.registrationNumber ? 'Mã đăng ký: ' + identity.registrationNumber : '', identity.issuedOn,
      identity.issuedBy, identity.address, identity.phone, identity.email].filter(Boolean).map(esc).join(' · ');
    const links = [
      [identity.fanpage,'Fanpage'], [identity.zalo,'Zalo'], [identity.ministryUrl,'Xác thực thông báo Bộ Công Thương'],
      ...(documents.includes('payment-policy') ? [['/legal/payment-policy','Thanh toán và hoàn tiền']] : []),
      ...(documents.includes('service-policy') ? [['/legal/service-policy','Chính sách cung cấp dịch vụ']] : []),
    ].filter(([href]) => href).map(([href,label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(' · ');
    const plans = pricing?.plans?.map(plan => `<li>${esc(plan.name || plan.tier)} · ${esc(plan.months)} tháng · ${esc(Number(plan.promoVnd ?? plan.priceVnd).toLocaleString('vi-VN') + ' đ')}${plan.description ? ' · ' + esc(plan.description) : ''}</li>`).join('') || '';
    const questions = (cms.faqs || []).map(f =>
      `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('');
    const steps = (cms.onboardingChecklist || []).map(step =>
      `<li><strong>${esc(step.label)}</strong> ${esc(step.description)}</li>`).join('');
    return `<div class="platform-public-footer">
      ${steps ? '<details><summary>Bắt đầu sử dụng</summary><ol>' + steps + '</ol></details>' : ''}
      ${questions}
      ${S.platformOptions?.pwaVersionNote ? '<p>' + esc(S.platformOptions.pwaVersionNote) + '</p>' : ''}${detail ? '<p>' + detail + '</p>' : ''}${links ? '<p>' + links + '</p>' : ''}
      ${identity.ministryUrl && identity.ministryImage?.startsWith('data:image/png;base64,') ? `<a href="${esc(identity.ministryUrl)}"><img width="140" alt="Xác thực thông báo Bộ Công Thương" src="${esc(identity.ministryImage)}"></a>` : ''}
      ${plans ? '<details><summary>Giá các gói</summary><ul class="platform-plan-list">' + plans + '</ul></details>' : ''}</div>`;
  }

  async function loadPlatformPublic() {
    const generation = ++fetchNumber;
    try {
      const [pubRes, bootRes] = await Promise.all([
        fetch('/api/platform-public', { cache: 'no-store' }),
        fetch('/api/platform/bootstrap', { cache: 'no-store' }).catch(() => null),
      ]);
      const [published, boot] = await Promise.all([pubRes.ok ? pubRes.json() : null, bootRes?.ok ? bootRes.json() : null]);
      if (generation !== fetchNumber) return;
      if (published) platformPublic = published;
      if (boot) {
        cms = boot.cmsHome || {};
        S.platformOptions = boot.remoteConfig || {};
        if (platformPublic && boot.pricing) platformPublic.pricing = boot.pricing;
      }
      const notice = document.getElementById('platform-notice');
      const maintenance = platformPublic?.maintenance;
      if (notice) {
        notice.textContent = maintenance?.enabled ? maintenance.message || 'Slink đang bảo trì.' : platformPublic?.banner || cms.noticeText || '';
        notice.hidden = !notice.textContent;
      }
      applyLandingContent();
    } catch { /* Keep checkout, login and the offline shell available when disconnected. */ }
  }
  document.addEventListener('DOMContentLoaded', loadPlatformPublic, { once: true });
  window.addEventListener('online', loadPlatformPublic);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadPlatformPublic(); });

  S.fn.isAndroidApp = function isAndroidApp() {
    const params = new URLSearchParams(window.location.search);
    const detected = Boolean(window.SlinkAndroid)
      || /\bSlinkAndroid\//i.test(navigator.userAgent)
      || params.get('platform') === 'android'
      || /^\d+$/.test(params.get('appVersion') || '');
    try {
      if (detected) window.sessionStorage.setItem('slink_android_app', '1');
      return detected || window.sessionStorage.getItem('slink_android_app') === '1';
    } catch {
      return detected;
    }
  };

  function slinkBrandLogoHtml() {
    return `<span class='lp-brand-mark' aria-hidden='true'><svg viewBox='0 0 32 32'><path d='M8 8.5h16v5H13v2h11v8H8v-5h11v-2H8z' fill='currentColor'/><circle cx='24.5' cy='7.5' r='2.5' fill='#c8f36c'/></svg></span><span class='lp-brand-text'>slink<span class='lp-brand-dot'>.</span></span>`;
  }
  S.fn.slinkBrandLogoHtml = slinkBrandLogoHtml;

  S.fn.renderAuthPortalAside = function renderAuthPortalAside(mode) {
    const isRegisterFlow = mode === 'register' || mode === 'invite-register';
    const heading = isRegisterFlow
      ? 'Khởi tạo đúng mô hình kinh doanh.'
      : 'Vận hành chuẩn từng ngành hàng.';
    const verticals = [
      'Quán cà phê / Đồ uống',
      'Nhà hàng phục vụ bàn',
      'Khách sạn / Lưu trú',
      'Shop quần áo / Thời trang',
      'Đại lý / Bán sỉ',
    ];
    const pillsHtml = verticals.map(function (label) {
      return `<span class='auth-aside-pill'>${esc(label)}</span>`;
    }).join('');

    return `<aside class='auth-portal-aside'>
      <div class='auth-aside-top'>
        <span class='auth-aside-brand'>${slinkBrandLogoHtml()}</span>
        <h2 class='metallic-ink'>${esc(heading)}</h2>
      </div>
      <div class='auth-aside-pills'>${pillsHtml}</div>
      <div class='auth-aside-meta'>
        <span class='auth-aside-stat'><strong>5 mô hình</strong><span>Không gian chuẩn từng ngành</span></span>
        <span class='auth-aside-stat'><strong>Đa thiết bị</strong><span>Web · Mobile · In hóa đơn</span></span>
      </div>
    </aside>`;
  };

  const landingIndustryBlueprints = {
    cafe: {
      tab: 'Quán cà phê / Đồ uống',
      shortTab: 'Quán cà phê',
      storeSample: 'Tiệm Cà Phê Mộc',
      headline: 'Gọi món nhanh tại quầy, đẩy thẳng ra quầy pha chế.',
      description: 'Tối ưu tốc độ phục vụ giờ cao điểm: order tại quầy hoặc mã QR tại bàn, tách đơn mang đi và kiểm soát định lượng nguyên liệu.',
      points: [
        'Màn hình pha chế (Bar) cập nhật trạng thái món theo thời gian thực.',
        'Định lượng công thức nguyên liệu tự động trừ kho khi xuất ly.',
        'Đóng ca thu ngân rõ tiền mặt, chuyển khoản VietQR và chi phí trong ngày.',
      ],
      metrics: [
        { title: 'Gọi món & QR tại bàn', sub: 'Ghi chú topping, đá/đường rõ ràng', badge: 'Tốc độ cao' },
        { title: 'Pha chế Bar / KDS', sub: 'Hoàn tất từng món không sót order', badge: 'Đúng món' },
        { title: 'Định lượng & Hạn dùng', sub: 'Theo dõi lô nguyên liệu, hạn chế hao hụt', badge: 'Kiểm soát tốt' },
      ],
    },
    restaurant: {
      tab: 'Nhà hàng phục vụ bàn',
      shortTab: 'Nhà hàng',
      storeSample: 'Bếp Nhà Phố',
      headline: 'Quản lý sơ đồ bàn, gửi bếp và thanh toán gọn gàng.',
      description: 'Theo dõi tình trạng từng khu vực bàn trống/đang phục vụ, đặt bàn trước, tách hoặc gộp bàn linh hoạt khi khách đông.',
      points: [
        'Sơ đồ bàn trực quan, gọi thêm món nhiều đợt vào cùng một bill.',
        'Đẩy phiếu chế biến xuống Bếp ngay khi phục vụ xác nhận món.',
        'Hỗ trợ giảm giá hóa đơn, thanh toán gộp nhiều hình thức & VietQR.',
      ],
      metrics: [
        { title: 'Sơ đồ khu vực & Bàn', sub: 'Tách, gộp, chuyển bàn chỉ với 1 chạm', badge: 'Phục vụ bàn' },
        { title: 'Điều phối Bếp (KDS)', sub: 'Rõ thứ tự lên món và món cần ưu tiên', badge: 'Không ùn bếp' },
        { title: 'Chốt ca minh bạch', sub: 'Khớp doanh thu phục vụ và sổ quỹ cuối ngày', badge: 'Chính xác' },
      ],
    },
    hotel: {
      tab: 'Khách sạn / Lưu trú',
      shortTab: 'Khách sạn',
      storeSample: 'Khách Sạn Bình Minh',
      headline: 'Sơ đồ phòng 4 trạng thái, tính giá giờ & đêm chuẩn xác.',
      description: 'Quản lý đặt phòng, nhận/trả phòng, dịch vụ minibar và điều phối dọn buồng đồng bộ giữa Tiếp tân, Buồng phòng và Kế toán.',
      points: [
        'Theo dõi trực quan phòng Trống, Đang ở, Đã đặt trước và Cần dọn.',
        'Tính tiền tự động theo khung giá giờ, qua đêm hoặc dài ngày.',
        'Báo cáo chốt ngày tách bạch tiền phòng, phụ thu và dịch vụ đi kèm.',
      ],
      metrics: [
        { title: 'Sơ đồ phòng 4 trạng thái', sub: 'Cập nhật tức thì khi nhận/trả phòng', badge: 'Lễ tân' },
        { title: 'Điều phối buồng phòng', sub: 'Báo phòng sạch/cần dọn theo thời gian thực', badge: 'Buồng phòng' },
        { title: 'Chốt ngày & Hóa đơn', sub: 'Gộp tiền phòng, minibar và đặt cọc rõ ràng', badge: 'Minh bạch' },
      ],
    },
    fashion: {
      tab: 'Shop thời trang / Bán lẻ',
      shortTab: 'Thời trang',
      storeSample: 'Linh Chi Boutique',
      headline: 'Quản lý biến thể Màu × Size, mã vạch và đổi trả.',
      description: 'Tạo nhanh ma trận Màu sắc & Kích cỡ, in tem mã vạch dán sản phẩm, nhận đặt cọc giữ hàng và tra cứu bảo hành minh bạch.',
      points: [
        'Sinh hàng loạt biến thể Màu × Size và in tem mã vạch ngay lập tức.',
        'Quản lý đổi trả, hoàn tiền và đặt cọc giữ đồ chuẩn quy trình.',
        'Hỗ trợ mã riêng (Serial / IMEI) và bảo hành cho mặt hàng giá trị cao.',
      ],
      metrics: [
        { title: 'Ma trận Màu × Size', sub: 'Tạo cùng lúc hàng chục SKU và in tem ngay', badge: 'Thời trang' },
        { title: 'Đổi trả & Giữ hàng', sub: 'Kiểm soát hoàn tiền và lịch sử đơn gốc', badge: 'Chặt chẽ' },
        { title: 'Đa chi nhánh & Kho', sub: 'Điều chuyển hàng giữa các quầy có xác nhận', badge: 'Mở rộng dễ' },
      ],
    },
    wholesale: {
      tab: 'Đại lý / Bán sỉ',
      shortTab: 'Bán sỉ',
      storeSample: 'Nhà Phân Phối Minh Phát',
      headline: 'Lên báo giá, giao hàng nhiều đợt và siết tuổi nợ.',
      description: 'Thiết lập bảng giá theo cấp đại lý, chuyển báo giá thành đơn sỉ trong 1 chạm, theo dõi hạn mức và thu nợ theo từng hóa đơn.',
      points: [
        'Báo giá nhanh và áp bảng giá chiết khấu riêng cho từng nhóm đại lý.',
        'Theo dõi xuất kho, giao nhiều đợt và chứng từ xác nhận giao nhận.',
        'Thống kê tuổi nợ 0–30 / 31–60 / >60 ngày để thu hồi vốn đúng hạn.',
      ],
      metrics: [
        { title: 'Bảng giá & Báo giá B2B', sub: 'Áp giá sỉ theo bậc số lượng và nhóm khách', badge: 'Bán sỉ' },
        { title: 'Giao hàng nhiều đợt', sub: 'Ghi nhận số lượng đã giao và còn phải giao', badge: 'Kho vận' },
        { title: 'Quản lý tuổi nợ', sub: 'Cảnh báo vượt hạn mức công nợ tự động', badge: 'An toàn vốn' },
      ],
    },
  };

  S.fn.renderWebAuthLanding = function renderWebAuthLanding() {
    const activeKey = landingIndustryBlueprints[landingIndustry] ? landingIndustry : 'cafe';
    const current = landingIndustryBlueprints[activeKey];
    const industryKeys = Object.keys(landingIndustryBlueprints);

    const industryTabs = industryKeys.map(function (key) {
      const item = landingIndustryBlueprints[key];
      return `<button type='button' role='tab' aria-selected='${key === activeKey}' class='lp-industry-tab ${key === activeKey ? 'active' : ''}' data-action='lp-industry' data-industry='${key}'>${esc(item.shortTab)}</button>`;
    }).join('');

    const industryPoints = current.points.map(function (pt) {
      return `<li><span class='lp-check-badge' aria-hidden='true'>✓</span><span>${esc(pt)}</span></li>`;
    }).join('');

    const industryCards = current.metrics.map(function (m) {
      return `<div class='lp-industry-metric-card lp-solid-card'><div><strong>${esc(m.title)}</strong><small>${esc(m.sub)}</small></div><span class='lp-pill-tag'>${esc(m.badge)}</span></div>`;
    }).join('');

    return `<div class='lp-page landing-page'><canvas class='lp-ambient-canvas' aria-hidden='true'></canvas>
      <div class='lp-header-wrap'>
        <header class='lp-header lp-glass'>
          <button type='button' class='lp-brand' data-action='lp-scroll' data-target='lp-top' aria-label='Trang chủ Slink'>${slinkBrandLogoHtml()}</button>
          <nav class='lp-nav' data-tab-glider-host aria-label='Khám phá Slink'>
            <button type='button' class='lp-nav-link' data-action='lp-scroll' data-target='lp-industries'>5 Mô hình</button>
            <button type='button' class='lp-nav-link' data-action='lp-scroll' data-target='lp-features'>Tính năng</button>
            <button type='button' class='lp-nav-link' data-action='lp-scroll' data-target='lp-download'>Ứng dụng</button>
            <a class='lp-nav-link' href='/goi-slink'>Bảng giá</a>
            <a class='lp-nav-link' href='/huong-dan'>Hướng dẫn</a>
          </nav>
          <div class='lp-header-actions'>
            <button type='button' class='lp-btn lp-btn-glass' data-action='auth-mode' data-mode='login'>Đăng nhập</button>
            <button type='button' class='lp-btn lp-btn-primary' data-action='auth-mode' data-mode='register'>Dùng thử miễn phí</button>
          </div>
        </header>
      </div>
      <div id='lp-top' class='lp-container'>
        <section class='lp-hero' aria-labelledby='lp-hero-heading'>
          <div class='lp-hero-grid'>
            <div class='lp-hero-copy'>
              <div class='lp-eyebrow'><i class='lp-eyebrow-dot' aria-hidden='true'></i>Phần mềm quản lý bán hàng cho 5 mô hình</div>
              <h1 id='lp-hero-heading' class='lp-hero-title'>Vận hành chuẩn quy trình,<br/><span>rõ doanh thu từng ngày.</span></h1>
              <p class='lp-hero-lead'>Quán cà phê, Nhà hàng, Khách sạn, Shop thời trang và Đại lý bán sỉ — mỗi mô hình hoạt động đúng nghiệp vụ, đồng bộ trên Web &amp; Android.</p>
              <form class='lp-quickstart-form' data-landing-start>
                <input class='lp-quickstart-input' type='text' name='quickStoreName' maxlength='160' value='${esc(quickStoreName)}' placeholder='Tên cửa hàng (VD: ${esc(current.storeSample)})…' aria-label='Tên cửa hàng muốn tạo'/>
                <button class='lp-btn lp-btn-primary lp-btn-lg' type='submit'>Bắt đầu miễn phí →</button>
              </form>
              <div class='lp-hero-subactions'>
                <button type='button' class='lp-inline-link' data-action='auth-mode' data-mode='login'>Đã có tài khoản? <strong>Đăng nhập →</strong></button>
                <a class='lp-btn lp-btn-glass lp-apk-hero-btn' href='/download/android'>${icon('download', 16)}<span>Tải cho Android</span></a>
              </div>
              <ul class='lp-trust-checks'>
                <li><span class='lp-check-badge' aria-hidden='true'>✓</span>Dùng thử miễn phí 14 ngày</li>
                <li><span class='lp-check-badge' aria-hidden='true'>✓</span>Dữ liệu cửa hàng tách biệt hoàn toàn</li>
                <li><span class='lp-check-badge' aria-hidden='true'>✓</span>Hỗ trợ bán ngay cả khi mất mạng</li>
              </ul>
            </div>

            <div class='lp-stage-wrap'>
              <div class='lp-stage-controls'>
                <div class='lp-stage-tabs' data-tab-glider-host role='tablist' aria-label='Xem màn hình thực tế của Slink'>
                  <button type='button' role='tab' aria-selected='${landingStageView === 'pos'}' class='lp-stage-tab ${landingStageView === 'pos' ? 'active' : ''}' data-action='lp-stage-view' data-view='pos'>Màn hình Bán hàng</button>
                  <button type='button' role='tab' aria-selected='${landingStageView === 'dashboard'}' class='lp-stage-tab ${landingStageView === 'dashboard' ? 'active' : ''}' data-action='lp-stage-view' data-view='dashboard'>Báo cáo Doanh thu</button>
                </div>
              </div>
              <div class='lp-3d-stage'>
                <div class='lp-3d-desktop'>
                  <div class='lp-3d-desktop-screen'>
                    <div class='lp-3d-desktop-bar' aria-hidden='true'>
                      <i></i><i></i><i></i>
                      <span>${landingStageView === 'dashboard' ? 'Slink · Tổng quan doanh thu' : 'Slink · Quầy bán hàng'}</span>
                    </div>
                    <picture>
                      <img class='lp-3d-desktop-img' src='${landingStageView === 'dashboard' ? './assets/slink-showcase-web-dashboard.webp' : './assets/slink-showcase-web-pos.webp'}' alt='${landingStageView === 'dashboard' ? 'Giao diện Tổng quan doanh thu của Slink' : 'Giao diện Quầy bán hàng của Slink'}' width='1440' height='900' loading='eager' decoding='async'/>
                    </picture>
                    <div class='lp-3d-glare' aria-hidden='true'></div>
                  </div>
                </div>
                <div class='lp-3d-phone-anchor'>
                  <div class='lp-3d-phone-body'>
                    <div class='lp-3d-phone-bezel'>
                      <div class='lp-3d-phone-screen'>
                        <div class='lp-3d-phone-island' aria-hidden='true'></div>
                        <picture>
                          <img class='lp-3d-phone-img' src='./assets/slink-showcase-mobile-pos.webp' alt='Giao diện Slink Mobile trên điện thoại' width='660' height='1428' loading='eager' decoding='async'/>
                        </picture>
                      </div>
                      <div class='lp-3d-phone-glare' aria-hidden='true'></div>
                    </div>
                  </div>
                  <div class='lp-3d-phone-shadow' aria-hidden='true'></div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id='lp-industries' class='lp-section' aria-labelledby='lp-industries-title'>
          <div class='lp-section-head'>
            <div class='lp-eyebrow'><i class='lp-eyebrow-dot' aria-hidden='true'></i>5 Mô hình chuyên biệt</div>
            <h2 id='lp-industries-title'>Chọn đúng mô hình, dùng đúng nghiệp vụ</h2>
            <p>Không chèn tính năng thừa giữa các ngành hàng. Quán cà phê, nhà hàng hay khách sạn đều có giao diện riêng.</p>
          </div>
          <div class='lp-industry-tabs' data-tab-glider-host role='tablist' aria-label='Mô hình kinh doanh'>${industryTabs}</div>
          <div class='lp-industry-panel lp-glass lp-sheen-host' data-reveal>
            <div class='lp-industry-copy'>
              <span class='lp-pill-tag'>${esc(current.tab)}</span>
              <h3>${esc(current.headline)}</h3>
              <p>${esc(current.description)}</p>
              <ul class='lp-industry-points'>${industryPoints}</ul>
              <button type='button' class='lp-btn lp-btn-primary lp-btn-lg' data-action='auth-mode' data-mode='register'>Khởi tạo cửa hàng ${esc(current.shortTab)} →</button>
            </div>
            <div class='lp-industry-cards'>${industryCards}</div>
          </div>
        </section>

        <section id='lp-features' class='lp-section' aria-labelledby='lp-features-title'>
          <div class='lp-section-head'>
            <div class='lp-eyebrow'><i class='lp-eyebrow-dot' aria-hidden='true'></i>Nền tảng vận hành thống nhất</div>
            <h2 id='lp-features-title'>Đầy đủ công cụ từ bán hàng đến đối soát sổ sách</h2>
            <p>Mọi số liệu đơn hàng, kho, công nợ và tiền mặt liên thông tự động trên một hệ thống.</p>
          </div>
          <div class='lp-pillars-grid'>
            <article class='lp-bento-card lp-glass lp-sheen-host' data-reveal>
              <span class='lp-bento-icon' aria-hidden='true'>${icon('cart', 22)}</span>
              <h3>Bán hàng &amp; Tồn kho đồng bộ</h3>
              <p>Lên đơn nhanh trên máy tính hoặc điện thoại, tự động trừ tồn kho và cảnh báo hàng sắp hết.</p>
            </article>
            <article class='lp-bento-card lp-glass lp-sheen-host' data-reveal>
              <span class='lp-bento-icon' aria-hidden='true'>${icon('wallet', 22)}</span>
              <h3>Thanh toán VietQR &amp; Sổ quỹ</h3>
              <p>Tạo mã VietQR đúng từng đơn hàng chuyển thẳng vào tài khoản cửa hàng, khóa ca thu ngân rõ chênh lệch.</p>
            </article>
            <article class='lp-bento-card lp-glass lp-sheen-host' data-reveal>
              <span class='lp-bento-icon' aria-hidden='true'>${icon('users', 22)}</span>
              <h3>Phân quyền nhân sự rõ ràng</h3>
              <p>Tách biệt tài khoản Chủ cửa hàng, Quản lý, Phục vụ · Thu ngân, Thủ kho và Kế toán kèm nhật ký kiểm toán.</p>
            </article>
            <article class='lp-bento-card lp-glass lp-sheen-host' data-reveal>
              <span class='lp-bento-icon' aria-hidden='true'>${icon('receipt', 22)}</span>
              <h3>Báo cáo lãi lỗ &amp; Công nợ</h3>
              <p>Theo dõi doanh thu thuần, giá vốn, chi phí, công nợ khách hàng và nhà cung cấp theo từng ngày.</p>
            </article>
          </div>
        </section>

        <section id='lp-download' class='lp-section lp-download-section' aria-labelledby='lp-download-title'>
          <div class='lp-download-card lp-glass lp-sheen-host' data-reveal>
            <div class='lp-download-copy'>
              <div class='lp-eyebrow'><i class='lp-eyebrow-dot' aria-hidden='true'></i>Ứng dụng đa thiết bị</div>
              <h2 id='lp-download-title'>Sử dụng trên trình duyệt Web hoặc ứng dụng Slink Android</h2>
              <p>Chạy mượt trên máy tính, máy tính bảng và điện thoại; ứng dụng Android hỗ trợ in hóa đơn nhiệt Bluetooth 58mm/80mm.</p>
              <div class='lp-download-points'>
                <span><i class='lp-check-badge' aria-hidden='true'>✓</i>Tương thích Android 10 trở lên</span>
                <span><i class='lp-check-badge' aria-hidden='true'>✓</i>Kết nối máy in nhiệt Bluetooth</span>
                <span><i class='lp-check-badge' aria-hidden='true'>✓</i>Tự động cập nhật phiên bản mới</span>
              </div>
            </div>
            <div class='lp-download-cta-box lp-solid-card'>
              <span class='lp-pill-tag ok' data-apk-version-badge>Android 10+</span>
              <strong>Slink cho Android</strong>
              <p class='lp-apk-meta' data-apk-meta-text>Tải tệp cài đặt chính thức (.apk)</p>
              <a class='lp-btn lp-btn-primary lp-btn-lg lp-apk-download-cta' href='/download/android'>${icon('download', 18)}<span>Tải Slink Android</span></a>
            </div>
          </div>
        </section>

        <section id='lp-trust' class='lp-section lp-trust-section' aria-labelledby='lp-trust-title'>
          <div class='lp-footer-trust-strip lp-glass' data-reveal>
            <div class='lp-footer-trust-card lp-solid-card'>
              <strong>Tuân thủ Luật 91/2025/QH15</strong>
              <p>Bảo vệ dữ liệu cá nhân minh bạch; chủ cửa hàng giữ toàn quyền xuất và xóa dữ liệu.</p>
            </div>
            <div class='lp-footer-trust-card lp-solid-card'>
              <strong>Lưu trữ an toàn đa tầng</strong>
              <p>Cô lập dữ liệu từng cửa hàng, khóa phiên thiết bị từ xa và sao lưu định kỳ hàng ngày.</p>
            </div>
            <div class='lp-footer-trust-card lp-solid-card'>
              <strong>Dùng thử 14 ngày · Ân hạn 3 ngày</strong>
              <p>Trải nghiệm đầy đủ trước khi nâng cấp; dữ liệu luôn được bảo toàn khi chuyển gói.</p>
            </div>
          </div>
        </section>

        <section class='lp-cta-banner lp-glass lp-sheen-host' data-reveal aria-labelledby='lp-cta-heading'>
          <span class='lp-eyebrow'><i class='lp-eyebrow-dot' aria-hidden='true'></i>Sẵn sàng khởi tạo trong 1 phút</span>
          <h2 id='lp-cta-heading'>Quản lý cửa hàng chuyên nghiệp từ hôm nay.</h2>
          <div class='lp-cta-actions'>
            <button type='button' class='lp-btn lp-btn-primary lp-btn-lg' data-action='auth-mode' data-mode='register'>Tạo cửa hàng miễn phí →</button>
            <button type='button' class='lp-btn lp-btn-glass lp-btn-lg' data-action='auth-mode' data-mode='login'>Đăng nhập</button>
          </div>
        </section>

        <footer class='lp-footer' aria-label='Thông tin bảo mật, hỗ trợ và pháp lý Slink'>
          <div class='lp-footer-grid'>
            <div class='lp-footer-brand'>
              <div class='lp-brand'>${slinkBrandLogoHtml()}</div>
              <p>Phần mềm quản lý bán hàng chuyên biệt cho 5 mô hình kinh doanh tại Việt Nam.</p>
              <div class='lp-footer-platforms'>
                <span class='lp-pill-tag'>Web Desktop</span>
                <span class='lp-pill-tag'>Mobile PWA</span>
                <span class='lp-pill-tag ok'>Android 10+</span>
              </div>
            </div>
            <div class='lp-footer-col'>
              <h3>Sản phẩm</h3>
              <div class='lp-footer-links'>
                <button type='button' data-action='lp-scroll' data-target='lp-industries'>5 Mô hình kinh doanh</button>
                <button type='button' data-action='lp-scroll' data-target='lp-features'>Tính năng vận hành</button>
                <a href='/goi-slink'>Bảng giá &amp; Gói Pro</a>
                <a href='/huong-dan'>Hướng dẫn sử dụng</a>
              </div>
            </div>
            <div class='lp-footer-col'>
              <h3>Tài khoản &amp; Ứng dụng</h3>
              <div class='lp-footer-links'>
                <button type='button' data-action='auth-mode' data-mode='login'>Đăng nhập cửa hàng</button>
                <button type='button' data-action='auth-mode' data-mode='register'>Tạo cửa hàng miễn phí</button>
                <a href='/download/android'>Tải ứng dụng Android</a>
                <a href='/lien-he'>Liên hệ &amp; Hỗ trợ</a>
              </div>
            </div>
            <div class='lp-footer-col'>
              <h3>Pháp lý &amp; Dữ liệu</h3>
              <div class='lp-footer-links'>
                <a href='/legal/terms'>Điều khoản sử dụng</a>
                <a href='/legal/privacy'>Bảo vệ dữ liệu cá nhân</a>
                <a href='/legal/payment-policy'>Thanh toán &amp; Hoàn tiền</a>
                <a href='/legal/service-policy'>Chính sách dịch vụ &amp; SLA</a>
                <a href='/legal/dpa'>Thỏa thuận xử lý dữ liệu</a>
              </div>
            </div>
          </div>
          <div id='platform-public-footer'>${publicFooter()}</div>
          <div class='lp-footer-bottom'>
            <span>© Slink · Phần mềm quản lý bán hàng đa mô hình</span>
            <span>Hỗ trợ: 08:30 – 21:00 (Thứ 2 – Chủ nhật)</span>
          </div>
        </footer>
      </div>
    </div>`;


  };

  const ambientState = {
    raf: 0,
    active: false,
    width: 0,
    height: 0,
    dpr: 1,
    pointerX: 0,
    pointerY: 0,
    targetX: 0,
    targetY: 0,
    canvas: null,
  };
  let publicListenersBound = false;
  let scrollSpyFrame = 0;
  let revealObserver = null;
  let gliderResizeObserver = null;
  let chromeResizeObserver = null;
  let fontsSyncBound = false;
  let lpScrollLock = { targetId: '', until: 0 };

  function reducedMotionEnabled() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function syncAppChromeMetrics() {
    const docStyle = document.documentElement.style;
    const topbar = document.querySelector('.topbar');
    const mobileNav = document.getElementById('mobile-nav');
    const posCart = document.querySelector('.pos-mobile-cart');
    const lpHeaderWrap = document.querySelector('.lp-header-wrap');
    if (topbar && topbar.offsetHeight > 0) docStyle.setProperty('--topbar-h', topbar.offsetHeight + 'px');
    else docStyle.removeProperty('--topbar-h');
    if (mobileNav && mobileNav.offsetHeight > 0) docStyle.setProperty('--mobile-nav-h', mobileNav.offsetHeight + 'px');
    else docStyle.removeProperty('--mobile-nav-h');
    if (posCart && posCart.offsetHeight > 0) docStyle.setProperty('--pos-cart-bar-h', posCart.offsetHeight + 'px');
    else docStyle.removeProperty('--pos-cart-bar-h');
    if (lpHeaderWrap && lpHeaderWrap.offsetHeight > 0) docStyle.setProperty('--lp-header-h', Math.ceil(lpHeaderWrap.getBoundingClientRect().bottom) + 'px');
    else docStyle.removeProperty('--lp-header-h');
    if (typeof window.ResizeObserver === 'function') {
      if (!chromeResizeObserver) {
        chromeResizeObserver = new window.ResizeObserver(function () {
          syncAppChromeMetrics();
        });
      }
      [topbar, mobileNav, posCart, lpHeaderWrap].forEach(function (el) {
        if (el && el.dataset.chromeObserved !== '1') {
          el.dataset.chromeObserved = '1';
          chromeResizeObserver.observe(el);
        }
      });
    }
  }

  function applyGliderPercentages(host) {
    if (!host || !host.isConnected) return;
    host.classList.add('has-glider');
    let glider = Array.from(host.children).find(function (node) { return node.classList?.contains('slink-tab-glider'); });
    if (!glider) {
      glider = document.createElement('span');
      glider.className = 'slink-tab-glider';
      glider.setAttribute('aria-hidden', 'true');
      host.prepend(glider);
    }
    const active = Array.from(host.children).find(function (node) {
      return node !== glider && node.tagName === 'BUTTON' && (
        node.classList.contains('active') ||
        node.getAttribute('aria-selected') === 'true' ||
        node.getAttribute('aria-current') === 'page' ||
        node.getAttribute('aria-pressed') === 'true'
      );
    });
    if (!active || active.offsetWidth <= 0 || host.clientWidth <= 0) {
      glider.classList.remove('is-visible');
      return;
    }
    const hostW = Math.max(host.clientWidth, 1);
    const hostH = Math.max(host.clientHeight, 1);
    const hostRect = host.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const relLeft = (activeRect.left - hostRect.left) - host.clientLeft + host.scrollLeft;
    const relTop = (activeRect.top - hostRect.top) - host.clientTop + host.scrollTop;
    const relW = activeRect.width || active.offsetWidth;
    const relH = activeRect.height || active.offsetHeight;
    glider.style.setProperty('--glider-left', ((relLeft / hostW) * 100).toFixed(4) + '%');
    glider.style.setProperty('--glider-top', ((relTop / hostH) * 100).toFixed(4) + '%');
    glider.style.setProperty('--glider-width', ((relW / hostW) * 100).toFixed(4) + '%');
    glider.style.setProperty('--glider-height', ((relH / hostH) * 100).toFixed(4) + '%');
    glider.classList.add('is-visible');
    if (host.scrollWidth > host.clientWidth + 2) {
      const pad = 12;
      if (relLeft < host.scrollLeft + pad) host.scrollLeft = Math.max(0, relLeft - pad);
      else if (relLeft + relW > host.scrollLeft + host.clientWidth - pad) {
        host.scrollLeft = Math.min(host.scrollWidth - host.clientWidth, relLeft + relW - host.clientWidth + pad);
      }
    }
    if (!glider.classList.contains('is-ready')) {
      window.requestAnimationFrame(function () {
        if (glider.isConnected) glider.classList.add('is-ready');
      });
    }
  }

  S.fn.syncTabGliders = function syncTabGliders(root = document) {
    syncAppChromeMetrics();
    const scope = root || document;
    const selector = '[data-tab-glider-host], .workspace-tabs, .inventory-stock-filters, .inventory-subtabs, .detail-tabs, .settings-areas, .auth-mode-tabs';
    const hosts = [];
    if (scope.matches && scope.matches(selector)) hosts.push(scope);
    if (scope.querySelectorAll) hosts.push(...scope.querySelectorAll(selector));

    if (!fontsSyncBound && document.fonts && document.fonts.ready) {
      fontsSyncBound = true;
      document.fonts.ready.then(function () {
        syncAppChromeMetrics();
        document.querySelectorAll(selector).forEach(applyGliderPercentages);
      }).catch(function () {});
    }

    if (typeof window.ResizeObserver === 'function' && !gliderResizeObserver) {
      gliderResizeObserver = new window.ResizeObserver(function (entries) {
        entries.forEach(function (entry) { applyGliderPercentages(entry.target); });
      });
    }

    hosts.forEach(function (host) {
      if (gliderResizeObserver && host.dataset.gliderObserved !== '1') {
        host.dataset.gliderObserved = '1';
        gliderResizeObserver.observe(host);
      }
      applyGliderPercentages(host);
    });
  };

  function syncAmbientCanvasSize() {
    const canvas = S.dom.authRoot?.querySelector('.lp-ambient-canvas');
    if (!canvas) {
      ambientState.canvas = null;
      return false;
    }
    ambientState.canvas = canvas;
    const width = Math.max(window.innerWidth || canvas.offsetWidth || 0, 1);
    const height = Math.max(window.innerHeight || canvas.offsetHeight || 0, 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ambientState.width = width;
    ambientState.height = height;
    ambientState.dpr = dpr;
    if (!ambientState.targetX && !ambientState.targetY) {
      ambientState.pointerX = ambientState.targetX = width * 0.55;
      ambientState.pointerY = ambientState.targetY = height * 0.35;
    }
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    return true;
  }

  function renderAmbientFrame(timestamp) {
    const canvas = ambientState.canvas;
    if (!ambientState.active || !canvas || !canvas.isConnected || !S.dom.authRoot || S.dom.authRoot.hidden || document.hidden || window.innerWidth <= 820 || S.fn.isAndroidApp()) {
      ambientState.raf = 0;
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      ambientState.raf = 0;
      return;
    }
    if (!ambientState.width) syncAmbientCanvasSize();
    const w = ambientState.width;
    const h = ambientState.height;
    const t = timestamp * 0.00042;

    ambientState.pointerX += (ambientState.targetX - ambientState.pointerX) * 0.085;
    ambientState.pointerY += (ambientState.targetY - ambientState.pointerY) * 0.085;

    ctx.save();
    ctx.setTransform(ambientState.dpr, 0, 0, ambientState.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const orbs = [
      { x: w * (0.18 + Math.sin(t * 0.9) * 0.06), y: h * (0.22 + Math.cos(t * 0.7) * 0.06), r: Math.max(w, h) * 0.38, color: 'rgba(134, 208, 182, 0.36)' },
      { x: w * (0.82 + Math.cos(t * 0.8) * 0.05), y: h * (0.28 + Math.sin(t * 0.65) * 0.07), r: Math.max(w, h) * 0.36, color: 'rgba(156, 198, 242, 0.34)' },
      { x: w * (0.52 + Math.sin(t * 0.6) * 0.07), y: h * (0.78 + Math.cos(t * 0.85) * 0.05), r: Math.max(w, h) * 0.40, color: 'rgba(176, 214, 224, 0.32)' },
    ];
    for (let i = 0; i < orbs.length; i += 1) {
      const orb = orbs[i];
      const grad = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r);
      grad.addColorStop(0, orb.color);
      grad.addColorStop(1, 'rgba(229, 236, 245, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    for (let r = 0; r < 3; r += 1) {
      const baseY = h * (0.24 + r * 0.26);
      const amp = 32 + r * 12;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 28) {
        const y = baseY + Math.sin(x * 0.0032 + t * (1.3 + r * 0.35) + r * 1.7) * amp + Math.cos(x * 0.0016 - t * 0.9) * 18;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = r === 1 ? 'rgba(14, 94, 70, 0.12)' : 'rgba(116, 154, 196, 0.18)';
      ctx.lineWidth = 44 - r * 8;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.86)';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    const spacing = 54;
    const radiusSq = 180 * 180;
    ctx.fillStyle = 'rgba(71, 98, 136, 0.24)';
    for (let gx = 32; gx < w; gx += spacing) {
      for (let gy = 32; gy < h; gy += spacing) {
        const dx = gx - ambientState.pointerX;
        const dy = gy - ambientState.pointerY;
        const distSq = dx * dx + dy * dy;
        let px = gx;
        let py = gy;
        if (distSq < radiusSq && distSq > 1) {
          const dist = Math.sqrt(distSq);
          const push = (1 - dist / 180) * 11;
          px += (dx / dist) * push;
          py += (dy / dist) * push;
        }
        ctx.beginPath();
        ctx.arc(px, py, 1.25, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
    ambientState.raf = window.requestAnimationFrame(renderAmbientFrame);
  }

  function resumeAmbientLoop() {
    if (!ambientState.active || ambientState.raf || document.hidden || reducedMotionEnabled() || window.innerWidth <= 820 || S.fn.isAndroidApp()) return;
    if (!S.dom.authRoot || S.dom.authRoot.hidden || !syncAmbientCanvasSize()) return;
    ambientState.raf = window.requestAnimationFrame(renderAmbientFrame);
  }

  function syncLandingScrollState() {
    const headerWrap = S.dom.authRoot?.querySelector('.lp-header-wrap');
    if (!headerWrap) return;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    headerWrap.classList.toggle('is-scrolled', scrollY > 18);

    const nav = headerWrap.querySelector('.lp-nav');
    if (!nav) return;
    const links = Array.from(nav.querySelectorAll('.lp-nav-link[data-target]'));
    const headerBottom = Math.ceil(headerWrap.getBoundingClientRect().bottom);
    const threshold = headerBottom + 72;
    let activeTarget = '';

    if (lpScrollLock.targetId && Date.now() < lpScrollLock.until) {
      activeTarget = lpScrollLock.targetId;
      const lockedEl = document.getElementById(activeTarget);
      if (lockedEl && Math.abs(lockedEl.getBoundingClientRect().top - (headerBottom + 18)) <= 8) {
        lpScrollLock = { targetId: '', until: 0 };
      }
    } else {
      lpScrollLock = { targetId: '', until: 0 };
      const sections = links.map(function (link) {
        const el = document.getElementById(link.dataset.target || '');
        return el ? { id: link.dataset.target, el, top: el.getBoundingClientRect().top } : null;
      }).filter(Boolean).sort(function (a, b) { return a.top - b.top; });

      const atBottom = (scrollY + (window.innerHeight || 0)) >= (document.documentElement.scrollHeight - 28);
      if (atBottom && sections.length) {
        activeTarget = sections[sections.length - 1].id;
      } else if (scrollY > 40 && sections.length && sections[0].top <= threshold) {
        for (let i = 0; i < sections.length; i += 1) {
          if (sections[i].top <= threshold) activeTarget = sections[i].id;
        }
      }
    }

    let changed = false;
    links.forEach(function (link) {
      const shouldBeActive = Boolean(activeTarget) && link.dataset.target === activeTarget;
      if (link.classList.contains('active') !== shouldBeActive) {
        link.classList.toggle('active', shouldBeActive);
        changed = true;
      }
    });
    if (changed) S.fn.syncTabGliders(nav);
  }

  function setupScrollReveals() {
    if (!S.dom.authRoot) return;
    const targets = Array.from(S.dom.authRoot.querySelectorAll('[data-reveal]'));
    targets.forEach(function (node) { node.classList.add('is-revealed'); });
  }

  function bindPublicListeners() {
    if (publicListenersBound || !S.dom.authRoot) return;
    publicListenersBound = true;

    S.dom.authRoot.addEventListener('pointermove', function (event) {
      if (event.pointerType === 'touch') return;
      ambientState.targetX = event.clientX;
      ambientState.targetY = event.clientY;
      const card = event.target?.closest?.('.lp-sheen-host');
      if (card) {
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--sheen-x', Math.round(event.clientX - rect.left) + 'px');
        card.style.setProperty('--sheen-y', Math.round(event.clientY - rect.top) + 'px');
      }
      const stageWrap = event.target?.closest?.('.lp-stage-wrap');
      const stage = stageWrap?.querySelector('.lp-3d-stage');
      if (stage && !reducedMotionEnabled()) {
        const rect = stage.getBoundingClientRect();
        const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / Math.max(rect.width, 1) - 0.5) * 2));
        const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / Math.max(rect.height, 1) - 0.5) * 2));
        stage.style.setProperty('--stage-ry', (nx * 4.5).toFixed(2) + 'deg');
        stage.style.setProperty('--stage-rx', (-ny * 3.2).toFixed(2) + 'deg');
        stage.style.setProperty('--phone-shift-x', (nx * 6).toFixed(1) + 'px');
        stage.style.setProperty('--phone-shift-y', (ny * 5).toFixed(1) + 'px');
      }
    }, { passive: true });

    S.dom.authRoot.addEventListener('pointerout', function (event) {
      const stageWrap = event.target.closest?.('.lp-stage-wrap');
      if (!stageWrap || (event.relatedTarget && stageWrap.contains(event.relatedTarget))) return;
      const stage = stageWrap.querySelector('.lp-3d-stage');
      if (!stage) return;
      stage.style.removeProperty('--stage-ry');
      stage.style.removeProperty('--stage-rx');
      stage.style.removeProperty('--phone-shift-x');
      stage.style.removeProperty('--phone-shift-y');
    });

    const clearLock = function () { lpScrollLock = { targetId: '', until: 0 }; };
    window.addEventListener('wheel', clearLock, { passive: true });
    window.addEventListener('touchstart', clearLock, { passive: true });

    window.addEventListener('scroll', function () {
      if (S.dom.authRoot?.hidden || scrollSpyFrame) return;
      scrollSpyFrame = window.requestAnimationFrame(function () {
        scrollSpyFrame = 0;
        syncLandingScrollState();
      });
    }, { passive: true });

    window.addEventListener('resize', function () {
      if (S.dom.authRoot?.hidden) return;
      syncAmbientCanvasSize();
      resumeAmbientLoop();
      S.fn.syncTabGliders(S.dom.authRoot);
    }, { passive: true });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) resumeAmbientLoop();
    });
  }

  S.fn.setupLandingInteractions = function setupLandingInteractions() {
    if (platformPublic) applyLandingContent();
    bindPublicListeners();
    const shouldAnimateCanvas = !S.fn.isAndroidApp() && !reducedMotionEnabled() && Boolean(S.dom.authRoot && !S.dom.authRoot.hidden && S.dom.authRoot.querySelector('.lp-ambient-canvas'));
    ambientState.active = shouldAnimateCanvas;
    if (shouldAnimateCanvas) {
      syncAmbientCanvasSize();
      resumeAmbientLoop();
    } else if (ambientState.raf) {
      window.cancelAnimationFrame(ambientState.raf);
      ambientState.raf = 0;
    }
    setupScrollReveals();
    syncLandingScrollState();
    S.fn.syncTabGliders(S.dom.authRoot);
  };
  S.fn.setupPublicSurfaceInteractions = S.fn.setupLandingInteractions;

  function triggerMorph(element) {
    if (!element || reducedMotionEnabled()) return;
    element.classList.remove('is-morphing');
    void element.offsetWidth;
    element.classList.add('is-morphing');
  }

  S.fn.handleLandingAction = function handleLandingAction(action, button) {
    if (action === 'lp-scroll') {
      const targetId = button.dataset.target || '';
      const target = document.getElementById(targetId);
      const headerWrap = S.dom.authRoot?.querySelector('.lp-header-wrap');
      const headerClearance = headerWrap ? Math.ceil(headerWrap.getBoundingClientRect().bottom) + 18 : 104;
      if (target) {
        const destY = Math.max(0, Math.round(target.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0) - headerClearance));
        lpScrollLock = target.closest?.('.lp-nav') || button.closest('.lp-nav')
          ? { targetId, until: Date.now() + 900 }
          : { targetId: '', until: 0 };
        window.scrollTo({ top: destY, behavior: reducedMotionEnabled() ? 'auto' : 'smooth' });
      }
      const nav = button.closest('.lp-nav') || S.dom.authRoot?.querySelector('.lp-nav');
      if (nav) {
        nav.querySelectorAll('.lp-nav-link').forEach(function (link) { link.classList.toggle('active', link.dataset.target === targetId); });
        S.fn.syncTabGliders(nav);
      }
      return;
    }

    if (action === 'lp-stage-view') {
      landingStageView = button.dataset.view === 'dashboard' ? 'dashboard' : 'pos';
      const tabsWrap = button.closest('.lp-stage-tabs');
      if (tabsWrap) {
        tabsWrap.querySelectorAll('.lp-stage-tab').forEach(function (tab) {
          const isCurrent = tab.dataset.view === landingStageView;
          tab.classList.toggle('active', isCurrent);
          tab.setAttribute('aria-selected', String(isCurrent));
        });
        S.fn.syncTabGliders(tabsWrap);
      }
      const img = S.dom.authRoot?.querySelector('.lp-3d-desktop-img');
      const barTitle = S.dom.authRoot?.querySelector('.lp-3d-desktop-bar span');
      const desktopScreen = S.dom.authRoot?.querySelector('.lp-3d-desktop-screen');
      if (img && barTitle) {
        const isDash = landingStageView === 'dashboard';
        img.src = isDash ? './assets/slink-showcase-web-dashboard.webp' : './assets/slink-showcase-web-pos.webp';
        img.alt = isDash ? 'Giao diện Tổng quan hôm nay thực tế của Slink trên máy tính' : 'Giao diện Bán hàng POS thực tế của Slink trên máy tính';
        barTitle.textContent = isDash ? 'Slink · Tổng quan hôm nay' : 'Slink · Quầy bán hàng POS';
        triggerMorph(desktopScreen || img);
        return;
      }
    }

    if (action === 'lp-industry' && Object.hasOwn(landingIndustryBlueprints, button.dataset.industry)) {
      landingIndustry = button.dataset.industry;
      const current = landingIndustryBlueprints[landingIndustry];
      const tabsWrap = button.closest('.lp-industry-tabs');
      if (tabsWrap) {
        tabsWrap.querySelectorAll('.lp-industry-tab').forEach(function (tab) {
          const isCurrent = tab.dataset.industry === landingIndustry;
          tab.classList.toggle('active', isCurrent);
          tab.setAttribute('aria-selected', String(isCurrent));
        });
        S.fn.syncTabGliders(tabsWrap);
      }
      const quickInput = document.querySelector("[data-landing-start] input[name='quickStoreName']");
      if (quickInput) quickInput.placeholder = `Tên cửa hàng (VD: ${current.storeSample})…`;
      const panel = S.dom.authRoot?.querySelector('.lp-industry-panel');
      if (panel) {
        const industryPoints = current.points.map(function (pt) {
          return `<li><span class='lp-check-badge' aria-hidden='true'>✓</span><span>${esc(pt)}</span></li>`;
        }).join('');
        const industryCards = current.metrics.map(function (m) {
          return `<div class='lp-industry-metric-card lp-solid-card'><div><strong>${esc(m.title)}</strong><small>${esc(m.sub)}</small></div><span class='lp-pill-tag'>${esc(m.badge)}</span></div>`;
        }).join('');
        panel.innerHTML = `<div class='lp-industry-copy'>
          <span class='lp-pill-tag'>${esc(current.tab)}</span>
          <h3>${esc(current.headline)}</h3>
          <p>${esc(current.description)}</p>
          <ul class='lp-industry-points'>${industryPoints}</ul>
          <button type='button' class='lp-btn lp-btn-primary lp-btn-lg' data-action='auth-mode' data-mode='register'>Khởi tạo cửa hàng ${esc(current.shortTab)} →</button>
        </div>
        <div class='lp-industry-cards'>${industryCards}</div>`;
        triggerMorph(panel);
        return;
      }
    }

    const name = document.querySelector('[data-landing-start] input');
    if (name) quickStoreName = name.value;
    S.fn.renderAuth();
    const choices = S.dom.authRoot.querySelectorAll(`[data-action='${action}']`);
    Array.from(choices).find(choice => choice.dataset.view === button.dataset.view && choice.dataset.industry === button.dataset.industry)?.focus({ preventScroll: true });
  };
})(window.Slink = window.Slink || { dom: {}, c: {}, state: {}, fn: {} });
