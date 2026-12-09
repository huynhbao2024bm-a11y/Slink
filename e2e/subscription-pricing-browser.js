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

const SCREENSHOT_DIR = path.join(
  'C:', 'Users', 'Serea', '.gemini', 'antigravity', 'brain', 'b4d9c607-08c4-4434-b536-5ffd9b7cca14', 'ui_screenshots_billing'
);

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
  const env = {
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

  const server = await buildServer({ pool: runtime.pool, logger: false, env, subscriptionPayos });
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
    assert.match(await pubPage.locator('.sub-compare-table').textContent(), /Thông tư 152|Hóa đơn điện tử/);

    await assertNoHorizontalOverflow(pubPage, 'goi-slink-public-desktop');
    await pubPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'goi_slink_yearly_desktop.png'), fullPage: true });
    await pubPage.setViewportSize({ width: 390, height: 844 });
    await pubPage.waitForTimeout(150);
    await assertNoHorizontalOverflow(pubPage, 'goi-slink-public-mobile');
    await pubPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'goi_slink_yearly_mobile.png'), fullPage: true });
    await pubCtx.close();

    // 2. Logged-in owner visits /goi-slink WITHOUT ?store= (tests auto-detect store, promo apply, VietQR Business Yearly, payOS checkout/cancel)
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ownerCtx.newPage();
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

    // Trigger VietQR creation for Business Yearly + SLINK20
    await page.locator("#summary-cta-row button", { hasText: /VietQR/ }).click();
    await page.locator('#vietqr-content .vietqr-copy-row').first().waitFor({ state: 'visible' });
    assert.match(await page.locator('#vietqr-content').textContent() || '', /1\.423\.200/);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'goi_slink_owner_checkout_desktop.png'), fullPage: true });
    await assertNoHorizontalOverflow(page, 'goi-slink-owner-desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'goi-slink-owner-mobile');

    // Trigger payOS checkout & cancel
    await page.locator("#billing-plans [data-plan-code='pro_yearly'] button", { hasText: /payOS/ }).click();
    await page.locator('#billing-cancel').waitFor({ state: 'visible' });
    await page.locator('#billing-cancel').click();
    await page.locator('#billing-state').getByText(/Đã hủy yêu cầu/).waitFor({ state: 'visible' });
    await ownerCtx.close();

    assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join(' | ')}`);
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
