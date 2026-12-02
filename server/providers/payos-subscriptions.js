'use strict';

const { createHmac } = require('node:crypto');
const { safeCompareText } = require('./bank-webhook');

const API = 'https://api-merchant.payos.vn/v2/payment-requests';
const CHECKOUT_HOST = 'pay.payos.vn';
const LINK_ID = /^[0-9a-f]{32}$/i;

function sign(data, key) {
  const canonical = Object.keys(data).sort().map(name => {
    const value = data[name];
    if (value == null || value === 'null' || value === 'undefined') return name + '=';
    return name + '=' + String(typeof value === 'object' ? JSON.stringify(value) : value);
  }).join('&');
  return createHmac('sha256', key).update(canonical).digest('hex');
}

function verified(data, signature, key) {
  return data && typeof data === 'object' && !Array.isArray(data)
    && typeof signature === 'string' && /^[0-9a-f]{64}$/i.test(signature)
    && safeCompareText(signature.toLowerCase(), sign(data, key));
}

function paymentWebhook(body, key) {
  const data = body?.data;
  if (!verified(data, body?.signature, key)) return null;
  if (body.code !== '00' || body.success !== true || data.code !== '00' || data.currency !== 'VND'
    || !Number.isSafeInteger(data.orderCode) || data.orderCode <= 0
    || !Number.isSafeInteger(data.amount) || data.amount <= 0
    || typeof data.paymentLinkId !== 'string' || !LINK_ID.test(data.paymentLinkId)
    || typeof data.reference !== 'string' || !/^[a-z0-9_-]{3,120}$/i.test(data.reference)) return { ignored: true };
  return { orderCode: data.orderCode, amount: data.amount, linkId: data.paymentLinkId, reference: data.reference.toUpperCase() };
}

function makePayosSubscriptions(env, fetchImpl = globalThis.fetch) {
  const clientId = String(env.SLINK_PAYOS_CLIENT_ID || '').trim();
  const apiKey = String(env.SLINK_PAYOS_API_KEY || '').trim();
  const checksumKey = String(env.SLINK_PAYOS_CHECKSUM_KEY || '').trim();
  let origin;
  try {
    const parsed = new URL(env.PUBLIC_ORIGIN);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.origin === parsed.href.slice(0, -1)) origin = parsed.origin;
  } catch { /* Payment request creation requires the deployment's HTTPS origin. */ }
  if (!(clientId && apiKey && checksumKey && origin)) return null;

  const headers = { 'content-type':'application/json', 'x-client-id':clientId, 'x-api-key':apiKey };
  async function readSigned(response) {
    if (!response.ok) throw new Error('payos_subscription_unavailable');
    const body = await response.json();
    if (body.code !== '00' || !verified(body.data, body.signature, checksumKey)) throw new Error('payos_subscription_unverified');
    return body.data;
  }
  return {
    webhook: body => paymentWebhook(body, checksumKey),
    async create({ orderCode, amount, expiredAt, storeId }) {
      const destination = origin + '/goi-slink?store=' + encodeURIComponent(storeId || '');
      const returnUrl = destination + '&billing=returned';
      const cancelUrl = destination + '&billing=cancelled';
      // The return URL only brings the owner back. The ledger trusts signed server events.
      const request = { orderCode, amount, description: 'SLINK GOI PRO', returnUrl, cancelUrl };
      const response = await fetchImpl(API, {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
        headers,
        body: JSON.stringify({ ...request, expiredAt, signature:sign(request,checksumKey) }),
      });
      const data = await readSigned(response);
      const url = new URL(data.checkoutUrl);
      if (url.origin !== 'https://' + CHECKOUT_HOST || url.username || url.password || !LINK_ID.test(data.paymentLinkId)
        || data.orderCode !== orderCode || data.amount !== amount || data.currency !== 'VND') throw new Error('payos_subscription_mismatch');
      return { linkId: data.paymentLinkId, checkoutUrl: url.href };
    },
    async recover({ orderCode, amount }) {
      const response = await fetchImpl(API + '/' + encodeURIComponent(orderCode), {
        method:'GET', redirect:'error', signal:AbortSignal.timeout(8000), headers,
      });
      const data = await readSigned(response);
      if (data.orderCode !== orderCode || data.amount !== amount || typeof data.id !== 'string' || !LINK_ID.test(data.id)) {
        throw new Error('payos_subscription_mismatch');
      }
      return { linkId:data.id, checkoutUrl:'https://' + CHECKOUT_HOST + '/web/' + data.id };
    },
  };
}

module.exports = { makePayosSubscriptions };
