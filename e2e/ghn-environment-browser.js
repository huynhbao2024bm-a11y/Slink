'use strict';

// Disposable local stores only. Never create a shipment or contact a carrier.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { bootTempApp, registerOwnerInBrowser, loadPlaywright, launchBrowser } = require('./commercial-responsive');

async function openPaymentSettings(page) {
  const clickIfVisible = async (selector) => {
    const item = page.locator(selector + ':visible').first();
    if (await item.isVisible()) await item.click();
  };
  await clickIfVisible('[data-action=guided-tour-skip]');
  await clickIfVisible('[data-action=exit-pos]');
  if (!(await page.locator('.settings-areas').isVisible())) {
    const settings = page.locator('[data-route=settings]:visible').first();
    if (!(await settings.isVisible())) await clickIfVisible('[data-action=more-menu]');
    await settings.click();
  }
  await page.locator('[data-action=settings-area]', { hasText: 'Thanh toán' }).first().click();
  await page.locator('#int-ghn-environment:enabled').waitFor();
}

async function save(page) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/integrations/settings') && r.request().method() === 'PUT'),
    page.locator('#integration-settings-form button[type=submit]').click(),
  ]);
  assert.equal(response.status(), 200);
  await page.waitForLoadState('networkidle');
  return response.request().postDataJSON().credentials?.GHN_SANDBOX;
}

async function run() {
  const app = await bootTempApp();
  let browser;
  const failures = [];
  try {
    browser = await launchBrowser(loadPlaywright().chromium);
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(10000);
      try {
        await registerOwnerInBrowser(page, app.origin);
        await openPaymentSettings(page);
        const environment = page.locator('#int-ghn-environment');
        await environment.selectOption('true');
        await page.locator('#int-ghn-shop-id').fill('1111111');
        await page.locator('#int-ghn-token').fill(randomUUID());
        assert.equal(String(await save(page)), 'true');
        await page.reload({ waitUntil: 'networkidle' });
        await openPaymentSettings(page);
        const reloaded = await environment.inputValue();
        const resent = await save(page);
        console.log({ width, reloaded, resent });
        // Omitting an unchanged setting is also valid.
        if (reloaded !== 'true' || (resent !== undefined && String(resent) !== 'true')) failures.push(width);
        await environment.selectOption('false');
        const dismissed = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
        await Promise.all([dismissed, page.locator('#integration-settings-form button[type=submit]').click()]);
        await page.reload({ waitUntil: 'networkidle' });
        await openPaymentSettings(page);
        assert.equal(await environment.inputValue(), 'true');
        await environment.selectOption('false');
        page.once('dialog', dialog => dialog.accept());
        assert.equal(await save(page), 'false');
        await page.reload({ waitUntil: 'networkidle' });
        await openPaymentSettings(page);
        assert.equal(await environment.inputValue(), 'false');
        assert.equal(await save(page), undefined);
      } finally {
        await page.close();
      }
    }
    assert.deepEqual(failures, [], 'Saving settings again must preserve the GHN test environment');
  } finally {
    await browser?.close();
    await app.close();
  }
}

run().catch(err => { console.error(err.message.slice(0, 300)); process.exitCode = 1; });
