(function (S) {
  'use strict';

  const esc = value => S.fn.esc(value);
  const icon = (name, size) => S.fn.icon(name, size);
  let landingIndustry = 'cafe';
  let landingStageView = 'dashboard';
  let platformPublic = null;
  let cms = {};
  let fetchNumber = 0;
  function applyLandingContent() {
    const fields = [
      ['#lp-hero-heading', cms.heroTitle === heroTitle ? '' : cms.heroTitle], ['.lp-hero-lead', cms.heroSubtitle],
      ['.sl-create span:first-child', cms.heroCtaPrimary],
      ['.lp-nav-link[href="/goi-slink"]', cms.heroCtaSecondary],
    ];
    for (const [selector, text] of fields) {
      const el = document.querySelector(selector);
      if (!el) continue;
      if (el.id === 'lp-hero-heading') el.classList.toggle('sl-long-title', (text || '').length > 64);
      if (el.dataset.defaultHtml == null) el.dataset.defaultHtml = el.innerHTML;
      if (text) {
        if (el.textContent !== text) el.textContent = text;
      } else if (el.innerHTML !== el.dataset.defaultHtml) el.innerHTML = el.dataset.defaultHtml;
    }
    const footer = document.getElementById('platform-public-footer');
    if (footer) {
      const html = publicFooter();
      if (footer.dataset.loaded !== 'true' || footer.innerHTML !== html) {
        const opened = [...footer.querySelectorAll('details[open]')].map(d => d.querySelector('summary').textContent);
        footer.innerHTML = html;
        for (const detail of footer.querySelectorAll('details')) {
          detail.open = opened.includes(detail.querySelector('summary').textContent);
        }
        footer.dataset.loaded = 'true';
      }
    }
  }

  function publicFooter() {
    if (!platformPublic) return '';
    const { identity = {}, pricing } = platformPublic;
    const detail = [identity.legalName, identity.registrationNumber ? 'Mã đăng ký: ' + identity.registrationNumber : '', identity.issuedOn,
      identity.issuedBy, identity.address, identity.phone, identity.email].filter(Boolean).map(esc).join(' · ');
    const links = [
      [identity.fanpage,'Fanpage'], [identity.zalo,'Zalo'], [identity.ministryUrl,'Xác thực thông báo Bộ Công Thương'],
    ].filter(([href]) => href).map(([href,label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(' · ');
    const plans = pricing?.plans?.map(plan => `<li>${esc(plan.name || plan.tier)} · ${esc(plan.months)} tháng · ${esc(Number(plan.promoVnd ?? plan.priceVnd).toLocaleString('vi-VN') + ' đ')}${plan.description ? ' · ' + esc(plan.description) : ''}</li>`).join('') || '';
    const questions = (cms.faqs || []).map(f =>
      `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('');
    const steps = (cms.onboardingChecklist || []).map(step =>
      `<li><strong>${esc(step.label)}</strong> ${esc(step.description)}</li>`).join('');
    return `<div class="platform-public-footer">
      ${steps ? '<details><summary>Bắt đầu sử dụng</summary><ol>' + steps + '</ol></details>' : ''}
      ${questions ? '<details><summary>Câu hỏi thường gặp</summary>' + questions + '</details>' : ''}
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

  const industries = {
    cafe: ['Cà phê', 'Ghi món, chuyển đến quầy pha chế và chốt tiền cuối ca.'],
    restaurant: ['Nhà hàng', 'Xem bàn trống, gửi món xuống bếp và tách hóa đơn khi khách gọi tính tiền.'],
    hotel: ['Lưu trú', 'Theo dõi phòng trống, nhận khách và tính cả dịch vụ khi trả phòng.'],
    fashion: ['Bán lẻ', 'Tra màu, kích cỡ và số lượng còn ở từng kho ngay khi bán.'],
    wholesale: ['Bán sỉ', 'Theo dõi giá bán, đơn hàng và từng khoản khách còn nợ.'],
  };
  const previews = {
    dashboard: ['Tổng quan', 'Tổng quan doanh thu và tồn kho'],
    pos: ['Bán hàng', 'Quầy bán hàng trên máy tính'],
  };
  const heroTitle = 'Bán hàng gọn. Sổ sách rõ.';
  const heroSubtitle = 'Quản lý thu chi, hàng hóa và đơn hàng ngay trên điện thoại hoặc máy tính.';

  // Fine contours stay behind the preview. No canvas, timers or pointer tracking.
  function backdrop() {
    return `<svg class="sl-contours" viewBox="0 0 1440 640" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="sl-leaf" x1="0" x2="1" y1="0" y2=".5">
          <stop stop-color="#a9eacf"/><stop offset=".42" stop-color="#d3efe3"/>
          <stop offset=".76" stop-color="#8ad7bd"/><stop offset="1" stop-color="#c4edac"/>
        </linearGradient>
      </defs>
      ${Array.from({length: 40}, (_, i) => `<path d="M-10 ${90 + i*6} C 260 ${80 + i*12} 370 ${660 - i*7} 790 ${385+i*3} S 1210 ${360-i*8} 1450 ${205-i*4}" fill="none" stroke="url(#sl-leaf)" stroke-width="1.25"/>`).join('')}
    </svg>`;
  }

  S.fn.renderWebAuthLanding = function renderWebAuthLanding() {
    const tabs = (options, current, name, key) => Object.entries(options).map(([value,[label]]) =>
      `<button type="button" data-action="lp-${name}" data-${key}="${value}" aria-pressed="${current === value}">${label}</button>`).join('');
    return `<div class="sl-front landing-page">
      <header class="sl-head">
        <div class="sl-width">
          <button type="button" class="lp-brand" data-action="lp-scroll" data-target="lp-top" aria-label="Trang chủ Slink">${slinkBrandLogoHtml()}</button>
          <button class="sl-menu" type="button" aria-expanded="false" aria-controls="sl-links" aria-label="Menu"><span></span><span></span></button>
          <nav id="sl-links" aria-label="Khám phá Slink">
            <button type="button" data-action="lp-scroll" data-target="lp-features">Tính năng</button>
            <button type="button" data-action="lp-scroll" data-target="lp-industries">Ngành hàng</button>
            <a class="lp-nav-link" href="/goi-slink">Bảng giá</a>
            <a href="/huong-dan">Hướng dẫn</a>
          </nav>
          <button type="button" class="sl-login" data-action="auth-mode" data-mode="login">Đăng nhập <span aria-hidden="true">↗</span></button>
        </div>
      </header>
      <section id="lp-top" class="sl-intro" aria-labelledby="lp-hero-heading">
        <div class="sl-width sl-copy">
          <h1 id="lp-hero-heading">Bán hàng gọn. <span>Sổ sách rõ.</span></h1>
          <p class="lp-hero-lead">${heroSubtitle}</p>
          <div class="sl-start">
            <button type="button" class="sl-create" data-action="auth-mode" data-mode="register"><span>Bắt đầu miễn phí</span><span aria-hidden="true">→</span></button>
            <a href="/download/android">${icon('download', 18)} Tải cho Android</a>
          </div>
        </div>
        <div class="sl-demo">
          ${backdrop()}
          <div class="sl-switch" role="group" aria-label="Xem giao diện Slink">${tabs(previews, landingStageView, 'stage-view', 'view')}</div>
          <figure class="sl-devices">
            <div class="sl-monitor"><img src="./assets/slink-showcase-web-${landingStageView}.webp" width="1440" height="900" alt="${previews[landingStageView][1]}" fetchpriority="high"/></div>
            <div class="sl-handset"><img src="./assets/slink-showcase-mobile-pos.webp" width="660" height="1428" alt="Bán hàng trên điện thoại" decoding="async"/></div>
          </figure>
        </div>
      </section>
      <div class="sl-width">
        <section id="lp-features" class="sl-tools" aria-label="Tính năng">
          <article>${icon('wallet',24)}<h2>Thu chi</h2><p>Ghi thu, chi và xem từng khoản công nợ.</p></article>
          <article>${icon('layers',24)}<h2>Kho hàng</h2><p>Nhập hàng theo lô, xem tồn kho và biết khi nào cần nhập thêm.</p></article>
          <article>${icon('cart',24)}<h2>Bán hàng</h2><p>Chọn hàng, nhận tiền và cập nhật kho theo đơn.</p></article>
        </section>
        <section id="lp-industries" class="sl-industries" aria-labelledby="sl-industry-title">
          <h2 id="sl-industry-title">Bạn kinh doanh gì?</h2>
          <div class="sl-options" role="group" aria-label="Loại hình kinh doanh">${tabs(industries, landingIndustry, 'industry', 'industry')}</div>
          <p aria-live="polite">${industries[landingIndustry][1]}</p>
        </section>
        <footer class="sl-foot">
          <div class="sl-resources">
            <span class="lp-brand">${slinkBrandLogoHtml()}</span>
            <a href="/lien-he">Liên hệ</a>
            <a href="/huong-dan">Hướng dẫn</a>
            <a href="/goi-slink">Bảng giá</a>
            <a href="/download/android">${icon('download',16)} Tải Android</a>
          </div>
          <div id="platform-public-footer">${publicFooter()}</div>
          <nav aria-label="Pháp lý">
            <a href="/legal/terms">Điều khoản sử dụng</a>
            <a href="/legal/privacy">Quyền riêng tư</a>
            <a href="/legal/payment-policy">Thanh toán và hoàn tiền</a>
            <a href="/legal/service-policy">Chính sách dịch vụ</a>
            <a href="/legal/dpa">Xử lý dữ liệu</a>
          </nav>
        </footer>
      </div>
    </div>`;
  };

  let publicListenersBound = false;
  let gliderResizeObserver = null;
  let chromeResizeObserver = null;
  let fontsSyncBound = false;

  function reducedMotionEnabled() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function syncAppChromeMetrics() {
    const docStyle = document.documentElement.style;
    const topbar = document.querySelector('.topbar');
    const mobileNav = document.getElementById('mobile-nav');
    const posCart = document.querySelector('.pos-mobile-cart');
    const lpHeaderWrap = document.querySelector('.sl-head');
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

  function bindPublicListeners() {
    if (publicListenersBound || !S.dom.authRoot) return;
    publicListenersBound = true;
    document.addEventListener('click', event => {
      if (S.dom.authRoot.hidden) return;
      const menu = S.dom.authRoot.querySelector('.sl-menu');
      if (!menu) return;
      const open = menu.contains(event.target) && menu.getAttribute('aria-expanded') !== 'true';
      if (open || menu.getAttribute('aria-expanded') === 'true') menu.setAttribute('aria-expanded', String(open));
    });
    S.dom.authRoot.addEventListener('focusin', event => {
      const menu = S.dom.authRoot.querySelector('.sl-menu[aria-expanded="true"]');
      if (menu && !event.target.closest('#sl-links, .sl-menu')) menu.setAttribute('aria-expanded', 'false');
    });
    S.dom.authRoot.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      const menu = S.dom.authRoot.querySelector('.sl-menu[aria-expanded="true"]');
      if (menu) {
        menu.setAttribute('aria-expanded', 'false');
        menu.focus();
      }
    });
    window.addEventListener('resize', () => {
      if (!S.dom.authRoot.hidden) S.fn.syncTabGliders(S.dom.authRoot);
    }, { passive: true });
  }

  S.fn.setupLandingInteractions = function setupLandingInteractions() {
    bindPublicListeners();
    applyLandingContent();
    S.fn.syncTabGliders(S.dom.authRoot);
  };
  S.fn.setupPublicSurfaceInteractions = S.fn.setupLandingInteractions;

  S.fn.handleLandingAction = function handleLandingAction(action, button) {
    if (action === 'lp-scroll') {
      const target = document.getElementById(button.dataset.target);
      if (target) {
        target.tabIndex = -1;
        target.focus({preventScroll:true});
        target.scrollIntoView({behavior: reducedMotionEnabled() ? 'instant' : 'smooth'});
      }
      return;
    }
    if (button.getAttribute('aria-pressed') === 'true') return;
    if (action === 'lp-stage-view' && Object.hasOwn(previews, button.dataset.view)) {
      landingStageView = button.dataset.view;
      const img = S.dom.authRoot.querySelector('.sl-monitor img');
      img.alt = previews[landingStageView][1];
      img.src = './assets/slink-showcase-web-' + landingStageView + '.webp';
      if (!reducedMotionEnabled()) img.animate?.([{opacity:.62},{opacity:1}], {duration:160});
    } else if (action === 'lp-industry' && Object.hasOwn(industries, button.dataset.industry)) {
      landingIndustry = button.dataset.industry;
      S.dom.authRoot.querySelector('.sl-industries p').textContent = industries[landingIndustry][1];
    } else return;
    for (const item of button.parentElement.querySelectorAll('button')) {
      item.setAttribute('aria-pressed', String(item === button));
    }
  };
})(window.Slink = window.Slink || { dom: {}, c: {}, state: {}, fn: {} });
