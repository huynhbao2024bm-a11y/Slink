'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { bootWorkflowApp } = require('../../e2e/workflow-test-runtime');

async function registerOwner(origin, storeName) {
  const r = await fetch(origin + '/api/auth/register', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: `onboard-${randomUUID()}@example.com`,
      password: 'Password12345!',
      displayName: 'Chủ Cửa Hàng Test',
      storeName,
    }),
  });
  assert.equal(r.status, 201, await r.clone().text());
  const jar = Object.fromEntries(r.headers.getSetCookie().map(x => x.split(';')[0].split(/=(.*)/s).slice(0, 2)));
  const headers = {
    origin,
    cookie: Object.entries(jar).map(x => x.join('=')).join('; '),
    'x-csrf-token': jar.slink_csrf,
    'content-type': 'application/json',
  };
  const me = await (await fetch(origin + '/api/auth/me', { headers })).json();
  return { headers, storeId: me.stores[0].id };
}

test('mandatory sequential onboarding validates phone/address, locks business model permanently, and updates settings', async (t) => {
  const app = await bootWorkflowApp();
  t.after(() => app.close());

  const { headers, storeId } = await registerOwner(app.origin, 'Khách sạn Biển Xanh');
  const onboardingUrl = `${app.origin}/api/stores/${storeId}/onboarding/complete`;

  // 1. Rejects missing or invalid Vietnamese phone
  const badPhone = await fetch(onboardingUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'hotel',
      storeName: 'Khách sạn Biển Xanh',
      phone: '123',
      address: '12 Trần Phú, Nha Trang',
    }),
  });
  assert.equal(badPhone.status, 400);

  // 2. Rejects missing address
  const badAddr = await fetch(onboardingUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'hotel',
      storeName: 'Khách sạn Biển Xanh',
      phone: '0912345678',
      address: '',
    }),
  });
  assert.equal(badAddr.status, 400);

  // 3. Rejects invalid business model
  const badModel = await fetch(onboardingUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'spaceship',
      storeName: 'Khách sạn Biển Xanh',
      phone: '0912345678',
      address: '12 Trần Phú, Nha Trang',
    }),
  });
  assert.equal(badModel.status, 400);

  // 4. Valid completion locks model and saves store metadata
  const ok = await fetch(onboardingUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'hotel',
      storeName: 'Khách sạn Biển Xanh Luxury',
      phone: '0912345678',
      address: '12 Trần Phú, Nha Trang',
      businessScale: 'medium_6_20',
      taxCode: '4201234567',
      receiptFooter: 'Hẹn gặp lại quý khách!',
      features: { hourlyRates: true, housekeeping: true, dining: false },
    }),
  });
  assert.equal(ok.status, 200, await ok.clone().text());
  const okJson = await ok.json();
  assert.equal(okJson.store.workflow_model, 'hotel');
  assert.equal(okJson.store.workflow_lodging, true);
  assert.equal(okJson.store.workflow_dining, false);
  assert.equal(okJson.store.workflow_locked, true);
  assert.ok(okJson.store.workflow_locked_at);
  assert.ok(okJson.store.onboarding_completed_at);
  assert.equal(okJson.store.phone, '0912345678');
  assert.equal(okJson.store.business_scale, 'medium_6_20');
  assert.equal(okJson.store.tax_code, '4201234567');

  // 5. Re-running onboarding/complete returns 409 workflow_profile_locked
  const secondOnboard = await fetch(onboardingUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'cafe',
      storeName: 'Đổi ngành sang Cafe',
      phone: '0912345678',
      address: '12 Trần Phú',
    }),
  });
  assert.equal(secondOnboard.status, 409);
  assert.equal((await secondOnboard.json()).error?.code, 'workflow_profile_locked');

  // 6. Attempting PUT /workflow-profile after lock returns 409 workflow_profile_locked
  const mutateWorkflow = await fetch(`${app.origin}/api/stores/${storeId}/workflow-profile`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ model: 'wholesale', lodging: false, dining: false, version: okJson.store.workflow_version }),
  });
  assert.equal(mutateWorkflow.status, 409);
  assert.equal((await mutateWorkflow.json()).error?.code, 'workflow_profile_locked');

  // 7. Attempting PUT /business-profile after lock returns 409 workflow_profile_locked
  const mutateBusiness = await fetch(`${app.origin}/api/stores/${storeId}/business-profile`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ businessProfile: 'warehouse' }),
  });
  assert.equal(mutateBusiness.status, 409);
  assert.equal((await mutateBusiness.json()).error?.code, 'workflow_profile_locked');

  // 8. Owner can still update normal store settings (name/phone/address/scale/taxCode) without unlocking model
  const getSettings = await fetch(`${app.origin}/api/stores/${storeId}/settings`, { headers });
  assert.equal(getSettings.status, 200);
  const sData = (await getSettings.json()).settings;
  assert.equal(sData.workflow_locked, true);
  assert.equal(sData.workflow_model, 'hotel');

  const putSettings = await fetch(`${app.origin}/api/stores/${storeId}/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      name: 'Khách sạn Biển Xanh Mới',
      phone: '0988777666',
      address: '18 Trần Phú, Nha Trang',
      receiptFooter: 'Cảm ơn quý khách!',
      businessScale: 'chain_20_plus',
      taxCode: '4209998887',
      version: sData.version,
    }),
  });
  assert.equal(putSettings.status, 200, await putSettings.clone().text());
  const updatedSettings = (await putSettings.json()).settings;
  assert.equal(updatedSettings.name, 'Khách sạn Biển Xanh Mới');
  assert.equal(updatedSettings.phone, '0988777666');
  assert.equal(updatedSettings.business_scale, 'chain_20_plus');
  assert.equal(updatedSettings.workflow_locked, true);
  assert.equal(updatedSettings.workflow_model, 'hotel');
});
