'use strict';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const params = new URLSearchParams(window.location.search);
let storeId = params.get('store') || '';
const money = value => new Intl.NumberFormat('vi-VN', { style:'currency', currency:'VND' }).format(Number(value || 0));

let busy = false;
let refreshSeq = 0;
let currentReward = null;
let activePromoCode = '';
let activePromoInfo = null;
let lastPlans = [];
let billingCycle = 'monthly';
let selectedPlanCode = '';
let currentCheckoutEnabled = false;
let currentVietqrCfg = { enabled: false };

function checkoutEndpoint() {
  return '/api/stores/' + encodeURIComponent(storeId || '') + '/subscription-checkout';
}
function getPendingKey() {
  return 'slink.billing.pending.' + (storeId || 'none');
}
function csrfToken() {
  const token = document.cookie.split('; ').find(part => part.startsWith('slink_csrf='))?.slice('slink_csrf='.length);
  return decodeURIComponent(token || '');
}

const DEFAULT_PUBLIC_PLANS = [
  { code: 'pro_monthly', tier: 'pro', billingCycle: 'monthly', months: 1, name: 'Pro Tháng', badge: 'Phổ biến nhất', priceVnd: 99000, promoVnd: null, savingsLabel: '', description: 'Đầy đủ nghiệp vụ cho 1 cửa hàng chuyên nghiệp.', features: ['Đủ 5 mô hình: Cà phê, Nhà hàng, Khách sạn, Thời trang & Bán sỉ', 'Tối đa 10 thiết bị & phân quyền 5 vai trò nhân viên', 'Báo cáo lãi lỗ & sổ sách kế toán TT152', 'Trợ lý AI tiêu chuẩn (hóa đơn, lên đơn nhanh)'] },
  { code: 'pro_yearly', tier: 'pro', billingCycle: 'yearly', months: 12, name: 'Pro Năm', badge: 'Tặng 2 tháng', priceVnd: 1188000, promoVnd: 990000, savingsLabel: 'Tiết kiệm 198.000 ₫ (tặng 2 tháng)', description: 'Thanh toán 1 năm chỉ tính 10 tháng, cộng dồn ngày còn lại.', features: ['Toàn bộ tính năng gói Pro theo tháng', 'Tiết kiệm 198.000 ₫/năm (~82.500 ₫/tháng)', 'Cộng dồn thời hạn khi gia hạn sớm', 'Bảo toàn toàn bộ dữ liệu cửa hàng'] },
  { code: 'business_monthly', tier: 'business', billingCycle: 'monthly', months: 1, name: 'Business Tháng', badge: 'Đa chi nhánh', priceVnd: 179000, promoVnd: null, savingsLabel: '', description: 'Cho cửa hàng quy mô lớn, chuỗi đa kho & hóa đơn điện tử.', features: ['Toàn bộ tính năng gói Pro', 'Không giới hạn thiết bị, nhân viên & kho hàng', 'Phát hành Hóa đơn điện tử (e-Invoice) & AI hạn mức cao', 'Hỗ trợ kỹ thuật ưu tiên SLA nhanh'] },
  { code: 'business_yearly', tier: 'business', billingCycle: 'yearly', months: 12, name: 'Business Năm', badge: 'Tiết kiệm 369k', priceVnd: 2148000, promoVnd: 1779000, savingsLabel: 'Tiết kiệm 369.000 ₫ + Setup 1-1', description: 'Trọn gói cao cấp, ưu đãi năm lớn nhất & hỗ trợ cài đặt 1-1.', features: ['Toàn bộ tính năng Business (~148.250 ₫/tháng)', 'Tiết kiệm 369.000 ₫/năm so với trả từng tháng', 'Tặng hỗ trợ nhập dữ liệu & đào tạo vận hành 1-1', 'Ưu tiên SLA cao nhất & Hóa đơn điện tử'] },
];

function normalizePlan(raw) {
  const months = Number(raw?.months) || 1;
  const inferredTier = raw?.tier ? String(raw.tier).toLowerCase() : (months >= 12 && Number(raw?.promoVnd ?? raw?.priceVnd) >= 1500000 ? 'business' : 'pro');
  const tier = inferredTier === 'business' ? 'business' : 'pro';
  const cycle = raw?.billingCycle ? String(raw.billingCycle).toLowerCase() : (months >= 12 ? 'yearly' : 'monthly');
  const code = raw?.code ? String(raw.code).toLowerCase() : `${tier}_${months}m`;
  const priceVnd = Number(raw?.priceVnd || 0);
  const promoVnd = raw?.promoVnd == null ? null : Number(raw.promoVnd);
  const effectiveBase = promoVnd ?? priceVnd;
  const fallback = DEFAULT_PUBLIC_PLANS.find(p => p.code === code || (p.tier === tier && p.billingCycle === cycle)) || DEFAULT_PUBLIC_PLANS[0];
  return {
    ...raw,
    code,
    tier,
    billingCycle: cycle,
    months,
    name: raw?.name || (months === 12 ? (tier === 'business' ? 'Business Năm' : 'Pro Năm') : (tier === 'business' ? 'Business Tháng' : `${tier === 'business' ? 'Business' : 'Pro'} ${months} tháng`)),
    badge: raw?.badge ?? (tier === 'business' ? (cycle === 'yearly' ? 'Tiết kiệm 369k' : 'Đa chi nhánh') : (months >= 12 ? 'Tặng 2 tháng' : months >= 6 ? 'Phổ biến' : 'Phổ biến nhất')),
    priceVnd,
    promoVnd,
    effectiveBase,
    savingsLabel: raw?.savingsLabel || (priceVnd > effectiveBase ? `Tiết kiệm ${money(priceVnd - effectiveBase)}` : (cycle === 'yearly' && months >= 12 ? fallback.savingsLabel : '')),
    description: raw?.description || fallback.description,
    features: Array.isArray(raw?.features) && raw.features.length ? raw.features : fallback.features,
  };
}

function setNotice(message, isHtml = false) {
  const el = $('billing-notice');
  if (!el) return;
  const text = String(message || '');
  if (isHtml) el.innerHTML = text;
  else el.textContent = text;
  el.hidden = !el.textContent.trim();
}

function planDiscountBreakdown(plan, includePromo = true) {
  const listPrice = Number(plan.priceVnd || 0);
  const base = Number(plan.promoVnd ?? plan.priceVnd ?? 0);
  const yearSavings = Math.max(0, listPrice - base);

  let afterReferral = base;
  let referralDiscount = 0;
  if (currentReward && currentReward.monthsLeft) {
    const applied = Math.min(plan.months, currentReward.monthsLeft);
    afterReferral = Math.max(1, base - Math.round(base * currentReward.percent * applied / (100 * plan.months)));
    referralDiscount = Math.max(0, base - afterReferral);
  }

  let finalAmount = afterReferral;
  let promoDiscount = 0;
  if (includePromo && activePromoInfo) {
    if (activePromoInfo.discountType === 'percent') {
      finalAmount = Math.max(1, afterReferral - Math.floor(afterReferral * Number(activePromoInfo.discountValue || 0) / 100));
    } else if (activePromoInfo.discountType === 'fixed') {
      finalAmount = Math.max(1, afterReferral - Number(activePromoInfo.discountValue || 0));
    }
    promoDiscount = Math.max(0, afterReferral - finalAmount);
  }
  return { listPrice, base, yearSavings, afterReferral, referralDiscount, promoDiscount, finalAmount };
}

async function request(payload, suffix = '') {
  const options = { credentials:'same-origin', cache:'no-store' };
  if (payload) {
    Object.assign(options, {
      method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken()},
      body:JSON.stringify(payload),
    });
  }
  const response = await fetch(checkoutEndpoint() + suffix, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error?.message || data.message || 'Chưa kiểm tra được giao dịch.');
    error.code = data.error?.code;
    throw error;
  }
  return data;
}

async function autoDetectOwnerStore() {
  if (!csrfToken()) return;
  if (storeId) {
    try {
      const me = await fetch('/api/auth/me', { credentials:'same-origin', cache:'no-store' }).then(r => r.ok ? r.json() : null);
      if (me?.stores?.length) renderStoreSwitcher(me.stores.filter(s => s.role === 'owner'));
    } catch {}
    return;
  }
  try {
    const me = await fetch('/api/auth/me', { credentials:'same-origin', cache:'no-store' }).then(r => r.ok ? r.json() : null);
    const owned = (me?.stores || []).filter(s => s.role === 'owner');
    if (owned.length) {
      storeId = owned[0].id;
      const url = new URL(window.location.href);
      url.searchParams.set('store', storeId);
      window.history.replaceState({}, '', url.pathname + url.search);
      renderStoreSwitcher(owned);
    }
  } catch {}
}

function renderStoreSwitcher(ownedStores) {
  const wrap = $('store-switcher-wrap');
  const sel = $('billing-store-select');
  if (!wrap || !sel || !ownedStores?.length) return;
  wrap.hidden = false;
  sel.innerHTML = ownedStores.map(s => `<option value="${esc(s.id)}" ${s.id === storeId ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  sel.onchange = () => {
    storeId = sel.value;
    const url = new URL(window.location.href);
    url.searchParams.set('store', storeId);
    window.history.replaceState({}, '', url.pathname + url.search);
    activePromoCode = '';
    activePromoInfo = null;
    if ($('promo-status')) $('promo-status').textContent = '';
    refresh();
  };
}

function showOrder(order) {
  $('billing-order').hidden = !order;
  if (!order) return;
  const status = {
    pending:'Đang chờ thanh toán', partial:'Đã nhận một phần', paid:'Đã xác nhận thanh toán',
    expired:'Liên kết đã hết hạn', cancelled:'Đã hủy yêu cầu', review:'Cần đối soát. Liên hệ hỗ trợ', refunded:'Đã trả lại tiền',
  };
  const tierLabel = order.tier === 'business' ? 'Business' : 'Pro';
  let summary = `${status[order.status] || order.status} · Gói ${tierLabel} (${order.months} tháng) · ${money(order.amount)} · Mã ${order.orderCode}`;
  if (order.discountMonths > 0) summary += ` · Ưu đãi -${order.discountPercent}% (${order.discountMonths} tháng)`;
  if (order.refunded || order.paymentRefunded) {
    summary += ' · Đã hoàn ' + money((order.refunded || 0) + (order.paymentRefunded || 0));
  }
  $('billing-state').textContent = summary;
  const resume = $('billing-resume');
  resume.hidden = Boolean(order.checkoutUrl) || order.status !== 'pending';
  resume.onclick = () => create({ months:order.months, tier:order.tier || 'pro', code:order.planCode, priceVnd:order.amount }, order.requestId, order.amount);
  const cancel = $('billing-cancel');
  cancel.hidden = order.status !== 'pending' || Number(order.received || 0) > 0;
  cancel.onclick = async () => {
    if (busy) return;
    busy = true;
    cancel.disabled = true;
    try {
      await request({ orderCode: order.orderCode }, '/cancel');
      sessionStorage.removeItem(getPendingKey());
      busy = false;
      await refresh();
    } catch (error) {
      setNotice(error.message);
      busy = false;
    } finally {
      cancel.disabled = false;
    }
  };
  const link = $('billing-link');
  link.hidden = !order.checkoutUrl || !['pending','partial'].includes(order.status) || Date.parse(order.expiresAt) <= Date.now();
  if (!link.hidden) {
    const url = new URL(order.checkoutUrl);
    link.hidden = url.origin !== 'https://pay.payos.vn';
    if (!link.hidden) link.href = url.href;
  }
  if (link.hidden) link.removeAttribute('href');
  if (['paid','expired','cancelled','review','refunded'].includes(order.status)) sessionStorage.removeItem(getPendingKey());
}

async function create(plan, existingRequestId = null, fixedAmount = null) {
  if (busy) return;
  if (!storeId) {
    setNotice('Vui lòng đăng nhập với tài khoản Chủ cửa hàng để tạo thanh toán. <a href="/">Đăng nhập ngay →</a>', true);
    return;
  }
  busy = true;
  setNotice('');
  for (const button of $('billing-plans').querySelectorAll('button')) button.disabled = true;
  for (const button of $('summary-cta-row')?.querySelectorAll('button') || []) button.disabled = true;
  try {
    const amount = fixedAmount ?? planDiscountBreakdown(plan, false).afterReferral;
    const key = getPendingKey();
    const pending = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (pending && !existingRequestId && (pending.months !== plan.months || (pending.tier || 'pro') !== (plan.tier || 'pro') || pending.expectedAmount !== amount)) {
      throw new Error('Còn một yêu cầu đang chờ. Kiểm tra hoặc hủy giao dịch cũ trước khi đổi gói.');
    }
    const payload = existingRequestId
      ? { requestId: existingRequestId, months: plan.months, expectedAmount: amount, tier: plan.tier || 'pro', ...(plan.code ? { planCode: plan.code } : {}) }
      : pending || { requestId: crypto.randomUUID(), months: plan.months, expectedAmount: amount, tier: plan.tier || 'pro', ...(plan.code ? { planCode: plan.code } : {}) };
    sessionStorage.setItem(key, JSON.stringify(payload));
    const order = await request(payload);
    showOrder(order);
    if (!$('billing-link').hidden) $('billing-link').focus();
  } catch (error) {
    if (['subscription_price_changed','subscription_referral_manual','subscription_invalid','subscription_checkout_open'].includes(error.code)) {
      sessionStorage.removeItem(getPendingKey());
    }
    setNotice(error.message);
  } finally {
    busy = false;
    for (const button of $('billing-plans').querySelectorAll('button')) button.disabled = false;
    for (const button of $('summary-cta-row')?.querySelectorAll('button') || []) button.disabled = false;
  }
}

function visiblePaidPlans() {
  const active = lastPlans.filter(p => !p.hidden);
  const matches = active.filter(p => billingCycle === 'yearly' ? p.months >= 12 : p.months < 12);
  return matches.length ? matches : active;
}

function renderSummaryPanel() {
  const card = $('checkout-summary-card');
  if (!card) return;
  const paid = visiblePaidPlans();
  if (!paid.length) { card.hidden = true; return; }
  let plan = paid.find(p => p.code === selectedPlanCode) || paid[0];
  selectedPlanCode = plan.code;
  card.hidden = false;

  const bd = planDiscountBreakdown(plan, true);
  const payosAmount = bd.afterReferral;
  const vietqrAmount = bd.finalAmount;

  $('summary-plan-title').textContent = `${plan.name} · ${plan.months} tháng`;
  const badgeEl = $('summary-plan-badge');
  badgeEl.textContent = plan.tier === 'business' ? 'Gói Business' : 'Gói Pro';
  badgeEl.hidden = false;

  const rows = [
    ['Giá niêm yết', money(bd.listPrice)],
    bd.yearSavings > 0 ? ['Ưu đãi thanh toán năm', `-${money(bd.yearSavings)}`] : null,
    bd.referralDiscount > 0 ? [`Ưu đãi giới thiệu (-${currentReward.percent}%)`, `-${money(bd.referralDiscount)}`] : null,
    bd.promoDiscount > 0 ? [`Mã giảm giá (${activePromoCode})`, `-${money(bd.promoDiscount)}`] : null,
    ['Tổng thanh toán', `<strong>${esc(money(activePromoInfo ? vietqrAmount : payosAmount))}</strong>`, true],
  ].filter(Boolean);
  $('summary-lines').innerHTML = rows.map(([k, v, isTotal]) =>
    `<div class="sub-summary-row ${isTotal ? 'is-total' : ''}"><span>${esc(k)}</span><span>${isTotal ? v : esc(v)}</span></div>`
  ).join('');

  const ctas = $('summary-cta-row');
  ctas.replaceChildren();
  if (storeId) {
    if (currentCheckoutEnabled) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-primary btn-sm';
      b.textContent = `Thanh toán payOS (${money(payosAmount)})`;
      b.onclick = () => create(plan);
      ctas.append(b);
    }
    if (currentVietqrCfg.enabled && currentVietqrCfg.bankBin && currentVietqrCfg.accountNo) {
      const q = document.createElement('button');
      q.type = 'button';
      q.className = 'btn btn-outline btn-sm';
      q.textContent = `Chuyển khoản VietQR (${money(vietqrAmount)})`;
      q.onclick = () => startVietqr(plan, currentVietqrCfg);
      ctas.append(q);
    }
    if (!currentCheckoutEnabled && !(currentVietqrCfg.enabled && currentVietqrCfg.bankBin && currentVietqrCfg.accountNo)) {
      const msg = document.createElement('span');
      msg.className = 'muted-small';
      msg.textContent = 'Cổng thanh toán tự động đang bảo trì. Vui lòng liên hệ hỗ trợ để kích hoạt.';
      ctas.append(msg);
    }
  } else {
    const loginCta = document.createElement('a');
    loginCta.className = 'btn btn-primary btn-sm';
    loginCta.href = '/';
    loginCta.textContent = 'Đăng nhập để thanh toán →';
    ctas.append(loginCta);
  }
}

function renderPricingGrid() {
  const plansEl = $('billing-plans');
  if (!plansEl) return;
  plansEl.replaceChildren();

  // 1. Free Tier Card (no <button> inside so #billing-plans button.first() hits the first paid plan checkout!)
  const freeCard = document.createElement('article');
  freeCard.className = 'plan-card is-free-tier';
  freeCard.innerHTML = `
    <span class="plan-badge is-free-badge">Khởi đầu dễ dàng</span>
    <strong class="plan-title">Miễn phí</strong>
    <div class="plan-price">${esc(money(0))} <span class="plan-unit">/ mãi mãi</span></div>
    <div class="plan-per-month">Kèm 14 ngày dùng thử Pro cho cửa hàng mới</div>
    <p class="plan-desc">Phù hợp hộ kinh doanh cá thể mới bắt đầu bán hàng gọn nhẹ trên 1 thiết bị.</p>
    <ul class="plan-feature-list">
      <li>1 thiết bị &amp; 1 kho hàng mặc định</li>
      <li>Bán hàng POS tại quầy &amp; ngoại tuyến</li>
      <li>Sổ quỹ số nguyên VND &amp; VietQR tại quầy</li>
      <li>Lưu giữ toàn bộ dữ liệu vĩnh viễn</li>
    </ul>
    <div class="plan-cta-stack">
      ${storeId
        ? '<span class="plan-included-pill">Luôn khả dụng · Không mất dữ liệu</span>'
        : '<a class="btn btn-outline btn-sm" href="/">Đăng ký dùng thử 14 ngày →</a>'}
    </div>
  `;
  plansEl.append(freeCard);

  // 2. Paid Tier Cards (Pro & Business for the active billing cycle)
  const visiblePaid = visiblePaidPlans();
  if (!visiblePaid.length) return;
  if (!visiblePaid.some(p => p.code === selectedPlanCode)) selectedPlanCode = visiblePaid[0].code;

  for (const plan of visiblePaid) {
    const isBusiness = plan.tier === 'business';
    const isFeatured = plan.tier === 'pro';
    const isSelected = plan.code === selectedPlanCode;
    const bd = planDiscountBreakdown(plan, Boolean(storeId));
    const displayFinal = activePromoInfo ? bd.finalAmount : bd.afterReferral;
    const perMonth = Math.round(displayFinal / Math.max(1, plan.months));

    const card = document.createElement('article');
    card.className = 'plan-card'
      + (isFeatured ? ' is-featured' : '')
      + (isBusiness ? ' is-business-tier' : '')
      + (isSelected ? ' is-selected' : '');
    card.dataset.planCode = plan.code;
    card.dataset.planTier = plan.tier;

    const badgeText = plan.badge || (isBusiness ? 'Toàn diện' : 'Phổ biến nhất');
    const unitLabel = plan.months === 12 ? '/ năm' : plan.months === 1 ? '/ tháng' : `/ ${plan.months} tháng`;
    const priceCompareHtml = displayFinal < bd.listPrice
      ? `<div class="plan-list-strike"><del>${esc(money(bd.listPrice))}</del>${plan.savingsLabel ? ` <span class="plan-save-tag">${esc(plan.savingsLabel)}</span>` : ''}</div>`
      : '';

    const featuresHtml = (plan.features || []).slice(0, 5).map(f => `<li>${esc(f)}</li>`).join('');
    card.innerHTML = `
      <span class="plan-badge ${isBusiness ? 'is-biz-badge' : ''}">${esc(badgeText)}</span>
      <strong class="plan-title">${esc(plan.name)}</strong>
      <div class="plan-price">${esc(money(displayFinal))} <span class="plan-unit">${esc(unitLabel)}</span></div>
      ${priceCompareHtml}
      <div class="plan-per-month">~${esc(money(perMonth))} / tháng</div>
      <p class="plan-desc">${esc(plan.description || '')}</p>
      <ul class="plan-feature-list">${featuresHtml}</ul>
    `;

    const btnWrap = document.createElement('div');
    btnWrap.className = 'plan-cta-stack';

    if (storeId) {
      if (currentCheckoutEnabled) {
        const payosBtn = document.createElement('button');
        payosBtn.type = 'button';
        payosBtn.className = 'btn btn-primary btn-sm';
        payosBtn.textContent = 'Thanh toán payOS';
        payosBtn.addEventListener('click', () => { selectedPlanCode = plan.code; renderSummaryPanel(); create(plan); });
        btnWrap.append(payosBtn);
      }
      if (currentVietqrCfg.enabled && currentVietqrCfg.bankBin && currentVietqrCfg.accountNo) {
        const qrBtn = document.createElement('button');
        qrBtn.type = 'button';
        qrBtn.className = 'btn btn-outline btn-sm';
        qrBtn.textContent = 'Chuyển khoản VietQR';
        qrBtn.addEventListener('click', () => { selectedPlanCode = plan.code; renderSummaryPanel(); startVietqr(plan, currentVietqrCfg); });
        btnWrap.append(qrBtn);
      }
      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'btn btn-subtle btn-sm';
      selectBtn.textContent = isSelected ? '✓ Đang xem tóm tắt gói này' : 'Chọn gói & nhập mã ưu đãi';
      selectBtn.addEventListener('click', () => {
        selectedPlanCode = plan.code;
        renderPricingGrid();
        renderSummaryPanel();
        $('checkout-summary-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      btnWrap.append(selectBtn);
    } else {
      const pickBtn = document.createElement('a');
      pickBtn.className = isFeatured ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
      pickBtn.href = '/';
      pickBtn.textContent = isBusiness ? 'Dùng thử & Nâng cấp Business →' : 'Dùng thử & Nâng cấp Pro →';
      btnWrap.append(pickBtn);
    }

    card.append(btnWrap);
    plansEl.append(card);
  }

  renderSummaryPanel();
}

function wireCycleToggle() {
  const host = $('billing-cycle-toggle');
  if (!host || host.dataset.wired) return;
  host.dataset.wired = 'true';
  host.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-cycle]');
    if (!btn) return;
    billingCycle = btn.dataset.cycle === 'yearly' ? 'yearly' : 'monthly';
    for (const tab of host.querySelectorAll('button[data-cycle]')) {
      const active = tab.dataset.cycle === billingCycle;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    renderPricingGrid();
  });
}

async function refresh() {
  if (busy) return;
  const seq = ++refreshSeq;
  try {
    await autoDetectOwnerStore();
    if (seq !== refreshSeq) return;

    const bootstrap = await fetch('/api/platform/bootstrap', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => r.ok ? r.json() : {})
      .catch(() => ({}));
    if (seq !== refreshSeq) return;

    currentVietqrCfg = bootstrap.vietqrPublic || { enabled: false };
    const pubPlans = (bootstrap.pricing?.plans?.length ? bootstrap.pricing.plans : DEFAULT_PUBLIC_PLANS).map(normalizePlan);

    if (!storeId) {
      currentCheckoutEnabled = false;
      currentReward = null;
      lastPlans = pubPlans;
      setNotice('');
      const promoBox = $('promo-apply-btn')?.closest('.promo-bar');
      if (promoBox) promoBox.hidden = true;
      renderPricingGrid();
      return;
    }

    const current = await request();
    if (seq !== refreshSeq) return;
    currentReward = current.reward || null;
    currentCheckoutEnabled = Boolean(current.checkoutEnabled);
    showOrder(current.order);

    const anyPaymentEnabled = Boolean(currentCheckoutEnabled || (currentVietqrCfg.enabled && currentVietqrCfg.bankBin && currentVietqrCfg.accountNo));
    const promoBox = $('promo-apply-btn')?.closest('.promo-bar');
    if (promoBox) promoBox.hidden = !anyPaymentEnabled;

    setNotice(anyPaymentEnabled
      ? (currentReward ? `Đang áp dụng ưu đãi giới thiệu -${currentReward.percent}% (còn ${currentReward.monthsLeft} tháng).` : '')
      : 'Cổng thanh toán trực tuyến đang tạm đóng. Liên hệ hỗ trợ Slink để được kích hoạt thủ công.');

    const rawList = current.plans?.length ? current.plans : pubPlans;
    lastPlans = rawList.map(normalizePlan);
    renderPricingGrid();

    if (currentVietqrCfg.enabled) await refreshVietqrHistory();
    await refreshSubscriptionStatus();
  } catch (error) {
    if (seq === refreshSeq) setNotice(error.message);
  }
}

async function refreshSubscriptionStatus() {
  const box = $('billing-history');
  const sum = $('billing-plan-summary');
  const list = $('billing-tx-list');
  if (!box || !sum || !list || !storeId) return;
  try {
    const res = await fetch('/api/stores/' + encodeURIComponent(storeId) + '/subscription-status', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const st = await res.json();
    box.hidden = false;
    const planLabels = {
      business: `Đang dùng gói Business (còn ${st.daysLeft} ngày — đầy đủ đa chi nhánh & e-Invoice)`,
      pro: `Đang dùng gói Pro (còn ${st.daysLeft} ngày)`,
      trial: `Đang dùng thử Pro miễn phí (còn ${st.daysLeft} ngày)`,
      grace: `Gói vừa hết hạn — đang trong 3 ngày ân hạn (còn ${st.daysLeft} ngày trước khi chuyển về gói Miễn phí, dữ liệu giữ nguyên)`,
      free: 'Đang dùng gói Miễn phí (dữ liệu được giữ nguyên; nâng cấp Pro hoặc Business bất cứ lúc nào)',
    };
    sum.textContent = planLabels[st.plan] || '';
    const txs = st.transactions || [];
    list.innerHTML = txs.length
      ? txs.map((t) => `<div class="drawer-kv"><span><code>${esc(t.reference)}</code> · ${esc(t.channel.toUpperCase())} · ${esc(t.tier === 'business' ? 'Business' : 'Pro')} · ${esc(t.months)} tháng · ${esc(new Date(t.created_at).toLocaleDateString('vi-VN'))}</span><strong>${esc(money(Number(t.amount_vnd)))} (${esc(t.status)})</strong></div>`).join('')
      : '<p class="muted-small" style="margin:0">Chưa có giao dịch thanh toán nào.</p>';
  } catch {}
}

$('promo-apply-btn')?.addEventListener('click', async () => {
  const code = ($('promo-code-input')?.value || '').trim().toUpperCase();
  if (!code) { activePromoCode = ''; activePromoInfo = null; $('promo-status').textContent = ''; renderPricingGrid(); return; }
  try {
    const paid = visiblePaidPlans();
    const targetPlan = paid.find(p => p.code === selectedPlanCode) || paid[0];
    const sampleAmount = targetPlan ? planDiscountBreakdown(targetPlan, false).base : 99000;
    const res = await fetch('/api/stores/' + encodeURIComponent(storeId || '') + '/promo-preview', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken() },
      body: JSON.stringify({ code, amountVnd: sampleAmount }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'Mã không hợp lệ');
    activePromoCode = data.code;
    activePromoInfo = {
      discountType: data.discountType,
      discountValue: Number(data.discountValue ?? data.discountVnd ?? 0),
    };
    $('promo-status').textContent = `Đã áp dụng mã ${data.code} — giảm ${money(data.discountVnd || 0)} khi chuyển khoản VietQR.`;
    renderPricingGrid();
  } catch (err) {
    activePromoCode = '';
    activePromoInfo = null;
    $('promo-status').textContent = err.message;
  }
});

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(String(value || ''));
    const orig = button.textContent;
    button.textContent = 'Đã chép ✓';
    setTimeout(() => { if (button.isConnected) button.textContent = orig; }, 1600);
  } catch {}
}

async function startVietqr(plan, bank) {
  const panel = $('vietqr-panel');
  const content = $('vietqr-content');
  if (!panel || !content) return;
  panel.hidden = false;
  content.textContent = 'Đang tạo mã chuyển khoản VietQR...';
  try {
    const res = await fetch('/api/stores/' + encodeURIComponent(storeId || '') + '/vietqr-orders', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken() },
      body: JSON.stringify({ months: plan.months, tier: plan.tier || 'pro', planCode: plan.code || null, promoCode: activePromoCode || null }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'Chưa tạo được yêu cầu VietQR.');
    const o = data.order;
    const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(bank.bankBin)}-${encodeURIComponent(bank.accountNo)}-compact2.png?amount=${encodeURIComponent(o.amount_vnd)}&addInfo=${encodeURIComponent(o.transfer_ref)}&accountName=${encodeURIComponent(bank.accountName || '')}`;
    content.innerHTML = `
      <div class="vietqr-grid">
        <img class="vietqr-img" src="${esc(qrUrl)}" alt="Mã VietQR thanh toán" />
        <div class="vietqr-meta">
          <div><strong>Gói đã chọn:</strong> ${esc(o.plan_tier === 'business' ? 'Business' : 'Pro')} (${esc(o.plan_months)} tháng)</div>
          <div><strong>Ngân hàng:</strong> ${esc(bank.bankName || bank.bankBin)}</div>
          <div class="vietqr-copy-row"><span><strong>Số tài khoản:</strong> <code>${esc(bank.accountNo)}</code> (${esc(bank.accountName || '')})</span><button type="button" class="btn btn-outline btn-xs" data-copy="${esc(bank.accountNo)}">Sao chép</button></div>
          <div class="vietqr-copy-row"><span><strong>Số tiền:</strong> <strong>${esc(money(Number(o.amount_vnd)))}</strong></span><button type="button" class="btn btn-outline btn-xs" data-copy="${esc(o.amount_vnd)}">Sao chép</button></div>
          <div class="vietqr-copy-row"><span><strong>Nội dung CK bắt buộc:</strong> <code>${esc(o.transfer_ref)}</code></span><button type="button" class="btn btn-outline btn-xs" data-copy="${esc(o.transfer_ref)}">Sao chép</button></div>
          <div class="muted-small">${esc(bank.note || '')}</div>
        </div>
      </div>`;
    for (const btn of content.querySelectorAll('button[data-copy]')) {
      btn.addEventListener('click', () => copyText(btn.dataset.copy, btn));
    }
    await refreshVietqrHistory();
  } catch (err) {
    content.textContent = err.message;
  }
}

async function refreshVietqrHistory() {
  const panel = $('vietqr-panel');
  const hist = $('vietqr-history');
  if (!panel || !hist) return;
  try {
    const res = await fetch('/api/stores/' + encodeURIComponent(storeId || '') + '/vietqr-orders', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const items = data.items || [];
    if (items.length) panel.hidden = false;
    hist.innerHTML = items.length ? '<h3>Yêu cầu VietQR gần đây</h3>' + items.map((i) => `<div class="drawer-kv"><span><code>${esc(i.transfer_ref)}</code> · ${esc(i.plan_tier === 'business' ? 'Business' : 'Pro')} · ${esc(i.plan_months)} tháng · ${esc(money(Number(i.amount_vnd)))}</span><strong>${esc(i.status)}</strong></div>`).join('') : '';
  } catch {}
}

$('billing-refresh')?.addEventListener('click', refresh);
wireCycleToggle();
refresh();
