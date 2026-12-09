'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const {
  bootTempApp,
  assertNoHorizontalOverflow,
  loadPlaywright,
  launchBrowser,
} = require('./commercial-responsive');

async function run() {
  const { chromium } = loadPlaywright();
  const app = await bootTempApp();
  const browser = await launchBrowser(chromium);
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => { if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });

    // 1. Register new owner via API cookie jar and visit app
    const reg = await page.request.post(app.origin + '/api/auth/register', {
      headers: { origin: app.origin },
      data: {
        email: `onboard-browser-${randomUUID()}@example.com`,
        password: 'Password12345!',
        displayName: 'Chủ Khách Sạn QA',
        storeName: 'Khách sạn Biển Xanh',
      },
    });
    assert.equal(reg.status(), 201, await reg.text());
    await page.goto(app.origin, { waitUntil: 'networkidle' });
    errors.length = 0;

    // 2. Mandatory sequential 3-step onboarding must be visible; app-shell must be hidden
    const obRoot = page.locator('#onboarding-screen');
    await obRoot.waitFor({ state: 'visible' });
    assert.equal(await page.locator('.app-shell').isVisible(), false, 'app-shell must remain hidden during onboarding');
    assert.equal(await obRoot.locator('[data-action="ob-skip"]').count(), 0, 'onboarding must not have a skip button');
    assert.equal(await obRoot.locator('.onb-model-card').count(), 5, 'Step 1 must expose 5 A1 models');
    await assertNoHorizontalOverflow(page, 'onboarding-step1-desktop');

    // Step 1: Select Hotel model
    await obRoot.locator('[data-action="wizard-select-model"][data-model="hotel"]').click();
    await obRoot.locator('[data-action="ob-next"]').click();
    await obRoot.locator('#ob-step2-form').waitFor({ state: 'visible' });

    // Step 2: Validate required phone rejection, then valid input
    await obRoot.locator('#ob-phone').fill('1234');
    await obRoot.locator('#ob-address').fill('12 Trần Phú, Nha Trang');
    await obRoot.locator('[data-action="ob-next"]').click();
    await obRoot.locator('.onboarding-error').waitFor({ state: 'visible' });
    assert.match(await obRoot.locator('.onboarding-error').textContent() || '', /Số điện thoại/);

    await obRoot.locator('#ob-phone').fill('0912345678');
    await obRoot.locator('[data-action="ob-next"]').click();

    // Step 3: Verify lock warning + checkbox required -> complete
    await obRoot.locator('[data-onboarding-step="3"]').waitFor({ state: 'visible' });
    const submitBtn = obRoot.locator('[data-action="ob-submit"]');
    assert.equal(await submitBtn.isDisabled(), true, 'submit button must stay disabled until lock checkbox is checked');
    await obRoot.locator('input[data-action="wizard-toggle-confirm"]').check();
    assert.equal(await submitBtn.isDisabled(), false);

    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/onboarding/complete') && r.request().method() === 'POST'),
      submitBtn.click(),
    ]);

    // 3. App shell opens directly on Lodging with Hotel-only navigation and NO mobile bottom bar on 1440x900
    await page.locator('.app-shell').waitFor({ state: 'visible' });
    assert.equal(await obRoot.isVisible(), false, 'onboarding screen must hide after completion');
    assert.equal(await page.locator('#mobile-nav').isVisible(), false, 'desktop 1440x900 must have NO visible mobile bottom nav');
    const tourSkip = page.locator('[data-action="guided-tour-skip"]:visible').first();
    if (await tourSkip.count()) await tourSkip.click();
    const stateCheck = await page.evaluate(() => ({
      page: window.Slink.state.page,
      wf: window.Slink.state.store.workspaceWorkflow,
    }));
    assert.equal(stateCheck.page, 'lodging', 'hotel model should land on lodging');
    assert.equal(stateCheck.wf.locked, true, 'workflow must be locked');
    assert.equal(stateCheck.wf.model, 'hotel');
    await page.locator('.slink-split').first().waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, 'hotel-lodging-1440');

    // Verify dedicated Hotel left-rail routes & irrelevant routes are genuinely removed
    assert.equal(await page.locator('.sidebar [data-route="lodging"]').count(), 4);
    assert.equal(await page.locator('.sidebar [data-route="wholesale"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="dining"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="promotions"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="channels"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="pos"]').count(), 0);

    // 4. Open Settings -> Verify 5 tabs, locked model badge, and API 409 lock enforcement
    const settingsNav = page.locator('.sidebar [data-route="settings"]').first();
    if (!await settingsNav.isVisible()) await settingsNav.locator('xpath=ancestor::details[1]/summary').click();
    await settingsNav.click();
    await page.waitForSelector('.settings-areas');
    assert.equal(await page.locator('[data-action="settings-area"]').count(), 5, 'Settings must expose 5 tabs');
    for (const tabName of ['Cửa hàng', 'Vận hành & In', 'Nhân sự', 'Thanh toán', 'Tài khoản']) {
      assert.equal(await page.locator('[data-action="settings-area"]', { hasText: tabName }).count(), 1, `Settings must expose tab ${tabName}`);
    }
    await page.locator('[data-workflow-locked="true"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('select[name="model"]').count(), 0, 'Locked model must not allow selecting a new model');

    assert.deepEqual(errors, [], `unexpected errors before lock probe: ${errors.join('; ')}`);
    const lockApiStatus = await page.evaluate(async () => {
      const me = await (await fetch('/api/auth/me')).json();
      const storeId = me.stores[0].id;
      const csrf = document.cookie.split('; ').find((c) => c.startsWith('slink_csrf='))?.split('=')[1] || '';
      const r = await fetch(`/api/stores/${storeId}/workflow-profile`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ model: 'cafe', dining: true, lodging: false, version: 2 }),
      });
      return r.status;
    });
    assert.equal(lockApiStatus, 409, 'Locked store must reject workflow-profile changes with 409');
    await page.waitForTimeout(50);
    errors.length = 0; // clear expected browser 409 console entry from intentional lock probe

    // 5. Save hardware profile & period lock in reorganized Settings tabs, reload and verify persistence
    await page.locator('[data-action="settings-area"]', { hasText: 'Vận hành & In' }).click();
    const hwForm = page.locator('form[data-form="ops-hardware-profile"]');
    await hwForm.locator('[name="stationName"]').fill('Quầy Lễ Tân 1');
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/ops/hardware/profiles') && r.request().method() === 'POST'),
      hwForm.locator('button[type="submit"]').click(),
    ]);
    await page.getByText('Quầy Lễ Tân 1').waitFor();

    await page.locator('[data-action="settings-area"]', { hasText: 'Thanh toán' }).click();
    const lockForm = page.locator('form[data-form="ops-period-lock"]');
    await lockForm.locator('[name="periodMonth"]').fill('2026-11');
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/ops/finance/periods/lock') && r.request().method() === 'POST'),
      lockForm.locator('button[type="submit"]').click(),
    ]);
    await page.getByText('2026-11').waitFor();

    // Reload and verify data persists + still locked
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.app-shell').waitFor({ state: 'visible' });
    const s2 = page.locator('.sidebar [data-route="settings"]').first();
    if (!await s2.isVisible()) await s2.locator('xpath=ancestor::details[1]/summary').click();
    await s2.click();
    await page.waitForSelector('.settings-areas');
    await page.locator('[data-action="settings-area"]', { hasText: 'Vận hành & In' }).click();
    await page.getByText('Quầy Lễ Tân 1').waitFor();
    await page.locator('[data-action="settings-area"]', { hasText: 'Thanh toán' }).click();
    await page.getByText('2026-11').waitFor();

    // 6. Check responsive mobile viewport 390x844 across Settings tabs and Hotel lodging workspace
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'settings-mobile-390');
    await page.locator('[data-action="settings-area"]', { hasText: 'Cửa hàng' }).click();
    await assertNoHorizontalOverflow(page, 'settings-store-mobile-390');
    await page.locator('#mobile-nav [data-route="lodging"]').first().click();
    await page.locator('.slink-split').first().waitFor({ state: 'visible' });
    await assertNoHorizontalOverflow(page, 'hotel-lodging-mobile-390');

    // 7. Verify remaining 4 A1 models (cafe, restaurant, fashion, wholesale) onboard via Step 1->2->3,
    // lock (data-workflow-locked="true"), render dedicated left-rail on 1440x900 (no mobile bottom bar),
    // render .slink-split 2-column operational workspace, and have zero horizontal overflow on 1440x900 & 390x844.
    const modelMatrix = [
      { model: 'cafe', storeName: 'Cà Phê QA', expectedRoute: 'dining', expectedPrimaryCount: 6, seedProduct: false },
      { model: 'restaurant', storeName: 'Nhà Hàng QA', expectedRoute: 'dining', expectedPrimaryCount: 7, seedProduct: false },
      { model: 'fashion', storeName: 'Thời Trang QA', expectedRoute: 'pos', expectedPrimaryCount: 7, seedProduct: true },
      { model: 'wholesale', storeName: 'Bán Sỉ QA', expectedRoute: 'wholesale', expectedPrimaryCount: 7, seedProduct: false },
    ];
    for (const spec of modelMatrix) {
      const mCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const mPage = await mCtx.newPage();
      mPage.setDefaultTimeout(10000);
      const mErrors = [];
      const mHttp4xx = [];
      mPage.on('console', (msg) => { if (msg.type() === 'error') mErrors.push(msg.text()); });
      mPage.on('pageerror', (e) => mErrors.push(e.message));
      mPage.on('response', (r) => {
        if (r.status() >= 500) mErrors.push(`${r.status()} ${r.url()}`);
        else if (r.status() >= 400) mHttp4xx.push(`${r.status()} ${r.request().method()} ${r.url()}`);
      });
      try {
        const mReg = await mPage.request.post(app.origin + '/api/auth/register', {
          headers: { origin: app.origin },
          data: {
            email: `onboard-${spec.model}-${randomUUID()}@example.com`,
            password: 'Password12345!',
            displayName: `Chủ ${spec.model}`,
            storeName: spec.storeName,
          },
        });
        assert.equal(mReg.status(), 201, await mReg.text());
        await mPage.goto(app.origin, { waitUntil: 'networkidle' });
        mErrors.length = 0;

        const mOb = mPage.locator('#onboarding-screen');
        await mOb.waitFor({ state: 'visible' });
        await mOb.locator(`[data-action="wizard-select-model"][data-model="${spec.model}"]`).click();
        await mOb.locator('[data-action="ob-next"]').click();
        await mOb.locator('#ob-step2-form').waitFor({ state: 'visible' });
        await mOb.locator('#ob-phone').fill('0912345678');
        await mOb.locator('#ob-address').fill('45 Lê Lợi, Q.1, TP.HCM');
        await mOb.locator('[data-action="ob-next"]').click();
        await mOb.locator('[data-onboarding-step="3"]').waitFor({ state: 'visible' });
        await mOb.locator('input[data-action="wizard-toggle-confirm"]').check();
        await Promise.all([
          mPage.waitForResponse((r) => r.url().endsWith('/onboarding/complete') && r.request().method() === 'POST'),
          mOb.locator('[data-action="ob-submit"]').click(),
        ]);

        await mPage.locator('.app-shell').waitFor({ state: 'visible' });
        const mTour = mPage.locator('[data-action="guided-tour-skip"]:visible').first();
        if (await mTour.count()) await mTour.click();
        if (spec.seedProduct) {
          await mPage.evaluate(async () => {
            const csrf = document.cookie.split('; ').find((c) => c.startsWith('slink_csrf='))?.split('=')[1] || '';
            const me = await (await fetch('/api/auth/me', { credentials: 'same-origin' })).json();
            const storeId = me.stores[0].id;
            const r = await fetch(`/api/stores/${storeId}/products`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
              body: JSON.stringify({ sku: 'FS-01', name: 'Áo thun basic', category: 'Áo', unit: 'cái', salePriceVnd: 199000, costVnd: 90000, inventoryTracked: false }),
            });
            if (!r.ok) throw new Error(`Seed fashion product failed: ${r.status}`);
          });
          await mPage.reload({ waitUntil: 'networkidle' });
          const mTour2 = mPage.locator('[data-action="guided-tour-skip"]:visible').first();
          if (await mTour2.count()) await mTour2.click();
        }

        const wfState = await mPage.evaluate(() => ({
          page: window.Slink.state.page,
          wf: window.Slink.state.store.workspaceWorkflow,
        }));
        assert.equal(wfState.page, spec.expectedRoute, `${spec.model}: must land on ${spec.expectedRoute}`);
        assert.equal(wfState.wf.model, spec.model, `${spec.model}: workflow model mismatch`);
        assert.equal(wfState.wf.locked, true, `${spec.model}: workflow must be locked`);
        assert.equal(await mPage.locator('#mobile-nav').isVisible(), false, `${spec.model}: desktop 1440x900 must have NO visible mobile bottom bar`);
        if (spec.expectedRoute !== 'pos') {
          assert.equal(await mPage.locator('#primary-nav > div.nav-group > .nav-link').count(), spec.expectedPrimaryCount, `${spec.model}: primary left-rail nav count`);
        }
        await mPage.locator('.slink-split').first().waitFor({ state: 'visible' });
        const splitCols = await mPage.locator('.slink-split').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
        assert.equal(splitCols, 2, `${spec.model}: .slink-split must render 2 columns on 1440x900`);
        await assertNoHorizontalOverflow(mPage, `${spec.model}-desktop-1440`);

        // Verify locked card in Settings -> Cửa hàng
        await mPage.evaluate(() => window.Slink.fn.routeTo('settings'));
        await mPage.locator('[data-workflow-locked="true"]').waitFor({ state: 'visible' });
        assert.equal(await mPage.locator('[data-action="settings-area"]').count(), 5, `${spec.model}: Settings must expose 5 tabs`);

        // Verify 390x844 mobile viewport has zero overflow on the operational workspace
        await mPage.evaluate((r) => window.Slink.fn.routeTo(r), spec.expectedRoute);
        await mPage.locator('.slink-split').first().waitFor({ state: 'visible' });
        await mPage.setViewportSize({ width: 390, height: 844 });
        await mPage.waitForTimeout(150);
        await assertNoHorizontalOverflow(mPage, `${spec.model}-mobile-390`);
        assert.deepEqual(mErrors, [], `${spec.model} errors: ${mErrors.join('; ')} | 4xx: ${mHttp4xx.join('; ')}`);
      } finally {
        await mCtx.close();
      }
    }

    assert.deepEqual(errors, [], errors.join('; '));
    console.log('PASS: onboarding-and-settings-browser');
  } finally {
    await browser.close();
    await app.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
