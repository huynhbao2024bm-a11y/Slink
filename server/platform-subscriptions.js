'use strict';

const path = require('node:path');
const { authenticate, requireCsrf, ApiError } = require('./auth');
const { UUID_PATTERN, withUser } = require('./db');
const { readPublicConfig, DEFAULT_PRICING_PLANS } = require('./platform-config');
const { makePayosSubscriptions } = require('./providers/payos-subscriptions');
const { sendLifecycleEmail } = require('./lifecycle-emails');
const { parseStrict, subscriptionCheckoutSchema, subscriptionCancelSchema } = require('./security-validation');

const PAGE = '/goi-slink';
const API = '/api/stores/:storeId/subscription-checkout';

function registerSubscriptionRoutes(app, { pool, env, payos = makePayosSubscriptions(env) }) {
  const checkoutEnabled = Boolean(payos) && env.SLINK_PAYOS_SUBSCRIPTIONS_ENABLED === 'true';
  async function owner(request, operation, payload = {}, storeId = request.params?.storeId) {
    const auth = await authenticate(pool, request);
    if (request.method !== 'GET') requireCsrf(request, env);
    if (!UUID_PATTERN.test(String(storeId || ''))) throw new ApiError(400,'invalid_store','Cửa hàng không hợp lệ.');
    try {
      return await withUser(pool, auth.userId, async client => {
        const result = await client.query('SELECT public.platform_subscription_owner($1,$2,$3::jsonb) AS value', [storeId,operation,JSON.stringify(payload)]);
        return result.rows[0].value;
      });
    } catch (error) {
      if (error.code === '42501') throw new ApiError(403,'subscription_owner_required','Chỉ chủ cửa hàng có thể quản lý tiền gói.');
      if (error.code === 'P0002') throw new ApiError(404,'subscription_not_found','Không tìm thấy yêu cầu thanh toán.');
      if (error.message === 'subscription_referral_manual') throw new ApiError(409,'subscription_referral_manual','Gói này có ưu đãi giới thiệu. Hãy liên hệ hỗ trợ để đối soát đúng số tiền.');
      if (error.message === 'subscription_checkout_open') throw new ApiError(409,'subscription_checkout_open','Bạn đang có một yêu cầu thanh toán. Hãy kiểm tra lại trước khi chọn gói khác.');
      if (error.code === '40001') throw new ApiError(409,'subscription_price_changed','Giá hoặc yêu cầu thanh toán đã thay đổi. Hãy tải lại và kiểm tra số tiền.');
      if (error.code === '22023') throw new ApiError(400,'subscription_invalid','Gói này hiện chưa thể thanh toán.');
      throw error;
    }
  }

  const assetFolder = path.join(__dirname,'..','admin');
  app.get(PAGE, async (request, reply) => {
    if (request.query?.store) {
      await owner(request, 'latest', {}, request.query.store);
    }
    return reply.header('cache-control','no-store').header('x-robots-tag','noindex, nofollow').sendFile('subscription.html',assetFolder);
  });
  app.get(PAGE + '/page.js', async (_request, reply) => reply.sendFile('subscription.js',assetFolder));
  app.get(PAGE + '/page.css', async (_request, reply) => reply.sendFile('admin.css',assetFolder));

  app.get('/api/stores/:storeId/subscription-status', async (request) => {
    const auth = await authenticate(pool, request);
    const storeId = request.params?.storeId;
    if (!UUID_PATTERN.test(String(storeId || ''))) throw new ApiError(400, 'invalid_store', 'Cửa hàng không hợp lệ.');
    try {
      return await withUser(pool, auth.userId, async (client) => {
        const result = await client.query('SELECT public.platform_store_subscription_status($1) AS value', [storeId]);
        return result.rows[0].value;
      });
    } catch (error) {
      if (error.code === '42501') throw new ApiError(403, 'forbidden', 'Bạn không có quyền xem gói dịch vụ của cửa hàng này.');
      if (error.code === 'P0002') throw new ApiError(404, 'store_not_found', 'Không tìm thấy cửa hàng.');
      throw error;
    }
  });

  app.get(API, async request => {
    if (request.query.orderCode !== undefined && !/^[1-9]\d{12,14}$/.test(String(request.query.orderCode))) {
      throw new ApiError(400,'subscription_invalid_order','Mã thanh toán không hợp lệ.');
    }
    const order = request.query.orderCode
      ? await owner(request,'status',{orderCode:request.query.orderCode})
      : await owner(request,'latest');
    const reward = await owner(request,'reward');
    const pricing = (await readPublicConfig(pool)).pricing?.value;
    const plans = Array.isArray(pricing?.plans) && pricing.plans.length ? pricing.plans : DEFAULT_PRICING_PLANS;
    return { order, plans, reward:reward || null, checkoutEnabled };
  });

  app.post(API + '/cancel', { config:{rateLimit:{max:8,timeWindow:'1 minute'}} }, async request => {
    const { orderCode } = parseStrict(subscriptionCancelSchema, request.body, 'Mã thanh toán không hợp lệ.');
    return owner(request,'cancel',{orderCode});
  });

  app.post(API, { config:{rateLimit:{max:8,timeWindow:'1 minute'}} }, async request => {
    const { requestId, months, expectedAmount, tier, planCode } = parseStrict(subscriptionCheckoutSchema, request.body, 'Chọn đúng gói và kiểm tra số tiền.');
    if (!checkoutEnabled) throw new ApiError(503,'subscription_not_configured','Thanh toán tự động chưa mở. Hãy liên hệ hỗ trợ.');
    const checkout = await owner(request,'reserve',{ requestId, months, expectedAmount, tier: tier || 'pro', planCode: planCode || null });
    if (checkout.checkoutUrl || checkout.status !== 'pending') return checkout;
    const args = { orderCode:checkout.orderCode, amount:checkout.amount, storeId:request.params.storeId,
      expiredAt:Math.floor(Date.parse(checkout.expiresAt)/1000) };
    let provider;
    try { provider = await payos.create(args); }
    catch {
      // A POST can reach the provider even if its response was lost. Keep the same order code.
      try { provider = await payos.recover(args); }
      catch { throw new ApiError(503,'subscription_provider_unavailable','Chưa lấy được liên kết. Thử lại yêu cầu này sau ít phút.'); }
    }
    return owner(request,'attach',{orderCode:checkout.orderCode,...provider});
  });

  app.post('/api/webhooks/payos-subscriptions', async (request, reply) => {
    if (!payos) return reply.code(503).send({code:'subscription_not_configured'});
    const event = payos.webhook(request.body);
    if (!event) return reply.code(401).send({code:'subscription_invalid_signature'});
    if (event.ignored || event.amount > 1000000000) return {status:'ignored'};
    const result = await pool.query('SELECT public.platform_subscription_receive($1,$2,$3,$4) AS status',
      [event.orderCode,event.linkId,event.reference,event.amount]);
    const status = result.rows[0].status;
    if (status === 'paid') {
      pool.query('SELECT store_id, months, amount_vnd FROM public.platform_subscription_checkouts WHERE order_code = $1', [event.orderCode])
        .then((r) => {
          const row = r.rows[0];
          if (row?.store_id) {
            sendLifecycleEmail(pool, env, 'payment_success', {
              storeId: row.store_id,
              reference: String(event.orderCode),
              amountVnd: row.amount_vnd,
              months: row.months,
              channel: 'payos',
              eventKey: `payos:${event.orderCode}:paid`,
            }).catch(() => {});
          }
        }).catch(() => {});
    }
    if (status === 'mismatch' || status === 'review') {
      request.log.warn({ status, orderCode:event.orderCode },'Slink subscription payment requires reconciliation');
    }
    if (status === 'awaiting_link') return reply.code(503).send({status});
    return {status};
  });
}

module.exports = { registerSubscriptionRoutes };
