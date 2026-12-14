'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  bootTempApp,
  completeSequentialOnboarding,
  assertNoHorizontalOverflow,
  loadPlaywright,
  launchBrowser,
} = require('./commercial-responsive');

async function attachErrorCollectors(page, label, bucket) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') bucket.push(`${label} console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => bucket.push(`${label} pageerror: ${err.message}`));
  page.on('response', (res) => {
    if (res.status() >= 500) bucket.push(`${label} HTTP ${res.status()} ${res.url()}`);
  });
}

async function dismissTourIfPresent(page) {
  const tour = page.locator("[data-action='guided-tour-skip']:visible").first();
  if (await tour.waitFor({ state: 'visible', timeout: 1500 }).then(() => true).catch(() => false)) {
    await tour.click();
  }
}

async function registerApi(origin, email, displayName, storeName, model = null) {
  const ctxRes = await fetch(origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email,
      password: 'Browser-E2E-Password-123!',
      displayName,
      storeName,
    }),
  });
  const rawText = await ctxRes.text();
  assert.equal(ctxRes.status, 201, rawText);
  const setCookies = typeof ctxRes.headers.getSetCookie === 'function' ? ctxRes.headers.getSetCookie() : [];
  const jar = Object.fromEntries(setCookies.map((c) => c.split(';')[0].split(/=(.*)/s).slice(0, 2)));
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const csrf = jar.slink_csrf || '';
  const data = JSON.parse(rawText);
  const storeId = data.stores[0].id;

  if (model) {
    const ob = await fetch(`${origin}/api/stores/${storeId}/onboarding/complete`, {
      method: 'POST',
      headers: { origin, cookie, 'x-csrf-token': csrf, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({
        model, storeName, phone: '0912345678', address: '88 Hai Bà Trưng, Q.1', businessScale: 'small_2_5',
      }),
    });
    if (ob.status !== 200) assert.equal(ob.status, 200, await ob.text());
  }
  return { cookie, csrf, storeId, email };
}

async function loginViaUi(page, origin, email, password) {
  await page.goto(origin, { waitUntil: 'networkidle' });
  const form = page.locator("form[data-auth-form='login']");
  if (!(await form.isVisible().catch(() => false))) {
    const loginToggle = page.locator("[data-action='auth-mode'][data-mode='login']:visible").first();
    await loginToggle.waitFor({ state: 'visible', timeout: 8000 });
    await loginToggle.click();
  }
  await form.waitFor({ state: 'visible', timeout: 8000 });
  await form.locator("input[name='email']").fill(email);
  await form.locator("input[name='password']").fill(password);
  await form.locator("button[type='submit']").click();
  await page.locator('.app-shell').waitFor({ state: 'visible', timeout: 10000 });
  await dismissTourIfPresent(page);
}

async function ensureSidebarVisible(page, label) {
  const isPosFullscreen = await page.evaluate(() => document.body.classList.contains('pos-fullscreen'));
  if (!isPosFullscreen) return false;
  await page.locator('.pos-shell').waitFor({ state: 'visible', timeout: 8000 });
  await assertNoHorizontalOverflow(page, `${label}:desktop:pos-fullscreen`);
  const exitBtn = page.locator("[data-action='exit-pos']").first();
  await exitBtn.waitFor({ state: 'visible', timeout: 5000 });
  await exitBtn.click();
  await page.waitForFunction(() => !document.body.classList.contains('pos-fullscreen'), null, { timeout: 8000 });
  await page.locator('.sidebar').waitFor({ state: 'visible', timeout: 8000 });
  return true;
}

async function auditSidebarNavigation(page, label, errors, expectedRoutes = []) {
  const routesSeen = [];
  const exitedInitialPos = await ensureSidebarVisible(page, label);
  if (exitedInitialPos) routesSeen.push('pos');

  const navButtons = page.locator('.sidebar .nav-link[data-route]:visible');
  const count = await navButtons.count();
  assert.ok(count >= 2, `${label}: expected >=2 visible sidebar nav items, got ${count}`);
  const topbarPosVisible = await page.locator('#topbar-pos-cta:visible').count();
  if (topbarPosVisible > 0 && !routesSeen.includes('pos')) routesSeen.push('pos');

  for (let i = 0; i < count; i++) {
    const btn = navButtons.nth(i);
    const route = await btn.getAttribute('data-route');
    if (route && !routesSeen.includes(route)) routesSeen.push(route);
    await btn.click();
    await page.waitForTimeout(180);
    if (await page.evaluate(() => document.body.classList.contains('pos-fullscreen'))) {
      await ensureSidebarVisible(page, `${label}:click-${route || 'pos'}`);
    } else {
      await assertNoHorizontalOverflow(page, `${label}:desktop:${route}`);
    }
  }
  for (const r of expectedRoutes) {
    assert.ok(routesSeen.includes(r), `${label}: missing route ${r} in sidebar [${routesSeen.join(',')}]`);
  }

  // Mobile viewport audit on first & active view
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#mobile-nav').isVisible(), true, `${label}: mobile nav must appear on 390x844`);
  await assertNoHorizontalOverflow(page, `${label}:mobile-390`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(150);
  assert.deepEqual(errors, [], `${label} unexpected browser errors: ${errors.join(' | ')}`);
}

async function run() {
  const { chromium } = loadPlaywright();
  // Split registrations across 2 temp servers (<=4 /api/auth/register per server, limit is 5/hour/IP)
  const appA = await bootTempApp();
  const appB = await bootTempApp();
  const browser = await launchBrowser(chromium);

  try {
    // =========================================================================
    // PART A: ALL 7 BUSINESS MODELS IN CHROMIUM (DESKTOP 1440x900 + MOBILE 390x844)
    // =========================================================================
    const modelExpectations = [
      { targetApp: appA, model: 'cafe', storeName: 'Quán Cà Phê Browser QA', viaWizard: true, expectRoutes: ['dining', 'finance', 'settings'], forbidRoutes: ['lodging', 'wholesale', 'channels'] },
      { targetApp: appA, model: 'restaurant', storeName: 'Nhà Hàng Browser QA', viaWizard: true, expectRoutes: ['dining', 'finance', 'settings'], forbidRoutes: ['lodging', 'wholesale', 'channels'] },
      { targetApp: appA, model: 'hotel', storeName: 'Khách Sạn Browser QA', viaWizard: true, expectRoutes: ['lodging', 'finance', 'settings'], forbidRoutes: ['dining', 'wholesale', 'pos'] },
      { targetApp: appA, model: 'fashion', storeName: 'Shop Thời Trang Browser QA', viaWizard: true, expectRoutes: ['pos', 'orders', 'products', 'settings'], forbidRoutes: ['dining', 'lodging', 'wholesale'] },
      { targetApp: appB, model: 'wholesale', storeName: 'Đại Lý Bán Sỉ Browser QA', viaWizard: true, expectRoutes: ['wholesale', 'inventory', 'settings'], forbidRoutes: ['dining', 'lodging', 'channels'] },
      { targetApp: appB, model: 'warehouse', storeName: 'Tổng Kho Browser QA', viaWizard: false, expectRoutes: ['inventory', 'products', 'settings'], forbidRoutes: ['dining', 'lodging', 'wholesale'] },
      { targetApp: appB, model: 'general', storeName: 'Tạp Hóa Tổng Hợp Browser QA', viaWizard: false, expectRoutes: ['pos', 'products', 'finance', 'settings'], forbidRoutes: ['dining', 'lodging', 'wholesale'] },
    ];

    for (const cfg of modelExpectations) {
      const origin = cfg.targetApp.origin;
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      await attachErrorCollectors(page, cfg.model, errors);
      try {
        const email = `model-${cfg.model}-${randomUUID().slice(0, 6)}@example.com`;
        if (cfg.viaWizard) {
          const reg = await page.request.post(origin + '/api/auth/register', {
            headers: { origin },
            data: { email, password: 'Browser-E2E-Password-123!', displayName: `Chủ ${cfg.model}`, storeName: cfg.storeName },
          });
          assert.equal(reg.status(), 201);
          await page.goto(origin, { waitUntil: 'networkidle' });
          await completeSequentialOnboarding(page, { model: cfg.model });
        } else {
          await registerApi(origin, email, `Chủ ${cfg.model}`, cfg.storeName, cfg.model);
          await loginViaUi(page, origin, email, 'Browser-E2E-Password-123!');
        }
        await page.locator('.app-shell').waitFor({ state: 'visible' });
        await dismissTourIfPresent(page);

        const actualModel = await page.evaluate(() => window.Slink.state.store.workspaceWorkflow?.model);
        assert.equal(actualModel, cfg.model, `${cfg.model}: workspaceWorkflow.model mismatch`);

        await auditSidebarNavigation(page, `model:${cfg.model}`, errors, cfg.expectRoutes);
        for (const forbidden of cfg.forbidRoutes) {
          assert.equal(
            await page.locator(`.sidebar [data-route="${forbidden}"]`).count(),
            0,
            `${cfg.model}: forbidden route "${forbidden}" must not appear in sidebar`
          );
        }
        console.log(`PASS Browser Model [${cfg.model}] (Desktop 1440x900 & Mobile 390x844, 0 errors, 0 overflow)`);
      } finally {
        await ctx.close();
      }
    }

    // =========================================================================
    // PART B: ALL 5 STAFF ROLES IN ONE STORE (WITH /invite LINK & LIVE UI ACTIONS)
    // =========================================================================
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ownerPage = await ownerCtx.newPage();
    ownerPage.setDefaultTimeout(10000);
    const ownerErrors = [];
    await attachErrorCollectors(ownerPage, 'role:owner', ownerErrors);

    const ownerEmail = `owner-roles-${randomUUID().slice(0, 6)}@example.com`;
    const pass = 'Browser-Staff-Password-123!';
    const regOwner = await ownerPage.request.post(appB.origin + '/api/auth/register', {
      headers: { origin: appB.origin },
      data: { email: ownerEmail, password: pass, displayName: 'Chủ Cửa Hàng QA', storeName: 'Siêu thị Đa Vai Trò QA' },
    });
    assert.equal(regOwner.status(), 201);
    await ownerPage.goto(appB.origin, { waitUntil: 'networkidle' });
    await completeSequentialOnboarding(ownerPage, { model: 'fashion' });
    await ownerPage.locator('.app-shell').waitFor({ state: 'visible' });
    await dismissTourIfPresent(ownerPage);
    await ensureSidebarVisible(ownerPage, 'role:owner');

    // Seed product + stock + open cash register + staff accounts (1 via /invite link, 3 via direct-create)
    const team = await ownerPage.evaluate(async ({ staffPass }) => {
      const me = await (await fetch('/api/auth/me')).json();
      const sId = me.stores[0].id;
      const base = '/api/stores/' + sId;
      const csrf = document.cookie.split('; ').find((c) => c.startsWith('slink_csrf='))?.split('=')[1] || '';
      const api = async (suffix, method = 'GET', body = null) => {
        const res = await fetch(base + suffix, {
          method,
          headers: {
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...(method !== 'GET' ? { 'x-csrf-token': csrf, 'idempotency-key': crypto.randomUUID() } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(`${suffix} ${res.status}: ${JSON.stringify(j)}`);
        return j;
      };
      const whId = (await api('/warehouses')).warehouses[0].id;
      const prod = (await api('/products', 'POST', {
        sku: 'ROLE-TEE-01', name: 'Áo Thun Đồng Phục QA', category: 'Áo', unit: 'cái',
        salePriceVnd: 120000, costVnd: 50000, inventoryTracked: true,
      })).product;
      await api('/purchases', 'POST', {
        warehouseId: whId, supplierName: 'Xưởng May QA',
        items: [{ productId: prod.id, quantity: 30, unitCostVnd: 50000 }], amountPaidVnd: 0, method: 'bank_transfer',
      });
      await api('/cash-register/open', 'POST', { openingFloatVnd: 500000 });

      const suffix = crypto.randomUUID().slice(0, 6);
      const cashierInvite = await api('/staff/invitations', 'POST', {
        email: `cashier-ui-${suffix}@example.com`, role: 'cashier',
      });
      const mkDirect = async (role, name) => {
        const em = `${role}-ui-${suffix}@example.com`;
        await api('/staff/direct-create', 'POST', {
          email: em, role, displayName: name, password: staffPass,
          ...(role === 'stockkeeper' ? { warehouseScopeMode: 'selected', warehouseIds: [whId] } : {}),
        });
        return em;
      };
      return {
        storeId: sId,
        inviteUrl: cashierInvite.developmentInviteUrl,
        cashierEmail: `cashier-ui-${suffix}@example.com`,
        managerEmail: await mkDirect('manager', 'Quản lý UI'),
        stockkeeperEmail: await mkDirect('stockkeeper', 'Thủ kho UI'),
        accountantEmail: await mkDirect('accountant', 'Kế toán UI'),
      };
    }, { staffPass: pass });

    // Owner UI verification: open Settings -> Nhân sự tab
    assert.match(await ownerPage.locator('.profile-button small').textContent() || '', /Chủ cửa hàng/);
    await ownerPage.locator('.topbar-avatar:visible').click();
    await ownerPage.waitForSelector('[data-account-role]', { timeout: 5000 });
    assert.match(await ownerPage.locator('[data-account-role]').textContent() || '', /Chủ cửa hàng/);
    await ownerPage.locator(".modal [data-action='close-modal']").first().click();
    await ownerPage.locator('#modal').waitFor({ state: 'hidden' });
    await ownerPage.locator(".sidebar .nav-link[data-route='settings']").first().click();
    await ownerPage.locator("[data-action='settings-area']", { hasText: 'Nhân sự' }).click();
    await ownerPage.getByText('Quản lý UI').waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(ownerPage, 'owner:settings-staff');
    assert.deepEqual(ownerErrors, []);
    await ownerCtx.close();

    // Role 2: Cashier accepts REAL /invite#invite=... link in fresh browser context + checks POS sale on UI
    const cashierCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const cashierPage = await cashierCtx.newPage();
    cashierPage.setDefaultTimeout(10000);
    const cashierErrors = [];
    await attachErrorCollectors(cashierPage, 'role:cashier', cashierErrors);
    const parsedInvite = new URL(team.inviteUrl);
    const parsedOrigin = new URL(appB.origin);
    parsedInvite.protocol = parsedOrigin.protocol;
    parsedInvite.host = parsedOrigin.host;
    await cashierPage.goto(parsedInvite.toString(), { waitUntil: 'networkidle' });
    const switchInviteReg = cashierPage.locator("[data-action='auth-mode'][data-mode='invite-register']").first();
    await switchInviteReg.waitFor({ state: 'visible', timeout: 8000 });
    await switchInviteReg.click();
    const invForm = cashierPage.locator("form[data-auth-form='invite-register']");
    await invForm.waitFor({ state: 'visible' });
    await invForm.locator("input[name='displayName']").fill('Thu ngân Invite UI');
    await invForm.locator("input[name='password']").fill(pass);
    await invForm.locator("input[name='passwordConfirm']").fill(pass);
    await invForm.locator("input[name='acceptTerms']").check();
    await invForm.locator("button[type='submit']").click();
    await cashierPage.locator('.app-shell').waitFor({ state: 'visible' });
    await dismissTourIfPresent(cashierPage);

    await cashierPage.locator('.pos-shell').waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await cashierPage.evaluate(() => window.Slink.state.store.role), 'cashier');
    assert.match(await cashierPage.locator('.profile-button small').textContent() || '', /Thu ngân/);
    assert.equal(await cashierPage.locator("[data-action='exit-pos']").count(), 0, 'cashier must stay locked to POS view');
    await cashierPage.locator("[data-action='add-cart']").first().click();
    const [posSale] = await Promise.all([
      cashierPage.waitForResponse((r) => r.url().endsWith('/sales') && r.request().method() === 'POST'),
      cashierPage.locator('[data-pos-primary-pay]:not([disabled])').first().click(),
    ]);
    assert.equal(posSale.status(), 201, await posSale.text());
    await cashierPage.setViewportSize({ width: 390, height: 844 });
    await cashierPage.waitForTimeout(150);
    await assertNoHorizontalOverflow(cashierPage, 'cashier:mobile-pos');
    assert.deepEqual(cashierErrors, []);
    await cashierCtx.close();
    console.log('PASS Browser Role [cashier] via /invite UI + live POS checkout');

    // Role 3, 4, 5: Manager, Stockkeeper, Accountant login via UI & perform real UI navigation
    const staffConfigs = [
      { role: 'manager', labelRegex: /Quản lý/, email: team.managerEmail, route: 'orders', expectVisible: /Áo Thun Đồng Phục QA|Đơn hàng/ },
      { role: 'stockkeeper', labelRegex: /Thủ kho|Nhân viên kho/, email: team.stockkeeperEmail, route: 'inventory', expectVisible: /Áo Thun Đồng Phục QA|Tồn kho/ },
      { role: 'accountant', labelRegex: /Kế toán/, email: team.accountantEmail, route: 'finance', expectVisible: /Sổ quỹ|Thu chi/ },
    ];
    for (const sc of staffConfigs) {
      const sCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const sPage = await sCtx.newPage();
      sPage.setDefaultTimeout(10000);
      const sErr = [];
      await attachErrorCollectors(sPage, `role:${sc.role}`, sErr);
      try {
        await loginViaUi(sPage, appB.origin, sc.email, pass);
        await ensureSidebarVisible(sPage, `role:${sc.role}`);
        assert.match(await sPage.locator('.profile-button small').textContent() || '', sc.labelRegex);
        const navLink = sPage.locator(`.sidebar .nav-link[data-route='${sc.route}']`).first();
        if (!(await navLink.isVisible().catch(() => false))) {
          const foldSummary = sPage.locator('.sidebar summary.nav-group-summary').first();
          if (await foldSummary.isVisible().catch(() => false)) await foldSummary.click();
        }
        await navLink.click();
        await sPage.waitForTimeout(300);
        assert.match(await sPage.locator('#view').textContent() || '', sc.expectVisible);
        await assertNoHorizontalOverflow(sPage, `${sc.role}:desktop:${sc.route}`);
        await sPage.setViewportSize({ width: 390, height: 844 });
        await sPage.waitForTimeout(150);
        await assertNoHorizontalOverflow(sPage, `${sc.role}:mobile-390`);
        assert.deepEqual(sErr, [], `${sc.role} unexpected errors: ${sErr.join(' | ')}`);
        console.log(`PASS Browser Role [${sc.role}] (Desktop 1440x900 & Mobile 390x844, 0 errors, 0 overflow)`);
      } finally {
        await sCtx.close();
      }
    }

    console.log('PASS: All 7 Business Models & All 5 Staff Roles verified end-to-end in real Chromium!');
  } finally {
    await browser.close();
    await appA.close();
    await appB.close();
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
