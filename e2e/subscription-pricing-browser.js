'use strict';

const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { buildServer } = require('../server');
const { openPGliteRuntime } = require('../server/pglite-runtime');
const {
  completeSequentialOnboarding,
  assertNoHorizontalOverflow,
  loadPlaywright,
  launchBrowser,
} = require('./commercial-responsive');

const SCREENSHOT_DIR = path.join(__dirname, '..', '.local-data', 'billing-evidence');

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function run() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const key = 'browser-tier-payos-checksum';
  const signature = (data) => createHmac('sha256', key)
    .update(Object.keys(data).sort().map((k) => k + '=' + data[k]).join('&'))
    .digest('hex');

  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'slink-e2e-bill-'));
  const port = await pickFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const runtime = await openPGliteRuntime({
    dataDirectory: dataDir,
    migrationsDirectory: path.join(__dirname, '..', 'server', 'migrations'),
  });
  let otp;
  const adminEmail = 'billing-admin@example.com';
  const env = {
    SLINK_SUPER_ADMIN_EMAILS:adminEmail,
    SLINK_ADMIN_OTP_SECRET:randomUUID(),
    NODE_ENV: 'test',
    PUBLIC_ORIGIN: origin,
    DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
    SLINK_PAYOS_SUBSCRIPTIONS_ENABLED: 'true',
    SLINK_PAYOS_CLIENT_ID: 'e2e-client',
    SLINK_PAYOS_API_KEY: 'e2e-api',
    SLINK_PAYOS_CHECKSUM_KEY: key,
  };
  const subscriptionPayos = {
    create: async ({ orderCode, amount }) => {
      const linkId = String(orderCode).padStart(32, 'b').slice(0, 32);
      return { linkId, checkoutUrl: 'https://pay.payos.vn/web/' + linkId, amount, sig: signature({ orderCode, amount }) };
    },
    recover: async ({ orderCode }) => ({
      linkId: String(orderCode).padStart(32, 'b').slice(0, 32),
      checkoutUrl: 'https://pay.payos.vn/web/' + String(orderCode).padStart(32, 'b').slice(0, 32),
    }),
    webhook: () => ({ ignored: true }),
  };

  const server = await buildServer({ pool: runtime.pool, logger: false, env, subscriptionPayos,
    sendAdminOtp: async (_env, _email, _subject, body) => { otp = body.match(/\b\d{6}\b/)[0]; return { delivered:true }; },
  });
  await server.listen({ port, host: '127.0.0.1' });

  const { chromium } = loadPlaywright();
  const browser = await launchBrowser(chromium);
  const errors = [];

  try {
    // Enable VietQR + SLINK20 directly in temp DB
    await runtime.pool.query('RESET ROLE');
    await runtime.pool.query(
      `INSERT INTO public.platform_config(key, value) VALUES('vietqr', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, revision = public.platform_config.revision + 1`,
      [JSON.stringify({ enabled: true, bankBin: '970422', bankName: 'MB Bank', accountNo: '0999888777', accountName: 'SLINK CO', transferPrefix: 'SLK', note: 'Ghi đúng nội dung.' })]
    );
    await runtime.pool.query(
      `INSERT INTO public.platform_promo_codes(code, discount_type, discount_value, max_uses, enabled, valid_from, valid_until)
       VALUES('SLINK20', 'percent', 20, 50, true, now() - interval '1 hour', now() + interval '7 days')
       ON CONFLICT (code) DO UPDATE SET enabled = true`
    );

    // 1. Logged-out public visitor on Desktop (1440x900) & Mobile (390x844)
    const pubCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pubPage = await pubCtx.newPage();
    pubPage.on('console', (m) => { if (m.type() === 'error') errors.push(`pub console: ${m.text()}`); });
    pubPage.on('pageerror', (e) => errors.push(`pub pageerror: ${e.message}`));
    pubPage.on('response', (r) => { if (r.status() >= 500) errors.push(`pub 5xx: ${r.status()} ${r.url()}`); });

    await pubPage.goto(origin + '/goi-slink', { waitUntil: 'load' });
    await pubPage.locator('#billing-plans .plan-card').first().waitFor({ state: 'visible' });

    // Default active tab = Theo tháng -> Free 0đ, Pro 99.000 đ, Business 179.000 đ
    const monthlyText = await pubPage.locator('#billing-plans').textContent();
    assert.match(monthlyText, /Miễn phí/);
    assert.match(monthlyText, /99\.000/);
    assert.match(monthlyText, /179\.000/);

    // Switch to Theo năm -> 990.000 đ and 1.779.000 đ
    await pubPage.locator("#billing-cycle-toggle button[data-cycle='yearly']").click();
    const yearlyText = await pubPage.locator('#billing-plans').textContent();
    assert.match(yearlyText, /990\.000/);
    assert.match(yearlyText, /1\.779\.000/);
    assert.match(yearlyText, /Điều chuyển và kiểm kê hàng/);
    assert.match(yearlyText, /198\.000/);

    await assertNoHorizontalOverflow(pubPage, 'goi-slink-public-desktop');
    await pubPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'goi_slink_yearly_desktop.png'), fullPage: true });
    await pubPage.setViewportSize({ width: 390, height: 844 });
    await pubPage.waitForTimeout(150);
    await assertNoHorizontalOverflow(pubPage, 'goi-slink-public-mobile');
    await pubPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'goi_slink_yearly_mobile.png'), fullPage: true });
    const benefits = pubPage.locator('[data-plan-code=pro_yearly] .plan-benefits');
    assert.equal(await benefits.locator('ul').isVisible(), false);
    await benefits.locator('summary').click();
    await benefits.locator('ul').waitFor();
    await pubPage.setViewportSize({ width: 320, height: 720 });
    await assertNoHorizontalOverflow(pubPage, 'plans-small');
    await pubPage.setViewportSize({ width: 768, height: 1024 });
    await pubPage.locator('[data-plan-code=business_yearly] ul').waitFor();
    await assertNoHorizontalOverflow(pubPage, 'plans-tablet');
    // Missing data must not be replaced with guessed public prices.
    await pubPage.route('**/api/platform/bootstrap', route => route.fulfill({ json:{} }), { times:1 });
    await pubPage.reload();
    await pubPage.locator('#retry').waitFor();
    assert.equal(await pubPage.locator('.plan-card').count(), 0);
    await pubPage.locator('#retry').click();
    await pubPage.locator('[data-plan-code=pro_monthly]').waitFor();
    await pubCtx.close();

    // 2. Logged-in owner visits /goi-slink WITHOUT ?store= (tests auto-detect store, promo apply, VietQR Business Yearly, payOS checkout/cancel)
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ownerCtx.route('https://img.vietqr.io/**', route => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80"><text x="8" y="40">QR thử · Không chuyển tiền</text></svg>' }));
    const page = await ownerCtx.newPage();
    page.setDefaultTimeout(7000);
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`owner console: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`owner pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 500) errors.push(`owner 5xx: ${r.status()} ${r.url()}`); });

    const email = `billing-ui-${randomUUID().slice(0, 6)}@example.com`;
    const reg = await page.request.post(origin + '/api/auth/register', {
      headers: { origin },
      data: { email, password: 'Browser-Billing-Password-123!', displayName: 'Chủ Shop Billing', storeName: 'Cửa Hàng Nâng Cấp QA' },
    });
    assert.equal(reg.status(), 201);
    await page.goto(origin, { waitUntil: 'load' });
    await completeSequentialOnboarding(page, { model: 'fashion' });

    // Navigate directly to /goi-slink (no query param) -> auto-detects owner store
    await page.goto(origin + '/goi-slink', { waitUntil: 'load' });
    await page.locator('#billing-plan-summary').waitFor({ state: 'visible' });
    assert.match(await page.locator('#billing-plan-summary').textContent() || '', /dùng thử/i);
    await page.locator("#billing-cycle-toggle button[data-cycle='yearly']").click();

    // Select Business Yearly (1,779,000) & apply promo SLINK20 (-20% -> 1,423,200)
    await page.locator("[data-plan-code='business_yearly'] button.btn-subtle").click();
    await page.locator('#promo-code-input').fill('SLINK20');
    await page.locator('#promo-apply-btn').click();
    await page.locator('#promo-status').getByText(/SLINK20/).waitFor({ state: 'visible' });
    assert.match(await page.locator('#checkout-summary-card').textContent() || '', /1\.423\.200/);

    // The server commits the order, but the first HTTP response is lost.
    let firstQr;
    await page.route('**/vietqr-orders', async route => {
      const upstream = await route.fetch();
      assert.equal(upstream.status(), 200);
      firstQr = (await upstream.json()).order.id;
      await route.fulfill({ status:200, contentType:'application/json', body:'{' });
    }, { times:1 });
    await page.locator('#summary-cta-row button', { hasText:/VietQR/ }).click();
    await page.locator('#vietqr-content').getByText(/Chưa xác nhận được/).waitFor();
    // Retry exactly the same intent, now with a complete response.
    await page.locator("#summary-cta-row button", { hasText: /VietQR/ }).click();
    await page.locator('#vietqr-content .vietqr-copy-row').first().waitFor({ state: 'visible' });
    assert.match(await page.locator('#vietqr-content').textContent() || '', /1\.423\.200/);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'goi_slink_owner_checkout_desktop.png'), fullPage: true });
    await assertNoHorizontalOverflow(page, 'goi-slink-owner-desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'goi-slink-owner-mobile');

    // Trigger payOS checkout & cancel
    await page.locator("#billing-plans [data-plan-code='pro_yearly'] button").click();
    assert.equal(await page.locator('#promo-code-input').inputValue(), '');
    await page.locator('#summary-cta-row button', { hasText: /payOS/ }).click();
    await page.locator('#billing-cancel').waitFor({ state: 'visible' });
    await page.locator('#billing-cancel').click();
    await page.locator('#billing-state').getByText(/Đã hủy yêu cầu/).waitFor({ state: 'visible' });
    const denied = await page.request.get(origin + '/api/platform/settings');
    assert.equal(denied.status(), 403);
    const adminCtx = await browser.newContext({ viewport:{ width:1440, height:900 } });
    const admin = await adminCtx.newPage();
    admin.setDefaultTimeout(7000);
    admin.on('pageerror', e => errors.push(e.message));
    const registration = await admin.request.post(origin + '/api/auth/register', {
      headers:{ origin }, data:{ email:adminEmail, password:randomUUID() + 'Aa!', displayName:'Quản trị thử', storeName:'Cửa hàng kiểm thử' },
    });
    assert.equal(registration.status(), 201);
    const adminId = (await registration.json()).user.id;
    await runtime.pool.query('RESET ROLE');
    await runtime.pool.query('UPDATE public.users SET email_verified_at = now() WHERE id = $1', [adminId]);
    await runtime.pool.query("INSERT INTO public.platform_admins (user_id,role,enabled) VALUES ($1,'super',true)", [adminId]);
    const headers = { origin, 'x-csrf-token': decodeURIComponent((await adminCtx.cookies()).find(c => c.name === 'slink_csrf').value) };
    const post = (url,data) => admin.request.post(origin + '/api/platform/' + url, { headers, data });
    assert.equal((await post('session/request',{})).status(), 200);
    assert.equal((await post('session/verify',{ code:otp })).status(), 200);
    await runtime.pool.query('RESET ROLE');
    const orders = (await runtime.pool.query('SELECT id FROM public.platform_vietqr_orders')).rows;
    assert.equal(orders.length, 1);
    const qrId = orders[0].id;
    assert.equal(qrId, firstQr);
    await admin.goto(origin + '/quan-tri-noi-bo');
    await admin.locator('[data-jump-tab="vietqr-orders"]').click();
    const review = admin.locator('[data-cp-action="vietqr-approve"]');
    await review.waitFor();
    assert.equal(await review.getAttribute('data-id'), qrId);
    await review.click();
    assert.match(await admin.locator('#confirm-summary').innerText(), /Business.*1\.423\.200/);
    await admin.locator('#cancel').click();
    await runtime.pool.query('RESET ROLE');
    assert.equal((await runtime.pool.query('SELECT count(*)::int AS cnt FROM platform_subscription_payments')).rows[0].cnt,0);
    await review.click();
    await admin.locator('#reason').fill('Đối chiếu giao dịch thử');
    const decision = admin.waitForResponse(r => r.url().endsWith('/' + qrId + '/review'));
    await admin.locator('#submit').click();
    const approved = await decision;
    assert.equal(approved.status(),200);
    await admin.locator('.transfer-review .badge-success').waitFor();
    await admin.locator('[data-tab="saas-finance"]').click();
    assert.match(await admin.locator('[data-month-revenue]').innerText(), /1\.423\.200/);
    await capture('admin-finance');
    await page.reload();
    await page.locator('#billing-plan-summary').filter({ hasText:'Business' }).waitFor();
    const sql = async text => {
      await runtime.pool.query('RESET ROLE');
      return (await runtime.pool.query(text)).rows[0];
    };
    const payment = await sql('SELECT amount_vnd::text AS amount, plan_tier AS tier FROM platform_subscription_payments');
    assert.deepEqual(payment,{ amount:'1423200', tier:'business' });
    await admin.goto(origin + '/quan-tri-noi-bo');
    await admin.locator('[data-net-revenue]').waitFor();
    assert.match(await admin.locator('[data-net-revenue]').innerText(), /1\.423\.200/);
    await admin.locator('[data-chart-metric="revenueVnd"]').click();
    assert.match(await admin.locator('.trend-total').innerText(), /1\.423\.200/);
    async function capture(name) {
      await admin.evaluate(() => document.fonts.ready);
      await assertNoHorizontalOverflow(admin, name);
      await admin.screenshot({ path:path.join(SCREENSHOT_DIR, name + '.png'), fullPage:!name.startsWith('admin-plans'), mask:[admin.locator('#sidebar-user')],maskColor:"#f4f7f5" });
    }
    await capture('admin-overview');
    await admin.setViewportSize({width:390,height:844});
    const topPx = Math.round((await admin.locator('[data-net-revenue]').boundingBox()).y);
    assert.ok(topPx < 175, 'Net revenue should be near the top on mobile');
    await capture('admin-mobile');
    await admin.locator('[data-chart-select]').selectOption('orders');
    await admin.locator('[data-chart-select]').selectOption('revenueVnd');
    assert.match(await admin.locator('.trend-total').innerText(), /1\.423\.200/);
    await admin.locator('#sidebar-toggle').click();
    await admin.keyboard.press('Escape');
    assert.equal(await admin.locator('#sidebar-nav').isVisible(), false);
    await admin.locator('#sidebar-toggle').click();
    await assertNoHorizontalOverflow(admin, 'navigation');
    await admin.locator('[data-tab=pricing]').click();
    const rows = admin.locator('[data-pricing-plan-row]');
    await rows.first().waitFor();
    assert.equal(await rows.count(),4);
    await rows.first().locator(':scope > summary').click();
    const options = rows.first().locator('.plan-options');
    assert.equal(await options.locator('textarea').isVisible(),false);
    await capture('admin-plans-mobile');
    await options.locator('summary').click();
    await options.locator('textarea').waitFor();
    await options.locator('summary').click();
    await admin.evaluate(() => window.scrollTo(0,0));
    await admin.setViewportSize({width:1440,height:900});
    await admin.evaluate(() => window.scrollTo(0,0));
    await capture('admin-plans');
    await admin.locator('[data-add-pricing-plan]').click();
    assert.equal(await rows.count(),5);
    await rows.last().locator('[data-remove-row]').click();
    assert.equal(await rows.count(),4);
    const plansBefore = (await (await admin.request.get(origin + '/api/platform/settings')).json()).pricing.value.plans;
    const price = rows.first().locator('[data-plan-field=priceVnd]');
    assert.equal(await price.inputValue(),'99000');
    await price.fill('123456');
    assert.match(await rows.first().locator('summary strong').innerText(), /123\.456/);
    await rows.last().locator(':scope > summary').click();
    await rows.last().locator('[data-plan-field=hidden]').selectOption('true');
    assert.equal(await rows.last().locator('summary .badge').innerText(), 'Đang ẩn');
    await admin.locator('.price-editor button[type=submit]').click();
    await admin.locator('#reason').fill('Kiểm tra giá và ẩn kỳ năm');
    await admin.locator('#confirm-word').fill('XAC NHAN');
    const saved = admin.waitForResponse(r => r.url().endsWith('/api/platform/settings') && r.request().method() === 'POST');
    await admin.locator('#submit').click();
    const response = await saved;
    assert.equal(response.status(),200,await response.text());
    const storeId = (await reg.json()).stores[0].id;
    const csrf = decodeURIComponent((await ownerCtx.cookies()).find(c => c.name === 'slink_csrf').value);
    const stale = await page.request.post(origin + '/api/stores/' + storeId + '/vietqr-orders', {
      headers:{ origin, 'x-csrf-token':csrf, 'idempotency-key':randomUUID() },
      data:{ planCode:'pro_monthly', tier:'pro', months:1, expectedAmount:99000 },
    });
    assert.equal(stale.status(),409);
    assert.equal((await sql('SELECT count(*)::int AS n FROM platform_vietqr_orders')).n,1);
    const stored = await sql("SELECT revision, value FROM platform_config WHERE key='pricing'");
    const expected = structuredClone(plansBefore);
    expected[0].priceVnd = 123456;
    expected[3].hidden = true;
    assert.deepEqual(stored.value.plans,expected);
    await admin.reload();
    await admin.locator('[data-tab=pricing]').click();
    await rows.first().waitFor();
    assert.equal(await price.inputValue(),'123456');
    const data = await (await page.request.get(origin + '/api/platform/bootstrap')).json();
    assert.equal(data.pricing.plans.find(p => p.code === 'pro_monthly').priceVnd,123456);
    assert.ok(!data.pricing.plans.some(p => p.code === 'business_yearly'));
    await page.reload();
    await page.locator('[data-plan-code=pro_monthly]').waitFor();
    assert.match(await page.locator('[data-plan-code=pro_monthly] .price').innerText(), /123\.456/);
    await page.locator('[data-cycle=yearly]').click();
    assert.equal(await page.locator('[data-plan-code=business_yearly]').count(),0);
    await page.locator('[data-cycle=monthly]').click();
    await page.setViewportSize({ width:1440,height:900 });
    await page.screenshot({path:path.join(SCREENSHOT_DIR,'owner-after.png'),fullPage:true});
    await page.locator('[data-plan-code=pro_monthly] button').click();
    assert.match(await page.locator('#summary-cta-row').innerText(), /123\.456/);
    await page.locator('#summary-cta-row button', { hasText:/VietQR/ }).click();
    await page.locator('#vietqr-content .vietqr-copy-row').first().waitFor();
    const newQuote = await sql("SELECT amount_vnd::text AS amount, plan_tier AS tier FROM platform_vietqr_orders WHERE status='pending'");
    assert.deepEqual(newQuote,{ amount:'123456', tier:'pro' });
    const tabs = await admin.locator('#sidebar-nav [data-tab]:visible').evaluateAll(nodes => nodes.map(n => n.dataset.tab));
    assert.ok(tabs.includes('pricing') && tabs.includes('saas-finance') && tabs.includes('users'));
    const widths = [1440, 390, 320, 768];
    for (const tab of tabs) {
      console.log('Checking admin tab', tab);
      await admin.setViewportSize({ width:1440, height:900 });
      await admin.locator('[data-tab="' + tab + '"]').click();
      await admin.waitForFunction(name => {
        const workspace = document.querySelector('#workspace-section');
        return workspace.dataset.tab === name && document.querySelector('#list').textContent !== 'Đang tải…'
          && !workspace.textContent.includes('Chưa tải được dữ liệu. Bấm Làm mới');
      },tab,{ timeout:6000 });
      for (const width of widths) {
        await admin.setViewportSize({ width, height:844 });
        await assertNoHorizontalOverflow(admin, 'admin-' + tab + '-' + width).catch(err => {
          errors.push(err.message);
          console.log('OVER', tab, width, err.message.slice(0,400));
        });
      }
    }
    await admin.setViewportSize({ width:1440, height:900 });
    const go = tab => admin.locator('#sidebar-nav [data-tab="' + tab + '"]').click();
    const cpForm = name => admin.locator('[data-cp-form="' + name + '"]');
    const posts = [];
    admin.on('request', req => {
      if (req.method() === 'POST') posts.push(new URL(req.url()).pathname);
    });
    async function submitCP(form, endpoint = 'config/extended') {
      const expected = '/api/platform/' + endpoint;
      const count = posts.length;
      const waiting = admin.waitForResponse(r => r.url().endsWith(expected) && r.request().method() === 'POST');
      const prev = await form.elementHandle();
      await form.locator('button[type=submit]').click();
      const response = await waiting;
      assert.equal(response.ok(), true, endpoint + ' returned ' + response.status() + (response.ok() ? '' : ' ' + (await response.text()).slice(0,150)));
      await admin.waitForFunction(node => !node.isConnected, prev);
      assert.deepEqual(posts.slice(count), [expected]);
      assert.equal(await admin.locator('#confirm-form').isVisible(), false);
    }
    await go('feature-flags');
    const voice = admin.locator('[data-flag-key=ai_voice_order]');
    await admin.setViewportSize({width:390,height:844});
    const fieldSearch = admin.locator('#search');
    await fieldSearch.fill('giong noi');
    await voice.waitFor();
    assert.equal(await admin.locator('[data-flag-card]:visible').count(),1);
    await voice.locator('[data-find-store]').fill(storeId.slice(0,8));
    await voice.locator('[data-add-store]').first().click();
    assert.equal(await voice.locator('[data-flag-field=allowedStoreIds]').inputValue(),storeId);
    await voice.locator('[data-remove-store]').click();
    assert.equal(await voice.locator('[data-flag-field=allowedStoreIds]').inputValue(),'');
    await admin.evaluate(() => window.scrollTo(0,0));
    await admin.screenshot({path:path.join(SCREENSHOT_DIR,'admin-flags-mobile.png'),mask:[admin.locator('#sidebar-user')]});
    await voice.locator('[data-flag-field=status]').selectOption('stopped');
    await fieldSearch.fill('');
    assert.equal(await admin.locator('[data-flag-card]:visible').count(),4);
    await admin.setViewportSize({width:1440,height:900});
    await voice.locator('[data-flag-plan=business]').uncheck();
    await submitCP(cpForm('config-flags'));
    await admin.reload();
    await go('feature-flags');
    assert.equal(await voice.locator('[data-flag-field=status]').inputValue(), 'stopped');
    assert.equal(await voice.locator('[data-flag-plan=business]').isChecked(), false);
    const settingsAfter = async () => (await admin.request.get(origin + '/api/platform/settings')).json();
    assert.equal((await settingsAfter())['feature-flags'].value.ai_voice_order.killSwitch, true);
    await go('cms');
    const qr = cpForm('config-vietqr');
    const oldQR = (await settingsAfter()).vietqr;
    await qr.locator('[name=note]').fill('Nội dung đang soạn');
    await qr.locator('button[type=submit]').click();
    await admin.locator('#cancel').click();
    const home = cpForm('config-cms-home');
    await home.locator('[name=heroCtaPrimary]').fill('Mở cửa hàng kiểm thử');
    await home.locator('[name=heroCtaSecondary]').fill('Chọn gói');
    await home.locator('[data-add-cms-faq]').click();
    await home.locator('[data-faq-field=q]').last().fill('Kiểm tra FAQ');
    await home.locator('[data-faq-field=a]').last().fill('Bản thử nội bộ');
    await submitCP(home);
    assert.equal(await qr.locator('[name=note]').inputValue(), 'Nội dung đang soạn');
    assert.deepEqual((await settingsAfter()).vietqr, oldQR);
    const preview = await browser.newPage();
    await preview.goto(origin);
    await preview.getByText('Mở cửa hàng kiểm thử',{exact:true}).waitFor();
    assert.equal(await preview.locator('.lp-nav-link[href="/goi-slink"]').textContent(), 'Chọn gói');
    assert.match(await preview.locator('#platform-public-footer').textContent(), /Kiểm tra FAQ/);
    await preview.close();
    await qr.locator('button[type=submit]').click();
    await admin.locator('#reason').fill('Đối soát trên dữ liệu thử');
    await admin.locator('#confirm-word').fill('XAC NHAN');
    const qrSaved = admin.waitForResponse(r => r.url().endsWith('/api/platform/config/extended'));
    await admin.locator('#submit').click();
    assert.equal((await qrSaved).ok(), true);
    await admin.locator('#confirm-form').waitFor({state:'hidden'});
    assert.equal((await settingsAfter()).vietqr.value.note, 'Nội dung đang soạn');
    const announcement = cpForm('announcement-create');
    await announcement.locator('[name=title]').fill('Chào cửa hàng thử');
    await announcement.locator('[name=body]').fill('Nội dung gửi riêng');
    await announcement.locator('[name=targetSegment]').selectOption('store');
    await announcement.locator('[data-find-store]').fill(storeId.slice(0,8));
    await announcement.locator('[data-add-store="' + storeId + '"]').click();
    assert.equal(await announcement.locator('[name=storeId]').inputValue(),storeId);
    await submitCP(announcement, 'announcements');
    const inbox = await page.request.get(origin + '/api/stores/' + storeId + '/announcements');
    assert.ok((await inbox.json()).items.some(n => n.body === 'Nội dung gửi riêng'));
    await go('promos');
    const promo = cpForm('promo-upsert');
    await promo.locator('[name=code]').fill('DEMO-STORE');
    await promo.locator('[name=note]').fill('Ưu đãi đầu tháng');
    await submitCP(promo, 'promos');
    const search = admin.locator('#search');
    await search.fill('khong-co-ma-nay');
    await search.press('Enter');
    await admin.locator('[data-cp-action=promo-edit][data-id="DEMO-STORE"]').waitFor({state:'detached'});
    await search.fill('uu dai dau');
    await search.press('Enter');
    await admin.locator('[data-cp-action=promo-edit][data-id="DEMO-STORE"]').click();
    assert.equal(await promo.locator('[name=code]').inputValue(), 'DEMO-STORE');
    await promo.locator('[name=discountValue]').fill('17');
    await submitCP(promo, 'promos');
    await admin.keyboard.press('Control+k');
    await admin.locator('#cmdk-input').fill('DEMO-STORE');
    await admin.locator('[data-cmdk-kind=promo][data-cmdk-id="DEMO-STORE"]').click();
    assert.equal(await search.inputValue(), 'DEMO-STORE');
    await admin.locator('#list').getByText('17%', {exact:true}).waitFor();
    await go('tax-compliance');
    const remote = cpForm('config-remote');
    await remote.locator('[name=maxImageUploadMb]').fill('4');
    await remote.locator('[name=loginMaxAttempts]').fill('3');
    await remote.locator('[name=pwaVersionNote]').fill('Ghi chú nội bộ thử');
    await submitCP(remote);
    const boot = (await (await page.request.get(origin + '/api/platform/bootstrap')).json());
    assert.equal(boot.remoteConfig.maxImageUploadMb,4);
    assert.equal(boot.remoteConfig.defaultTrialDays,boot.pricing.trialDays);
    assert.equal(boot.remoteConfig.loginMaxAttempts,undefined);
    const tax = cpForm('config-tax-rules');
    await tax.locator('[name=reportHeaderNote]').fill('Kiểm tra sổ Excel');
    await tax.locator('[data-add-tax-rule]').click();
    await tax.locator('[data-tax-field=code]').last().fill('TEST');
    await tax.locator('[data-tax-field=name]').last().fill('Mức tham khảo thử');
    await submitCP(tax);
    const bookResponse = await page.request.get(origin + '/api/stores/' + storeId + '/exports/accounting-tt152.xlsx?from=2026-05-01&to=2026-05-02');
    assert.equal(bookResponse.status(),200);
    const book = new (require('exceljs').Workbook)();
    await book.xlsx.load(await bookResponse.body());
    assert.equal(book.worksheets.length,2);
    for (const sheet of book.worksheets) assert.match(JSON.stringify(sheet.getSheetValues()), /Kiểm tra sổ Excel/);
    assert.match(JSON.stringify(book.worksheets[0].getSheetValues()), /Mức tham khảo thử/);
    await go('cms');
    const guides = cpForm('config-guides');
    await guides.locator('[name=title]').fill('Hướng dẫn cửa hàng kiểm thử');
    await guides.locator('[data-add-guide-cat]').click();
    const category = guides.locator('[data-guide-cat]').last();
    await category.locator('[data-cat-field=id]').fill('testing');
    await category.locator('[data-cat-field=name]').fill('Nhóm thử');
    await category.locator('[data-add-guide-article]').click();
    await category.locator('[data-art-field=id]').last().fill('test-guide');
    await category.locator('[data-art-field=title]').last().fill('Bài kiểm thử');
    await category.locator('textarea').last().fill('Hướng dẫn nhập hàng nội bộ');
    await submitCP(guides);
    const guidePage = await page.request.get(origin + '/huong-dan');
    assert.match(await guidePage.text(), /Hướng dẫn nhập hàng nội bộ/);
    await go('stores');
    const inspect = admin.locator('[data-inspect=store][data-id="' + storeId + '"]');
    await inspect.click();
    const crm = admin.locator('#cp-store-override-form');
    await crm.locator('[name=crmNote]').fill('Hồ sơ kiểm thử');
    await crm.locator('[data-override-flag=ai_invoice_scan]').selectOption('false');
    const crmSaved = admin.waitForResponse(r => r.url().endsWith('/' + storeId + '/override'));
    await crm.locator('[type=submit]').click();
    assert.equal((await crmSaved).status(),200);
    await admin.locator('#drawer-close').click();
    await inspect.click();
    assert.equal(await crm.locator('[name=crmNote]').inputValue(),'Hồ sơ kiểm thử');
    assert.equal(await crm.locator('[data-override-flag=ai_invoice_scan]').inputValue(),'false');
    await admin.locator('#drawer-close').click();
    await go('payments');
    const download = admin.waitForEvent('download');
    await admin.locator('#payments-export-form button').click();
    assert.equal(await (await download).failure(),null);
    await go('settings');
    await admin.locator('[data-config-key=flags]').waitFor();
    await search.fill('bao tri');
    assert.equal(await admin.locator('#list form[data-config-key=maintenance]').isVisible(),true);
    assert.equal(await admin.locator('#list form[data-config-key=flags]').isVisible(),false);
    await search.fill('khong co ten config nay');
    assert.match(await admin.locator('[data-setting-results]').innerText(),/Không tìm thấy/);
    await search.fill('');
    const settingsForms = await admin.locator('#list form[data-config-key]').evaluateAll(nodes => nodes.map(n => n.dataset.configKey));
    assert.ok(settingsForms.length >= 10);
    for (const key of settingsForms) {
      console.log('Check setting', key);
      const form = admin.locator('#list form[data-config-key="' + key + '"]');
      const before = Number(await form.getAttribute('data-revision'));
      if (await form.locator('[name=body]').count()) await form.locator('[name=body]').fill('# Chỉ dùng để kiểm tra · ' + key);
      if (key === 'identity') await form.locator('[name=legalName]').fill('Đơn vị kiểm thử');
      if (key === 'banner') await form.locator('[name=message]').fill('Thông báo thử');
      await form.locator('button[type=submit]').click();
      await admin.locator('#reason').fill('Kiểm tra lưu mục ' + key);
      await admin.locator('#confirm-word').fill('XAC NHAN');
      const result = admin.waitForResponse(r => r.url().endsWith('/api/platform/settings') && r.request().method() === 'POST');
      await admin.locator('#submit').click();
      const posted = await result;
      assert.equal(posted.status(),200,key + ' returned ' + posted.status() + (posted.ok() ? '' : (await posted.text()).slice(0,150)));
      await admin.locator('#confirm-form').waitFor({state:'hidden'});
      assert.equal((await settingsAfter())[key].revision,before + 1,key);
    }
    const verifiedWrites = ['settings-filter',...settingsForms,'guide-published','store-override','CSV','remote-config','TT152-workbook','feature-flags-reload','VietQR-cancel-and-confirm','unsaved-draft','published-homepage',
      'store-announcement','promo-create-search-update','quick-search'];
    const proof = { verifiedWrites, environment:'Isolated PGlite + Chrome. Test accounts and simulated payment only.',
      tabs, widths, mobileRevenueTopPx:topPx, pendingQuote:newQuote,
      lostResponseRetrySameOrder:qrId === firstQr, ordersAfterRetry:orders.length, staleQuoteStatus:stale.status(),
      checkedAt:new Date().toISOString(), nonAdminSettingsStatus:denied.status(), payment,
      monthlyRevenue:await admin.request.get(origin + '/api/platform/saas-finance').then(r => r.json()).then(f => f.revenueThisMonthVnd),
      overview:await admin.request.get(origin + '/api/platform/traction').then(r => r.json()).then(t => t.revenueVnd),
      storePlan:await page.locator('#billing-plan-summary').innerText(),
      pricing:{ initial:plansBefore[0].priceVnd, saved:stored.value.plans[0].priceVnd, revision:stored.revision,
        publicPrice:data.pricing.plans[0].priceVnd, displayed:await page.locator('[data-plan-code=pro_monthly] .price').innerText(),
        visible:data.pricing.plans.map(p=>p.code), hidden:stored.value.plans.filter(p=>p.hidden).map(p=>p.code) } };
    assert.equal(proof.monthlyRevenue,Number(payment.amount));
    assert.equal(proof.overview,payment.amount);
    await adminCtx.close();
    await ownerCtx.close();

    assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join(' | ')}`);
    await fsp.writeFile(path.join(SCREENSHOT_DIR,'verified.json'), JSON.stringify(proof,null,2));
    console.log('PASS: admin save, database, owner reload and public API agree');
    console.log('PASS: /goi-slink pricing & checkout E2E (Free, Pro 99k/990k, Business 179k/1.779k, Promo, VietQR, payOS, Desktop & Mobile)');
  } finally {
    await browser.close();
    await server.close();
    await runtime.pool.end().catch(() => {});
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
