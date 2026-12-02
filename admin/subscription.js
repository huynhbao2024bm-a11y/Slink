'use strict';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(window.location.search);
const storeId = params.get('store');
const endpoint = '/api/stores/' + encodeURIComponent(storeId || '') + '/subscription-checkout';
const pendingKey = 'slink.billing.pending.' + storeId;
const money = value => new Intl.NumberFormat('vi-VN', { style:'currency', currency:'VND' }).format(value);
let busy = false;
let currentReward = null;

function discountedAmount(plan) {
  const base = plan.promoVnd ?? plan.priceVnd;
  if (!currentReward || !currentReward.monthsLeft) return base;
  const applied = Math.min(plan.months, currentReward.monthsLeft);
  return Math.max(1, base - Math.round(base * currentReward.percent * applied / (100 * plan.months)));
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
      $('billing-notice').textContent = error.message;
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
  $('billing-notice').textContent = '';
  for (const button of $('billing-plans').querySelectorAll('button')) button.disabled = true;
  try {
    const amount = fixedAmount ?? discountedAmount(plan);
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
    $('billing-notice').textContent = error.message;
  } finally {
    busy = false;
    for (const button of $('billing-plans').querySelectorAll('button')) button.disabled = false;
  }
}

async function refresh() {
  if (busy) return;
  try {
    const current = await request();
    currentReward = current.reward || null;
    showOrder(current.order);
    $('billing-notice').textContent = current.checkoutEnabled
      ? (currentReward ? `Đang áp dụng ưu đãi giới thiệu -${currentReward.percent}% (còn ${currentReward.monthsLeft} tháng).` : '')
      : 'Thanh toán tự động chưa mở. Liên hệ hỗ trợ để gia hạn.';
    const plans = $('billing-plans');
    plans.replaceChildren();
    if (!current.checkoutEnabled) return;
    if (!current.plans.length) $('billing-notice').textContent = 'Chưa có gói mở bán.';
    for (const plan of current.plans) {
      const finalPrice = discountedAmount(plan);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = plan.months + ' tháng · ' + money(finalPrice);
      button.addEventListener('click', () => create(plan));
      plans.append(button);
    }
  } catch (error) { $('billing-notice').textContent = error.message; }
}
$('billing-refresh').addEventListener('click',refresh);
refresh();
