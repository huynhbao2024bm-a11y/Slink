'use strict';

const assert = require('node:assert/strict');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { buildServer } = require('../index');
const { createPGlitePool } = require('../pglite-test-pool');
const { assertSafeOutboundUrl, requestProvider } = require('../providers/safe-url');
const { buildStoreEnv, decryptStoreCredentials, encryptStoreCredentials, isCurrentCredentialVersion } = require('../providers/credentials');
const createOfflineStore = require('../../client/data/offline-store');

const migrationsDirectory = path.join(__dirname, '..', 'migrations');
const origin = 'http://slink.test';

function cookiesFrom(response) {
  const values = Array.isArray(response.headers['set-cookie'])
    ? response.headers['set-cookie']
    : (response.headers['set-cookie'] ? [response.headers['set-cookie']] : []);
  return Object.fromEntries(values.map((value) => {
    const pair = value.split(';')[0];
    const separator = pair.indexOf('=');
    return [pair.slice(0, separator), pair.slice(separator + 1)];
  }));
}

async function createHardeningApp(t, env = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  const migrations = (await readdir(migrationsDirectory)).filter((name) => name.endsWith('.sql')).sort();
  for (const migration of migrations) await db.exec(await readFile(path.join(migrationsDirectory, migration), 'utf8'));
  await db.exec(`
    CREATE ROLE slink_app NOLOGIN;
    GRANT USAGE ON SCHEMA public TO slink_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO slink_app;
    REVOKE UPDATE, DELETE ON public.user_security_events FROM slink_app;
    REVOKE ALL ON public.order_internal_notes, public.order_tag_events FROM slink_app;
    GRANT SELECT, INSERT ON public.order_internal_notes, public.order_tag_events TO slink_app;
    REVOKE ALL ON public.customer_tag_events FROM slink_app;
    GRANT SELECT, INSERT ON public.customer_tag_events TO slink_app;
    REVOKE ALL ON public.product_sale_price_history FROM slink_app;
    GRANT SELECT, INSERT ON public.product_sale_price_history TO slink_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO slink_app;
    REVOKE UPDATE ON SEQUENCE public.customer_tag_events_id_seq FROM slink_app;
    REVOKE UPDATE ON SEQUENCE public.product_sale_price_history_id_seq FROM slink_app;
  `);
  const pool = createPGlitePool(db);
  const app = await buildServer({
    pool,
    logger: false,
    env: {
      NODE_ENV: 'test',
      PUBLIC_ORIGIN: origin,
      DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
      ...env,
    },
  });
  app.testDb = db;
  t.after(() => app.close());
  return app;
}

test('assertSafeOutboundUrl blocks loopback, private, metadata, credentialed, and non-HTTPS targets', () => {
  const blocked = [
    'http://127.0.0.1:8080/hook',
    'https://127.0.0.1/hook',
    'https://169.254.169.254/latest/meta-data/',
    'http://169.254.169.254/latest/meta-data/',
    'https://10.0.0.1/api',
    'https://192.168.1.5/api',
    'https://172.16.0.5/api',
    'https://100.64.0.1/api',
    'https://localhost/api',
    'https://[::1]/api',
    'https://[::ffff:127.0.0.1]/api',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://user:pass@api.example.com/v1',
    'http://api.example.com/v1',
  ];
  for (const url of blocked) {
    assert.throws(() => assertSafeOutboundUrl(url, { allowLocalInTest: false }), `Should block ${url}`);
  }
  const allowed = assertSafeOutboundUrl('https://api.example.com/v1/einvoice', { allowLocalInTest: false });
  assert.equal(allowed.origin, 'https://api.example.com');
});

test('encryptStoreCredentials fails closed in production without an encryption key seed', () => {
  assert.throws(
    () => encryptStoreCredentials({ GHN_TOKEN: 'secret' }, { NODE_ENV: 'production' }),
    /Production requires INTEGRATION_ENCRYPTION_KEY/
  );
});

test('SSRF URLs are rejected on integration settings and API routes emit Cache-Control: no-store by default', async (t) => {
  const app = await createHardeningApp(t);
  const reg = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { origin },
    payload: {
      displayName: 'Security Tester',
      storeName: 'Security Shop',
      email: 'sec@slink.test',
      password: 'VeryStrongPassword#2026',
    },
  });
  assert.equal(reg.statusCode, 201);
  const cookies = cookiesFrom(reg);
  const headers = {
    origin,
    cookie: `slink_session=${cookies.slink_session}; slink_csrf=${cookies.slink_csrf}`,
    'x-csrf-token': cookies.slink_csrf,
  };
  const storeId = reg.json().stores[0].id;

  const meRes = await app.inject({ method: 'GET', url: '/api/auth/me', headers });
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.headers['cache-control'], 'no-store');

  const storesRes = await app.inject({ method: 'GET', url: '/api/stores', headers });
  assert.equal(storesRes.statusCode, 200);
  assert.equal(storesRes.headers['cache-control'], 'no-store');

  const ssrfRes1 = await app.inject({
    method: 'PUT',
    url: `/api/stores/${storeId}/integrations/settings`,
    headers,
    payload: { credentials: { MISA_EINVOICE_URL: 'http://169.254.169.254/latest/meta-data/' } },
  });
  assert.equal(ssrfRes1.statusCode, 400);

  const ssrfRes2 = await app.inject({
    method: 'PUT',
    url: `/api/stores/${storeId}/integrations/settings`,
    headers,
    payload: { credentials: { MOMO_ENDPOINT: 'https://127.0.0.1/internal' } },
  });
  assert.equal(ssrfRes2.statusCode, 400);

  const htmlRes = await app.inject({ method: 'GET', url: '/' });
  assert.equal(htmlRes.statusCode, 200);
  const csp = htmlRes.headers['content-security-policy'];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /recaptcha/);
});

test('GHN webhook fails closed in production without GHN_WEBHOOK_SECRET and enforces strict ShopID matching', async (t) => {
  const { randomUUID } = require('node:crypto');
  async function seedOwnerStore(db, storeId, email, storeName) {
    const userId = randomUUID();
    await db.query(
      `INSERT INTO users (id, email, email_normalized, display_name, password_hash, status, email_verified_at)
       VALUES ($1, $2, $3, 'Owner', 'scrypt$16384$8$1$00$00', 'active', now())`,
      [userId, email, email.toLowerCase()]
    );
    await db.query('INSERT INTO stores (id, name) VALUES ($1, $2)', [storeId, storeName]);
    await db.query(
      `INSERT INTO memberships (store_id, user_id, role, status, joined_at)
       VALUES ($1, $2, 'owner', 'active', now())`,
      [storeId, userId]
    );
    return storeId;
  }

  const storeId = randomUUID();
  const storeId2 = randomUUID();
  const appProdMissingSecret = await createHardeningApp(t, {
    NODE_ENV: 'production',
    PUBLIC_ORIGIN: 'https://slink-xny3.onrender.com',
    APP_DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/slink',
    PG_SSL: 'true',
    ALLOW_SHARED_HOST_INTEGRATIONS: 'true',
    SHARED_HOST_INTEGRATION_STORE_ID: storeId,
    GHN_TOKEN: 'ghn-tok-1234',
    GHN_SHOP_ID: '6790898',
  });
  await seedOwnerStore(appProdMissingSecret.testDb, storeId, 'ghnsec@slink.test', 'Store One');

  const missingSecretRes = await appProdMissingSecret.inject({
    method: 'POST',
    url: `/api/webhooks/shipping/ghn/${storeId}`,
    payload: { OrderCode: 'GHN1', Status: 'delivering', ShopID: 6790898 },
  });
  assert.equal(missingSecretRes.statusCode, 503);

  const appProdWithSecret = await createHardeningApp(t, {
    NODE_ENV: 'production',
    PUBLIC_ORIGIN: 'https://slink-xny3.onrender.com',
    APP_DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/slink',
    PG_SSL: 'true',
    ALLOW_SHARED_HOST_INTEGRATIONS: 'true',
    GHN_TOKEN: 'ghn-tok-1234',
    GHN_SHOP_ID: '6790898',
    SHARED_HOST_INTEGRATION_STORE_ID: storeId2,
    GHN_WEBHOOK_SECRET: 'ghn_super_secret_key_2026',
  });
  await seedOwnerStore(appProdWithSecret.testDb, storeId2, 'ghnsec2@slink.test', 'Store Two');

  const omittedShopRes = await appProdWithSecret.inject({
    method: 'POST',
    url: `/api/webhooks/shipping/ghn/${storeId2}`,
    headers: { 'x-ghn-webhook-secret': 'ghn_super_secret_key_2026' },
    payload: { OrderCode: 'GHN1', Status: 'delivering' },
  });
  assert.equal(omittedShopRes.statusCode, 401);

  const okRes = await appProdWithSecret.inject({
    method: 'POST',
    url: `/api/webhooks/shipping/ghn/${storeId2}`,
    headers: { 'x-ghn-webhook-secret': 'ghn_super_secret_key_2026' },
    payload: { OrderCode: 'GHN1', Status: 'delivering', ShopID: 6790898 },
  });
  assert.equal(okRes.statusCode, 200);
});


test('keys rotate by version and provider credentials remain in one store or one host group', () => {
  const env = { NODE_ENV: 'production', INTEGRATION_ENCRYPTION_KEY: 'a'.repeat(32), INTEGRATION_ENCRYPTION_KEY_ID: 'first',
    ALLOW_SHARED_HOST_INTEGRATIONS: 'true', SHARED_HOST_INTEGRATION_STORE_ID: 'assigned', GHN_TOKEN: 'test host shipping token',
    GHN_SHOP_ID: '42', MOMO_ACCESS_KEY: 'test host payment access' };
  const encoded = encryptStoreCredentials({ GHN_SHOP_ID: '55' }, env);
  const rotated = { ...env, INTEGRATION_ENCRYPTION_KEY_ID: 'second', INTEGRATION_ENCRYPTION_KEY: 'b'.repeat(32),
    INTEGRATION_PREVIOUS_ENCRYPTION_KEY_ID: 'first', INTEGRATION_PREVIOUS_ENCRYPTION_KEY: env.INTEGRATION_ENCRYPTION_KEY };
  assert.deepEqual(decryptStoreCredentials(encoded, rotated), { GHN_SHOP_ID: '55' });
  assert.equal(isCurrentCredentialVersion(encoded, rotated), false);
  assert.equal(isCurrentCredentialVersion(encryptStoreCredentials({ GHN_SHOP_ID: '55' }, rotated), rotated), true);
  assert.throws(() => decryptStoreCredentials(encoded, { ...rotated, INTEGRATION_PREVIOUS_ENCRYPTION_KEY: '' }));
  const own = buildStoreEnv(env, { integration_secrets_enc: encoded }, 'assigned');
  assert.equal(own.GHN_TOKEN, undefined);
  assert.equal(own.GHN_SHOP_ID, '55');
  assert.equal(own.MOMO_ACCESS_KEY, env.MOMO_ACCESS_KEY);
  assert.equal(buildStoreEnv(env, {}, 'other').GHN_TOKEN, undefined);
  assert.equal(buildStoreEnv(env, {}, 'assigned').GHN_TOKEN, env.GHN_TOKEN);
});

test('provider sends credentials to the verified DNS address while preserving the TLS hostname', async (t) => {
  const { EventEmitter } = require('node:events');
  const dns = require('node:dns').promises;
  const https = require('node:https');
  let resolutions = 0;
  t.mock.method(dns, 'lookup', async (hostname, options) => {
    resolutions += 1;
    assert.equal(hostname, 'payment.momo.vn');
    assert.equal(options.all, true);
    return [{ address: '1.1.1.1', family: 4 }];
  });
  t.mock.method(https, 'request', (url, options, receive) => {
    assert.equal(url.hostname, 'payment.momo.vn');
    assert.equal(options.agent, false);
    assert.equal(options.servername, 'payment.momo.vn');
    assert.equal(options.rejectUnauthorized, true);
    options.lookup(url.hostname, { all: true }, (error, records) => {
      assert.ifError(error);
      assert.deepEqual(records, [{ address: '1.1.1.1', family: 4 }]);
    });
    const outgoing = new EventEmitter();
    outgoing.end = () => {
      const incoming = new EventEmitter();
      incoming.statusCode = 200;
      receive(incoming);
      incoming.emit('data', Buffer.from('{"ok":true}'));
      incoming.emit('end');
    };
    return outgoing;
  });
  const env = { NODE_ENV: 'production' };
  assert.deepEqual(await (await requestProvider('https://payment.momo.vn/v2/gateway/api/create', {}, 'MOMO_ENDPOINT', env)).json(), { ok: true });
  await assert.rejects(requestProvider('https://example.org', {}, 'MOMO_ENDPOINT', env), /chính thức/);
  assert.equal(resolutions, 1);
});

test('offline retention limits customer data and detects permission or warehouse changes', () => {
  const disk = createOfflineStore();
  const base = '/api/stores/test/';
  const now = Date.UTC(2026, 11, 3, 12);
  const data = { customers: [{ id: 'x', name: 'Fixture', phone: '0001234', shipping_address: 'Private address', credit_limit_vnd: '5000000' }] };
  const picker = base + 'customers?view=picker';
  assert.deepEqual(Object.keys(disk.responseValueForDisk(picker, data).customers[0]).filter(key => ['shipping_address','credit_limit_vnd'].includes(key)), []);
  assert.equal(disk.responseValueForDisk(picker, data).customers[0].phone.endsWith('1234'), true);
  const fetchedAt = new Date(now - 5 * 3600000).toISOString();
  assert.equal(disk.freshResponse({ url: picker, fetchedAt }, now), false);
  assert.equal(disk.freshResponse({ url: base + 'products', fetchedAt }, now), true);
  assert.equal(disk.responseTtl(base + 'orders/order-id/private-metadata'), 0);
  assert.equal(disk.responseTtl(base + 'customers'), 0);
  assert.equal(disk.freshSession({ cachePolicy: 2, verifiedAt: fetchedAt }, now), true);
  assert.equal(disk.freshSession({ cachePolicy: 1, verifiedAt: fetchedAt }, now), false);
  assert.equal(disk.freshSession({ cachePolicy: 2, verifiedAt: fetchedAt }, now + 24 * 3600000), false);
  const member = { role: 'stockkeeper', effectivePermissions: { read: true, edit: true }, warehouse_scope_mode: 'selected', allowed_warehouse_ids: ['b', 'a'] };
  assert.equal(disk.samePermissions(member, { ...member, allowed_warehouse_ids: ['a', 'b'], effectivePermissions: { edit: true, read: true } }), true);
  assert.equal(disk.samePermissions(member, { ...member, allowed_warehouse_ids: ['a'] }), false);
  assert.equal(disk.samePermissions(member, { ...member, effectivePermissions: { read: true, edit: false } }), false);
});
