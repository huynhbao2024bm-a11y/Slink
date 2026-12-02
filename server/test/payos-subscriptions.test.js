'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { makePayosSubscriptions } = require('../providers/payos-subscriptions');

const env = {
  PUBLIC_ORIGIN:'https://slink.invalid',
  SLINK_PAYOS_CLIENT_ID:'test-client',
  SLINK_PAYOS_API_KEY:'test-api',
  SLINK_PAYOS_CHECKSUM_KEY:'test-subscription-key',
};
const linkId = '1234567890abcdef1234567890abcdef';
const orderCode = 1000000000321;
const amount = 99000;

function responseSignature(data) {
  const canonical = Object.entries(data).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([key,value]) => key + '=' + value).join('&');
  return createHmac('sha256', env.SLINK_PAYOS_CHECKSUM_KEY).update(canonical).digest('hex');
}

test('payOS subscription checkout uses dedicated credentials and verifies provider checkout details', async () => {
  assert.equal(makePayosSubscriptions({ PUBLIC_ORIGIN:env.PUBLIC_ORIGIN, PAYOS_CHECKSUM_KEY:'store-webhook-key' }),null);
  let checkoutUrl = 'https://pay.payos.vn/web/' + linkId;
  let responseAmount = amount;
  const client = makePayosSubscriptions(env, async (url,options) => {
    assert.equal(url,'https://api-merchant.payos.vn/v2/payment-requests');
    assert.equal(options.headers['x-api-key'],env.SLINK_PAYOS_API_KEY);
    assert.equal(options.redirect,'error');
    const request = JSON.parse(options.body);
    assert.equal(request.orderCode,orderCode);
    assert.equal(request.amount,amount);
    assert.equal(request.returnUrl,env.PUBLIC_ORIGIN + '/goi-slink?store=&billing=returned');
    const { expiredAt,signature,...data } = request;
    assert.equal(expiredAt,1800000000);
    assert.equal(signature,responseSignature(data));
    const result = { checkoutUrl, paymentLinkId:linkId, orderCode, currency:'VND', amount:responseAmount };
    return {ok:true, json:async () => ({ code:'00', data:result, signature:responseSignature(result) })};
  });
  const create = () => client.create({orderCode,amount,expiredAt:1800000000});
  assert.deepEqual(await create(),{linkId,checkoutUrl});
  checkoutUrl = 'https://other.invalid/web/' + linkId;
  await assert.rejects(create,/mismatch/);
  checkoutUrl = 'https://pay.payos.vn/web/' + linkId;
  responseAmount = amount - 1;
  await assert.rejects(create,/mismatch/);
});

test('payOS subscription webhook recognizes only signed, successful, exact VND events', () => {
  const client = makePayosSubscriptions(env);
  const data = { orderCode, amount, paymentLinkId:linkId, reference:'FT-1000', code:'00', currency:'VND' };
  const event = { code:'00', success:true, data, signature:responseSignature(data) };
  assert.deepEqual(client.webhook(event),{orderCode,amount,linkId,reference:'FT-1000'});
  assert.equal(client.webhook({ ...event,data:{...data,amount:amount + 1} }),null);
  assert.deepEqual(client.webhook({ ...event,success:false }),{ignored:true});
  const fraction = {...data, amount:amount + 0.5};
  assert.deepEqual(client.webhook({ ...event,data:fraction,signature:responseSignature(fraction) }),{ignored:true});
});
