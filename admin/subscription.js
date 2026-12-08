'use strict';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const params = new URLSearchParams(window.location.search);
const storeId = params.get('store');
const endpoint = '/api/stores/' + encodeURIComponent(storeId || '') + '/subscription-checkout';
const pendingKey = 'slink.billing.pending.' + storeId;
const money = value => new Intl.NumberFormat('vi-VN', { style:'currency', currency:'VND' }).format(value);
let busy = false;
let refreshSeq = 0;
let currentReward = null;
let activePromoCode = '';
let activePromoInfo = null;
let lastPlans = [];

function setNotice(message, isHtml = false) {
  const el = $('billing-notice');
  if (!el) return;
  const text = String(message || '');
  if (isHtml) el.innerHTML = text;
  else el.textContent = text;
  el.hidden = !el.textContent.trim();
}

function discountedAmount(plan, includePromo = true) {
  let base = plan.promoVnd ?? plan.priceVnd;
  if (currentReward && currentReward.monthsLeft) {
    const applied = Math.min(plan.months, currentReward.monthsLeft);
    base = Math.max(1, base - Math.round(base * currentReward.percent * applied / (100 * plan.months)));
  }
  if (includePromo && activePromoInfo) {
    if (activePromoInfo.discountType === 'percent') {
      base = Math.max(0, base - Math.round(base * Number(activePromoInfo.discountValue || 0) / 100));
    } else if (activePromoInfo.discountType === 'fixed') {
      base = Math.max(0, base - Number(activePromoInfo.discountValue || 0));
    }
  }
  return base;
}

async function request(payload, suffix = '') {
  const options = { credentials:'same-origin', cache:'no-store' };
  if (payload) {
    const token = document.cookie.split('; ').find(part => part.startsWith('slink_csrf='))?.slice('slink_csrf='.length);
    Object.assign(options, {
      method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':decodeURIComponent(token || '')},
      body:JSON.stringify(payload),
    });
  }
  const response = await fetch(endpoint + suffix, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error?.message || data.message || 'Chưa kiểm tra được giao dịch.');
    error.code = data.error?.code;
    throw error;
  }
  return data;
}

function showOrder(order) {
  $('billing-order').hidden = !order;
  if (!order) return;
  const status = {
    pending:'Đang chờ thanh toán', partial:'Đã nhận một phần', paid:'Đã xác nhận thanh toán',
    expired:'Liên kết đã hết hạn', cancelled:'Đã hủy yêu cầu', review:'Cần đối soát. Liên hệ hỗ trợ', refunded:'Đã trả lại tiền',
  };
  let summary = status[order.status] + ' · ' + money(order.amount) + ' · Mã ' + order.orderCode;
  if (order.discountMonths > 0) summary += ' · Ưu đãi -' + order.discountPercent + '% (' + order.discountMonths + ' tháng)';
  if (order.refunded || order.paymentRefunded) {
    summary += ' · Đã hoàn ' + money((order.refunded || 0) + (order.paymentRefunded || 0));
  }
  $('billing-state').textContent = summary;
  const resume = $('billing-resume');
  resume.hidden = Boolean(order.checkoutUrl) || order.status !== 'pending';
  resume.onclick = () => create({ months:order.months, priceVnd:order.amount }, order.requestId, order.amount);
  const cancel = $('billing-cancel');
  cancel.hidden = order.status !== 'pending' || Number(order.received || 0) > 0;
  cancel.onclick = async () => {
    if (busy) return;
    busy = true;
    cancel.disabled = true;
    try {
      await request({ orderCode: order.orderCode }, '/cancel');
      sessionStorage.removeItem(pendingKey);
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
  if (['paid','expired','cancelled','review','refunded'].includes(order.status)) sessionStorage.removeItem(pendingKey);
}

async function create(plan, existingRequestId = null, fixedAmount = null) {
  if (busy) return;
  busy = true;
  setNotice('');
  for (const button of $('billing-plans').querySelectorAll('button')) button.disabled = true;
  try {
    const amount = fixedAmount ?? discountedAmount(plan, false);
    const pending = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
    if (pending && !existingRequestId && (pending.months !== plan.months || pending.expectedAmount !== amount)) {
      throw new Error('Còn một yêu cầu đang chờ. Kiểm tra giao dịch trước khi đổi gói.');
    }
    const payload = existingRequestId ? {requestId:existingRequestId,months:plan.months,expectedAmount:amount}
      : pending || {requestId:crypto.randomUUID(),months:plan.months,expectedAmount:amount};
    sessionStorage.setItem(pendingKey, JSON.stringify(payload));
    const order = await request(payload);
    showOrder(order);
    if (!$('billing-link').hidden) $('billing-link').focus();
  } catch (error) {
    if (['subscription_price_changed','subscription_referral_manual','subscription_invalid','subscription_checkout_open'].includes(error.code)) sessionStorage.removeItem(pendingKey);
    setNotice(error.message);
  } finally {
    busy = false;
    for (const button of $('billing-plans').querySelectorAll('button')) button.disabled = false;
  }
}

async function refresh() {
  if (busy) return;
  const seq = ++refreshSeq;
  try {
    const bootstrap = await fetch('/api/platform/bootstrap', { credentials: 'same-origin' }).then((r) => r.ok ? r.json() : {}).catch(() => ({}));
    if (seq !== refreshSeq) return;
    const vietqrCfg = bootstrap.vietqrPublic || { enabled: false };
    const plans = $('billing-plans');

    if (!storeId) {
      setNotice('Chọn cửa hàng từ bên trong Slink (Cài đặt → Gói dịch vụ) để thanh toán. <a href="/">Mở Slink →</a>', true);
      const promoBox = $('promo-apply-btn')?.closest('.promo-bar');
      if (promoBox) promoBox.hidden = true;
      const pubPlans = (bootstrap.pricing?.plans || []).filter((p) => !p.hidden);
      lastPlans = pubPlans;
      plans.replaceChildren();
      for (const plan of pubPlans) {
        const card = document.createElement('div');
        const months = Number(plan.months) || 1;
        const finalPrice = plan.promoVnd ?? plan.priceVnd;
        const perMonth = Math.round(finalPrice / Math.max(1, months));
        const badge = months >= 12 ? 'Tiết kiệm nhất' : months >= 6 ? 'Phổ biến' : '';
        card.className = 'plan-card' + (months === 12 ? ' is-featured' : '');
        card.innerHTML = `${badge ? `<span class="plan-badge">${esc(badge)}</span>` : ''}<strong class="plan-title">${esc(plan.name || (months + ' tháng'))}</strong><div class="plan-price">${esc(money(finalPrice))}</div><div class="plan-per-month">~${esc(money(perMonth))} / tháng</div>`;
        plans.append(card);
      }
      return;
    }

    const current = await request();
    if (seq !== refreshSeq) return;
    currentReward = current.reward || null;
    showOrder(current.order);
    const anyPaymentEnabled = Boolean(current.checkoutEnabled || (vietqrCfg.enabled && vietqrCfg.bankBin && vietqrCfg.accountNo));
    const promoBox = $('promo-apply-btn')?.closest('.promo-bar');
    if (promoBox) promoBox.hidden = !anyPaymentEnabled;

    setNotice(anyPaymentEnabled
      ? (currentReward ? `Đang áp dụng ưu đãi giới thiệu -${currentReward.percent}% (còn ${currentReward.monthsLeft} tháng).` : '')
      : 'Cổng thanh toán trực tuyến đang tạm đóng. Liên hệ hỗ trợ Slink để gia hạn.');

    const planList = current.plans?.length ? current.plans : (bootstrap.pricing?.plans || []).filter((p) => !p.hidden);
    lastPlans = planList;
    if (!planList.length) {
      setNotice('Chưa có gói mở bán.');
    }
    plans.replaceChildren();
    for (const plan of planList) {
      const card = document.createElement('div');
      const months = Number(plan.months) || 1;
      const basePrice = plan.promoVnd ?? plan.priceVnd;
      const finalPrice = discountedAmount(plan);
      const perMonth = Math.round(finalPrice / Math.max(1, months));
      const badge = months >= 12 ? 'Tiết kiệm nhất' : months >= 6 ? 'Phổ biến' : '';
      card.className = 'plan-card' + (months === 12 ? ' is-featured' : '');
      if (badge) {
        const badgeEl = document.createElement('span');
        badgeEl.className = 'plan-badge';
        badgeEl.textContent = badge;
        card.append(badgeEl);
      }
      const title = document.createElement('strong');
      title.className = 'plan-title';
      title.textContent = plan.name || (months + ' tháng');
      const priceEl = document.createElement('div');
      priceEl.className = 'plan-price';
      priceEl.innerHTML = finalPrice < basePrice
        ? `<del class="muted-small">${esc(money(basePrice))}</del> ${esc(money(finalPrice))}`
        : esc(money(finalPrice));
      const perMonthEl = document.createElement('div');
      perMonthEl.className = 'plan-per-month';
      perMonthEl.textContent = `~${money(perMonth)} / tháng`;
      const btnWrap = document.createElement('div');
      btnWrap.className = 'plan-cta-stack';
      if (current.checkoutEnabled) {
        const payosBtn = document.createElement('button');
        payosBtn.type = 'button';
        payosBtn.className = 'btn btn-primary btn-sm';
        payosBtn.textContent = 'Thanh toán payOS';
        payosBtn.addEventListener('click', () => create(plan));
        btnWrap.append(payosBtn);
      }
      if (vietqrCfg.enabled && vietqrCfg.bankBin && vietqrCfg.accountNo) {
        const qrBtn = document.createElement('button');
        qrBtn.type = 'button';
        qrBtn.className = 'btn btn-outline btn-sm';
        qrBtn.textContent = 'Chuyển khoản VietQR';
        qrBtn.addEventListener('click', () => startVietqr(plan, vietqrCfg));
        btnWrap.append(qrBtn);
      }
      card.append(title, priceEl, perMonthEl, btnWrap);
      plans.append(card);
    }
    if (vietqrCfg.enabled) await refreshVietqrHistory();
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
      pro: `Đang dùng gói Pro (còn ${st.daysLeft} ngày)`,
      trial: `Đang dùng thử miễn phí (còn ${st.daysLeft} ngày)`,
      grace: `Gói vừa hết hạn — đang trong 3 ngày ân hạn (còn ${st.daysLeft} ngày trước khi chuyển về gói Miễn phí, dữ liệu vẫn được giữ nguyên)`,
      free: 'Đang dùng gói Miễn phí (dữ liệu được giữ nguyên; nâng cấp Pro để mở khóa tính năng nâng cao)',
    };
    sum.textContent = planLabels[st.plan] || '';
    const txs = st.transactions || [];
    list.innerHTML = txs.length
      ? txs.map((t) => `<div class="drawer-kv"><span><code>${esc(t.reference)}</code> · ${esc(t.channel.toUpperCase())} · ${esc(t.months)} tháng · ${esc(new Date(t.created_at).toLocaleDateString('vi-VN'))}</span><strong>${esc(money(Number(t.amount_vnd)))} (${esc(t.status)})</strong></div>`).join('')
      : '<p class="muted-small" style="margin:0">Chưa có giao dịch thanh toán nào.</p>';
  } catch {}
}

$('promo-apply-btn')?.addEventListener('click', async () => {
  const code = ($('promo-code-input')?.value || '').trim().toUpperCase();
  if (!code) { activePromoCode = ''; activePromoInfo = null; $('promo-status').textContent = ''; refresh(); return; }
  try {
    const sampleAmount = lastPlans[0] ? (lastPlans[0].promoVnd ?? lastPlans[0].priceVnd) : 99000;
    const token = document.cookie.split('; ').find((p) => p.startsWith('slink_csrf='))?.slice('slink_csrf='.length);
    const res = await fetch('/api/stores/' + encodeURIComponent(storeId || '') + '/promo-preview', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': decodeURIComponent(token || '') },
      body: JSON.stringify({ code, amountVnd: sampleAmount }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'Mã không hợp lệ');
    activePromoCode = data.code;
    activePromoInfo = { discountType: data.discountType, discountValue: data.discountValue };
    $('promo-status').textContent = `Đã áp dụng mã ${data.code} (áp dụng khi tạo chuyển khoản VietQR).`;
    await refresh();
  } catch (err) {
    activePromoCode = '';
    activePromoInfo = null;
    $('promo-status').textContent = err.message;
  }
});

async function startVietqr(plan, bank) {
  const panel = $('vietqr-panel');
  const content = $('vietqr-content');
  if (!panel || !content) return;
  panel.hidden = false;
  content.textContent = 'Đang tạo mã chuyển khoản VietQR...';
  try {
    const token = document.cookie.split('; ').find((p) => p.startsWith('slink_csrf='))?.slice('slink_csrf='.length);
    const res = await fetch('/api/stores/' + encodeURIComponent(storeId || '') + '/vietqr-orders', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': decodeURIComponent(token || '') },
      body: JSON.stringify({ months: plan.months, promoCode: activePromoCode || null }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'Chưa tạo được yêu cầu VietQR.');
    const o = data.order;
    const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(bank.bankBin)}-${encodeURIComponent(bank.accountNo)}-compact2.png?amount=${encodeURIComponent(o.amount_vnd)}&addInfo=${encodeURIComponent(o.transfer_ref)}&accountName=${encodeURIComponent(bank.accountName || '')}`;
    content.innerHTML = `
      <img class="vietqr-img" src="${esc(qrUrl)}" alt="Mã VietQR thanh toán" />
      <div><strong>Ngân hàng:</strong> ${esc(bank.bankName || bank.bankBin)}</div>
      <div><strong>Số tài khoản:</strong> <code>${esc(bank.accountNo)}</code> (${esc(bank.accountName || '')})</div>
      <div><strong>Số tiền:</strong> <strong>${esc(money(Number(o.amount_vnd)))}</strong></div>
      <div><strong>Nội dung chuyển khoản bắt buộc:</strong> <code>${esc(o.transfer_ref)}</code></div>
      <div class="muted-small">${esc(bank.note || '')}</div>`;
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
    hist.innerHTML = items.length ? '<h3>Yêu cầu VietQR gần đây</h3>' + items.map((i) => `<div class="drawer-kv"><span><code>${esc(i.transfer_ref)}</code> · ${esc(i.plan_months)} tháng · ${esc(money(Number(i.amount_vnd)))}</span><strong>${esc(i.status)}</strong></div>`).join('') : '';
  } catch {}
}

$('billing-refresh').addEventListener('click',refresh);
refresh();
