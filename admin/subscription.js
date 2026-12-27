'use strict';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const params = new URLSearchParams(window.location.search);
let storeId = params.get('store') || '';
const money = value => new Intl.NumberFormat('vi-VN', { style:'currency', currency:'VND' }).format(Number(value || 0));

let busy = false;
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

function setNotice(message) {
  $('billing-notice').textContent = message;
  $('billing-notice').hidden = !message;
}

function planDiscountBreakdown(plan, includePromo = true) {
  const base = Number(plan.promoVnd ?? plan.priceVnd ?? 0);

  let afterReferral = base;
  if (currentReward && currentReward.monthsLeft) {
    const applied = Math.min(plan.months, currentReward.monthsLeft);
    afterReferral = Math.max(1, base - Math.round(base * currentReward.percent * applied / (100 * plan.months)));
  }

  const finalAmount = includePromo && activePromoInfo ? Number(activePromoInfo.finalAmountVnd) : base;
  return { base, afterReferral, finalAmount };
}

function request(payload, suffix = '') {
  return loadJson(checkoutEndpoint() + suffix, payload);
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
    setNotice('Đăng nhập bằng tài khoản chủ cửa hàng để thanh toán.');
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
    if (pending && !existingRequestId && (pending.months !== plan.months || (pending.tier || 'pro') !== (plan.tier || 'pro') || pending.planCode !== plan.code || pending.expectedAmount !== amount)) {
      throw new Error('Còn một yêu cầu đang chờ. Kiểm tra hoặc hủy giao dịch cũ trước khi đổi gói.');
    }
    const payload = existingRequestId
      ? { requestId: existingRequestId, months: plan.months, expectedAmount: amount, tier: plan.tier || 'pro', ...(plan.code ? { planCode: plan.code } : {}) }
      : pending || { requestId: crypto.randomUUID(), months: plan.months, expectedAmount: amount, tier: plan.tier || 'pro', ...(plan.code ? { planCode: plan.code } : {}) };
    sessionStorage.setItem(key, JSON.stringify(payload));
    const order = await request(payload);
    showOrder(order);
    await refreshTransactions();
    if (!$('billing-link').hidden) $('billing-link').focus();
  } catch (error) {
    if (['subscription_plan_changed','subscription_price_changed','subscription_referral_manual','subscription_invalid','subscription_checkout_open'].includes(error.code)) {
      sessionStorage.removeItem(getPendingKey());
    }
    setNotice(error.message);
    $('billing-notice').scrollIntoView({block:'center'});
  } finally {
    busy = false;
    for (const button of $('billing-plans').querySelectorAll('button')) button.disabled = false;
    for (const button of $('summary-cta-row')?.querySelectorAll('button') || []) button.disabled = false;
  }
}

function resetPromo() {
  activePromoInfo = null;
  activePromoCode = '';
  $('promo-code-input').value = '';
  $('promo-status').textContent = '';
}

function selectedPlan() {
  return lastPlans.find(p => p.code === selectedPlanCode && p.billingCycle === billingCycle);
}

function renderPayment() {
  const plan = selectedPlan();
  $('checkout-summary-card').hidden = !plan;
  if (!plan) return;
  const { base, afterReferral, finalAmount } = planDiscountBreakdown(plan);
  $('plan-name').textContent = plan.name + ' · ' + plan.months + ' tháng';
  $('plan-price').textContent = 'Giá gói ' + money(base);
  $('promo-form').hidden = !currentVietqrCfg.enabled;
  const buttons = $('summary-cta-row');
  buttons.replaceChildren();
  function method(label, amount, handler) {
    const button = document.createElement('button');
    button.innerHTML = '<span>' + label + '</span><strong>' + esc(money(amount)) + ' →</strong>';
    button.addEventListener('click', handler);
    buttons.append(button);
  }
  if (currentCheckoutEnabled) method('Qua payOS', afterReferral, () => create(plan));
  if (currentVietqrCfg.enabled) method('Tạo mã VietQR', finalAmount, () => startVietqr(plan));
  if (!buttons.children.length) buttons.innerHTML = '<a href="/lien-he">Liên hệ hỗ trợ để gia hạn</a>';
}

function storeIcon(tier) {
  const path = {
    free: 'M6 27h20M9 27V13h14v14M7 13l3-6h12l3 6H7M14 27v-8h4v8',
    pro: 'M4 27h24M7 27V15m18 12V15M4 12l4-7h16l4 7Q26 18 22 13Q19 18 16 13Q13 18 10 13Q6 18 4 12ZM12 27v-8h8v8',
    business: 'M2 27h28M5 27V5h14v22M19 12h8v15M10 10h4m-4 5h4m-4 5h4m9-3h.1M23 22h.1',
  }[tier];
  return `<svg aria-hidden="true" viewBox="0 0 32 32" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}

const narrowPlans = matchMedia('(max-width:650px)');
narrowPlans.addEventListener('change', () => {
  for (const panel of $('billing-plans').querySelectorAll('details')) {
    panel.open = !narrowPlans.matches || panel.dataset.expanded === 'true';
  }
});
$('billing-plans').addEventListener('toggle', event => {
  if (narrowPlans.matches && event.target.matches('details')) {
    event.target.dataset.expanded = String(event.target.open);
  }
}, true);

function renderPricingGrid() {
  const plans = lastPlans.filter(p => p.billingCycle === billingCycle);
  const grid = $('billing-plans');
  for (const button of $('billing-cycle-toggle').children) {
    button.setAttribute('aria-pressed', String(button.dataset.cycle === billingCycle));
    button.hidden = !lastPlans.some(p => p.billingCycle === button.dataset.cycle);
  }
  $('billing-cycle-toggle').hidden = !lastPlans.length;
  const free = { name:'Miễn phí', tier:'free', description:'Để bắt đầu với Slink.', features:['Tạo cửa hàng', 'Thêm sản phẩm', 'Bán hàng tại quầy'] };
  grid.innerHTML = [free, ...plans].map(plan => {
    const paid = plan.tier !== 'free';
    const amount = paid ? plan.promoVnd ?? plan.priceVnd : 0;
    const savings = paid ? plan.priceVnd - amount : 0;
    const cycle = plan.months === 12 ? 'năm' : plan.months === 1 ? 'tháng' : plan.months + ' tháng';
    const action = !storeId
      ? '<a class="btn' + (plan.tier === 'pro' ? ' primary' : '') + '" href="/">' + (paid ? 'Đăng nhập để chọn' : 'Mở Slink') + '</a>'
      : !paid ? '<a class="btn" href="/">Về cửa hàng</a>'
      : `<button class="btn-subtle ${plan.tier === 'pro' ? 'primary' : ''}" aria-pressed="${selectedPlanCode === plan.code}">Chọn ${esc(plan.name)}</button>`;
    return `<article class="plan-card ${plan.tier}" data-plan-code="${esc(plan.code || 'free')}">
      <div class="title">${storeIcon(plan.tier)}<h2>${esc(plan.name)}</h2></div>
      <p>${esc(plan.description)}</p>
      <div class="price">${money(amount)}${paid ? ` <small>/ ${cycle}</small>` : ''}</div>
      <div class="saving">${savings ? 'Tiết kiệm ' + money(savings) : esc(plan.badge)}</div>
      ${action}
      ${plan.features?.length ? `<details class="plan-benefits" ${narrowPlans.matches ? '' : 'open'}>
        <summary>Quyền lợi gói ${esc(plan.name)}</summary>
        <ul>${plan.features.map(f => '<li>' + esc(f) + '</li>').join('')}</ul>
      </details>` : ''}
    </article>`;
  }).join('');
  renderPayment();
}

$('billing-plans').addEventListener('click', event => {
  const btn = event.target.closest('button');
  if (!btn || busy) return;
  const code = btn.closest('article').dataset.planCode;
  if (code !== selectedPlanCode) {
    resetPromo();
    selectedPlanCode = code;
    $('vietqr-panel').hidden = true;
    for (const b of $('billing-plans').querySelectorAll('button')) b.setAttribute('aria-pressed', String(btn === b));
    renderPayment();
  }
  $('checkout-summary-card').focus();
});
$('billing-cycle-toggle').addEventListener('click', event => {
  const cycle = event.target.dataset.cycle;
  if (!cycle || busy || billingCycle === cycle) return;
  billingCycle = cycle;
  selectedPlanCode = '';
  resetPromo();
  $('vietqr-panel').hidden = true;
  renderPricingGrid();
});
$('promo-code-input').addEventListener('input', () => {
  activePromoCode = '';
  activePromoInfo = null;
  $('promo-status').textContent = '';
  renderPayment();
});
$('promo-form').addEventListener('submit', async event => {
  event.preventDefault();
  const code = $('promo-code-input').value.trim().toUpperCase();
  const plan = selectedPlan();
  if (!plan || !code || busy) return;
  busy = true;
  $('promo-apply-btn').disabled = true;
  $('promo-code-input').readOnly = true;
  try {
    const { base } = planDiscountBreakdown(plan);
    const data = await loadJson(storePath('promo-preview'), { code, amountVnd: base });
    const final = Number(data.finalAmountVnd);
    if (data.code !== code || !Number.isSafeInteger(final) || final < 1 || final > base) throw Error('Chưa kiểm tra được mã.');
    activePromoCode = code;
    activePromoInfo = data;
    $('promo-status').textContent = code + ' · Giảm ' + money(base - final) + ' qua VietQR';
    renderPayment();
  } catch (err) {
    $('promo-status').textContent = err.message;
  } finally {
    busy = false;
    $('promo-code-input').readOnly = false;
    $('promo-apply-btn').disabled = false;
  }
});

const storePath = suffix => '/api/stores/' + encodeURIComponent(storeId) + '/' + suffix;
async function loadJson(path, payload, key) {
  const options = { cache: 'no-store', credentials: 'same-origin' };
  if (payload) {
    options.method = 'POST';
    options.body = JSON.stringify(payload);
    options.headers = { 'Content-Type':'application/json', 'X-CSRF-Token':csrfToken() };
    if (key) options.headers['Idempotency-Key'] = key;
  }
  const res = await fetch(path, options);
  const data = await res.json();
  if (!res.ok) {
    const error = Error(data.error?.message || 'Chưa lấy được dữ liệu.');
    error.status = res.status;
    error.code = data.error?.code;
    throw error;
  }
  return data;
}

async function refresh() {
  if (busy) return;
  busy = true;
  $('loading').hidden = false;
  $('billing-plans').replaceChildren();
  for (const id of ['retry','billing-cycle-toggle','checkout-summary-card','billing-order','account','owner-tools','vietqr-panel']) $(id).hidden = true;
  setNotice('');
  resetPromo();
  selectedPlanCode = '';
  try {
    const [boot, me] = await Promise.all([
      loadJson('/api/platform/bootstrap'),
      csrfToken() ? loadJson('/api/auth/me').catch(e => { if (e.status !== 401) throw e; }) : null,
    ]);
    const stores = me?.stores?.filter(s => s.role === 'owner') || [];
    if (storeId && !stores.some(s => s.id === storeId)) throw Error('store');
    if (!storeId && stores.length) {
      storeId = stores[0].id;
      history.replaceState({}, '', '?store=' + encodeURIComponent(storeId));
    }
    currentVietqrCfg = boot.vietqrPublic || { enabled:false };
    let plans = boot.pricing?.plans;
    if (storeId) {
      const [current, status] = await Promise.all([request(), loadJson(storePath('subscription-status'))]);
      plans = current.plans;
      currentReward = current.reward;
      currentCheckoutEnabled = current.checkoutEnabled;
      if (currentReward?.monthsLeft && currentCheckoutEnabled) setNotice('Ưu đãi giới thiệu qua payOS · Giảm ' + currentReward.percent + '% trong ' + currentReward.monthsLeft + ' tháng.');
      showOrder(current.order);
      renderAccount(stores, status);
      if (current.order && ['returned','cancelled'].includes(params.get('billing'))) $('billing-order').scrollIntoView();
    }
    if (!Array.isArray(plans) || plans.some(p => !p.code || !['pro','business'].includes(p.tier)
      || !Number.isSafeInteger(p.months) || p.months < 1 || !['monthly','yearly'].includes(p.billingCycle)
      || !Number.isSafeInteger(p.priceVnd) || p.priceVnd <= 0
      || (p.promoVnd != null && (!Number.isSafeInteger(p.promoVnd) || p.promoVnd < 1 || p.promoVnd > p.priceVnd)))) throw Error('pricing');
    lastPlans = plans;
    if (!plans.some(p => p.billingCycle === billingCycle)) billingCycle = plans[0]?.billingCycle || 'monthly';
    renderPricingGrid();
  } catch (err) {
    setNotice(err.message === 'store' ? 'Hãy đăng nhập bằng tài khoản chủ cửa hàng.' : 'Chưa tải được bảng giá. Kiểm tra kết nối rồi thử lại.');
    $('retry').hidden = false;
  } finally {
    busy = false;
    $('loading').hidden = true;
  }
}

function renderAccount(stores, status) {
  const sel = $('billing-store-select');
  sel.replaceChildren(...stores.map(s => new Option(s.name, s.id, false, s.id === storeId)));
  sel.onchange = () => location.assign('?store=' + encodeURIComponent(sel.value));
  const labels = { trial:'Đang dùng thử', grace:'Đang gia hạn tạm', business:'Business', pro:'Pro', free:'Miễn phí' };
  $('billing-plan-summary').textContent = (labels[status.plan] || 'Chưa rõ gói') +
    (status.daysLeft != null && status.plan !== 'free' ? ' · Còn ' + status.daysLeft + ' ngày' : '');
  renderTransactions(status);
  $('owner-tools').hidden = $('account').hidden = false;
}

function renderTransactions(status) {
  const pendingRefs = new Set();
  for (const tx of status.transactions || []) {
    if (tx.channel === 'vietqr' && tx.status === 'pending') pendingRefs.add(tx.reference);
  }
  const key = getPendingKey() + '.vietqr';
  const intent = JSON.parse(sessionStorage.getItem(key) || 'null');
  if (intent?.reference && !pendingRefs.has(intent.reference)) sessionStorage.removeItem(key);
  $('transactions').innerHTML = status.transactions?.map(t => `<div class="drawer-kv">
    <span>${esc(new Date(t.created_at).toLocaleDateString('vi-VN'))} · ${esc(t.reference)} · ${esc(t.channel)} · ${esc(t.tier)} · ${esc(t.months)} tháng</span>
    <strong>${esc(money(t.amount_vnd))} · ${esc(statusText(t.status))}</strong></div>`).join('') || 'Chưa có giao dịch.';
}
function statusText(key) {
  return ({ pending:'Đang chờ', approved:'Đã duyệt', rejected:'Từ chối', paid:'Đã trả',
    refunded:'Đã hoàn tiền', partially_refunded:'Hoàn một phần', cancelled:'Đã hủy', expired:'Hết hạn' })[key] || key;
}
$('view-history').onclick = () => { $('history').open = true; };
$('retry').onclick = refresh;

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(String(value || ''));
    const orig = button.textContent;
    button.textContent = 'Đã chép ✓';
    setTimeout(() => { if (button.isConnected) button.textContent = orig; }, 1600);
  } catch {}
}

async function startVietqr(plan) {
  if (busy) return;
  const panel = $('vietqr-panel');
  const content = $('vietqr-content');
  busy = true;
  panel.hidden = false;
  content.textContent = 'Đang tạo mã chuyển khoản VietQR…';
  panel.focus();
  const key = getPendingKey() + '.vietqr';
  try {
    const payload = { months:plan.months, tier:plan.tier, planCode:plan.code,
      promoCode:activePromoCode || null, expectedAmount:planDiscountBreakdown(plan).finalAmount };
    const pending = JSON.parse(sessionStorage.getItem(key) || 'null');
    const intent = pending && JSON.stringify(pending.payload) === JSON.stringify(payload)
      ? pending : { requestId:crypto.randomUUID(), payload };
    sessionStorage.setItem(key, JSON.stringify(intent));
    const data = await loadJson(storePath('vietqr-orders'), intent.payload, intent.requestId);
    const { order:o, bank } = data;
    if (o?.status !== 'pending' || Number(o.amount_vnd) !== payload.expectedAmount) throw Error('Hãy kiểm tra lại giao dịch.');
    sessionStorage.setItem(key, JSON.stringify({ ...intent, reference:o.transfer_ref }));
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
    await refreshTransactions();
  } catch (err) {
    if (err.status >= 400 && err.status < 500) sessionStorage.removeItem(key);
    content.textContent = err.status ? err.message : 'Chưa xác nhận được yêu cầu. Hãy thử lại cùng gói.';
  } finally {
    busy = false;
  }
}

async function refreshTransactions() {
  try {
    renderTransactions(await loadJson(storePath('subscription-status')));
  } catch {
    $('transactions').textContent = 'Chưa tải được lịch sử. Bấm Kiểm tra giao dịch để thử lại.';
  }
}

$('billing-refresh').addEventListener('click', refresh);
refresh();
