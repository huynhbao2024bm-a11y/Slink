'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildServer } = require('../index');
const { openPGliteRuntime } = require('../pglite-runtime');

test('production hardening: VietQR CSP, subscription-status PGlite RPC, public SEO JSON-LD & privacy portal headers', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-prod-hardening-'));
  const db = await openPGliteRuntime({
    dataDirectory: dir,
    migrationsDirectory: path.join(__dirname, '..', 'migrations'),
  });
  const app = await buildServer({
    pool: db.pool,
    logger: false,
    env: {
      NODE_ENV: 'test',
      PUBLIC_ORIGIN: 'https://slink.com.vn',
      DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
      SLINK_ADMIN_OTP_SECRET: 'hardening-otp-secret-32-chars-minimum!!',
    },
  });
  t.after(async () => {
    await app.close();
    await db.pool.end();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const home = await app.inject({ method: 'GET', url: '/' });
  assert.equal(home.statusCode, 200);
  const csp = String(home.headers['content-security-policy'] || '');
  assert.ok(csp.includes('https://img.vietqr.io'), 'CSP img-src must permit img.vietqr.io');

  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { origin: 'https://slink.com.vn' },
    payload: {
      email: `owner-${randomUUID().slice(0, 8)}@example.com`,
      password: 'Hardening-Password-123!',
      displayName: 'Owner Test',
      storeName: 'Store Hardening',
    },
  });
  assert.equal(reg.statusCode, 201, reg.body);
  const cookie = reg.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
  const storeId = reg.json().stores[0].id;

  const subRes = await app.inject({
    method: 'GET',
    url: `/api/stores/${encodeURIComponent(storeId)}/subscription-status`,
    headers: { cookie },
  });
  assert.equal(subRes.statusCode, 200, subRes.body);
  const sub = subRes.json();
  assert.ok(typeof sub.plan === 'string' && Number.isInteger(sub.daysLeft) && Array.isArray(sub.transactions));

  for (const slug of ['/', '/huong-dan', '/lien-he', '/legal/terms', '/legal/privacy', '/legal/payment-policy', '/legal/service-policy', '/legal/dpa']) {
    const res = await app.inject({ method: 'GET', url: slug });
    assert.equal(res.statusCode, 200, `${slug} should return 200`);
    const ld = Array.from(res.body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi));
    assert.ok(ld.length >= 1, `${slug} should embed JSON-LD`);
    for (const m of ld) JSON.parse(m[1]);
  }
});
