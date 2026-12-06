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

    // 2. Mandatory sequential onboarding must be visible; app-shell must be hidden
    const obRoot = page.locator('#onboarding-screen');
    await obRoot.waitFor({ state: 'visible' });
    assert.equal(await page.locator('.app-shell').isVisible(), false, 'app-shell must remain hidden during onboarding');
    assert.equal(await obRoot.locator('[data-action="ob-skip"]').count(), 0, 'onboarding must not have a skip button');
    await assertNoHorizontalOverflow(page, 'onboarding-step1-desktop');

    // Step 1: Select Hotel model
    await obRoot.locator('[data-action="ob-select-model"][data-model="hotel"]').click();
    await obRoot.locator('[data-action="ob-next"]').click();
    await obRoot.locator('#ob-step2-form').waitFor({ state: 'visible' });

    // Step 2: Validate required phone rejection, then valid input
    await obRoot.locator('#ob-phone').fill('1234');
    await obRoot.locator('#ob-address').fill('12 Trần Phú, Nha Trang');
    await obRoot.locator('[data-action="ob-next"]').click();
    await obRoot.locator('.onboarding-error').waitFor({ state: 'visible' });
    assert.match(await obRoot.locator('.onboarding-error').textContent() || '', /Số điện thoại/);

    await obRoot.locator('#ob-phone').fill('0912345678');
    await obRoot.locator('#ob-scale').selectOption('medium_6_20');
    await obRoot.locator('#ob-tax-code').fill('4201234567');
    await obRoot.locator('[data-action="ob-next"]').click();

    // Step 3: Ensure dining toggle is OFF so F&B/POS stays hidden
    await obRoot.locator('[data-onboarding-step="3"]').waitFor({ state: 'visible' });
    const diningToggle = obRoot.locator('input[data-action="ob-toggle-feature"][data-feature="dining"]');
    if (await diningToggle.isChecked()) await diningToggle.locator('xpath=ancestor::label[1]').click();
    await obRoot.locator('[data-action="ob-next"]').click();

    // Step 4: Verify lock warning + checkbox required -> complete
    await obRoot.locator('[data-onboarding-step="4"]').waitFor({ state: 'visible' });
    const submitBtn = obRoot.locator('[data-action="ob-submit"]');
    assert.equal(await submitBtn.isDisabled(), true, 'submit button must stay disabled until lock checkbox is checked');
    await obRoot.locator('input[data-action="ob-confirm-lock"]').check();
    assert.equal(await submitBtn.isDisabled(), false);

    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/onboarding/complete') && r.request().method() === 'POST'),
      submitBtn.click(),
    ]);

    // 3. App shell opens directly on Lodging with Hotel-only navigation
    await page.locator('.app-shell').waitFor({ state: 'visible' });
    assert.equal(await obRoot.isVisible(), false, 'onboarding screen must hide after completion');
    const stateCheck = await page.evaluate(() => ({
      page: window.Slink.state.page,
      wf: window.Slink.state.store.workspaceWorkflow,
    }));
    assert.equal(stateCheck.page, 'lodging', 'hotel model should land on lodging');
    assert.equal(stateCheck.wf.locked, true, 'workflow must be locked');
    assert.equal(stateCheck.wf.model, 'hotel');

    // Verify irrelevant routes are genuinely removed from sidebar
    assert.equal(await page.locator('.sidebar [data-route="lodging"]').count(), 1);
    assert.equal(await page.locator('.sidebar [data-route="wholesale"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="dining"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="promotions"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="channels"]').count(), 0);
    assert.equal(await page.locator('.sidebar [data-route="pos"]').count(), 0);

    // 4. Open Settings -> Verify 6 tabs, locked model badge, and API 409 lock enforcement
    const settingsNav = page.locator('.sidebar [data-route="settings"]').first();
    if (!await settingsNav.isVisible()) await settingsNav.locator('xpath=ancestor::details[1]/summary').click();
    await settingsNav.click();
    await page.waitForSelector('.settings-areas');
    assert.equal(await page.locator('[data-action="settings-area"]').count(), 6, 'Settings must expose 6 tabs');
    await page.locator('[data-workflow-locked="true"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('select[name="model"]').count(), 0, 'Locked model must not allow selecting a new model');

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

    // 5. Save hardware profile & period lock in reorganized Settings tabs, reload and verify persistence
    await page.locator('[data-action="settings-area"]', { hasText: 'Bán hàng & Thiết bị' }).click();
    const hwForm = page.locator('form[data-form="ops-hardware-profile"]');
    await hwForm.locator('[name="stationName"]').fill('Quầy Lễ Tân 1');
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/ops/hardware/profiles') && r.request().method() === 'POST'),
      hwForm.locator('button[type="submit"]').click(),
    ]);
    await page.getByText('Quầy Lễ Tân 1').waitFor();

    await page.locator('[data-action="settings-area"]', { hasText: 'Tài chính & Kế toán' }).click();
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
    await page.locator('[data-action="settings-area"]', { hasText: 'Bán hàng & Thiết bị' }).click();
    await page.getByText('Quầy Lễ Tân 1').waitFor();
    await page.locator('[data-action="settings-area"]', { hasText: 'Tài chính & Kế toán' }).click();
    await page.getByText('2026-11').waitFor();

    // 6. Check responsive mobile viewport 390x844 across Settings tabs
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    await assertNoHorizontalOverflow(page, 'settings-mobile-390');
    await page.locator('[data-action="settings-area"]', { hasText: 'Cửa hàng & Mô hình' }).click();
    await assertNoHorizontalOverflow(page, 'settings-store-mobile-390');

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
