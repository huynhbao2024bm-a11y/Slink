'use strict';

/**
 * Automated Production Preflight Gate for Slink.
 * Usage:
 *   node scripts/production-preflight.js
 *   node scripts/production-preflight.js --check-env
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function listFilesRecursive(dir, extFilter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.local-data') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, extFilter));
    else if (extFilter(entry.name)) out.push(full);
  }
  return out.sort();
}

function checkDockerfileAssetParity() {
  const dockerfile = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  const { ASSETS, BUNDLE_JS_FILES, BUNDLE_CSS_FILES } = require('../server/public-assets');
  const assetMatches = new Set(ASSETS.values());
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scripts = Array.from(indexHtml.matchAll(/<script src="\.\/([^"]+)" defer>/g), m => m[1]);
  const styles = Array.from(indexHtml.matchAll(/<link rel="stylesheet" href="\.\/([^"]+)"/g), m => m[1]);
  assert.deepEqual(scripts, BUNDLE_JS_FILES, 'Script order differs between index.html and the app bundle');
  assert.deepEqual(styles, BUNDLE_CSS_FILES, 'Styles differ between index.html and the app bundle');
  const copySources = new Set(dockerfile.split(/\r?\n/)
    .filter(line => /^COPY\s+/.test(line) && !line.includes('--from='))
    .flatMap(line => line.trim().split(/\s+/).slice(1, -1).filter(token => !token.startsWith('--'))));

  const missing = [];
  for (const rel of assetMatches) {
    const fileExists = fs.existsSync(path.join(ROOT, rel));
    if (!fileExists) missing.push(`${rel} (missing on disk)`);
    const topDir = rel.includes('/') ? rel.split('/')[0] : rel;
    if (!copySources.has(topDir) && !copySources.has(rel)) {
      missing.push(`${rel} (missing from Dockerfile COPY)`);
    }
  }
  assert.deepEqual(missing, [], `Dockerfile asset parity check failed: ${missing.join(', ')}`);
  console.log(`PASS: Dockerfile copies all ${assetMatches.size} runtime ASSETS cleanly.`);
}

function checkJsSyntaxAndCssBalance() {
  const jsFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, f)),
    ...listFilesRecursive(path.join(ROOT, 'client'), (n) => n.endsWith('.js')),
    ...listFilesRecursive(path.join(ROOT, 'admin'), (n) => n.endsWith('.js')),
    ...listFilesRecursive(path.join(ROOT, 'server'), (n) => n.endsWith('.js')),
  ];
  for (const file of jsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
  for (const rel of ['styles.css', 'workspace.css', 'admin/admin.css']) {
    const css = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const open = (css.match(/\{/g) || []).length;
    const close = (css.match(/\}/g) || []).length;
    assert.equal(open, close, `Unbalanced braces in ${rel}: open=${open}, close=${close}`);
  }
  console.log(`PASS: Verified syntax on ${jsFiles.length} JS files and brace balance on 3 CSS bundles.`);
}

function checkMigrationsRls() {
  const migDir = path.join(ROOT, 'server', 'migrations');
  const files = fs.readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort();
  assert.ok(files.length >= 60, `Expected >= 60 migrations, got ${files.length}`);
  for (const name of files) {
    const content = fs.readFileSync(path.join(migDir, name), 'utf8');
    assert.ok(!content.includes('\uFFFD'), `Invalid UTF-8 replacement character in ${name}`);
    if (name >= '20261205' && /CREATE TABLE/i.test(content)) {
      assert.match(content, /ENABLE ROW LEVEL SECURITY/i, `${name} creates table(s) without enabling RLS`);
    }
  }
  console.log(`PASS: Verified ${files.length} SQL migrations (UTF-8 + RLS policy checks).`);
}

function checkProductionEnvVars() {
  const required = [
    'APP_DATABASE_URL',
    'INTEGRATION_ENCRYPTION_KEY',
    'SLINK_ADMIN_OTP_SECRET',
    'SLINK_SUPER_ADMIN_EMAILS',
    'EMAIL_FROM',
  ];
  const problems = [];
  if (process.env.NODE_ENV !== 'production') problems.push('NODE_ENV must be "production"');
  if (!String(process.env.PUBLIC_ORIGIN || '').startsWith('https://')) {
    problems.push('PUBLIC_ORIGIN must start with https://');
  }
  if (!['true', 'ca-file'].includes(String(process.env.PG_SSL || ''))) {
    problems.push('PG_SSL must be "true" or "ca-file"');
  }
  for (const k of required) {
    if (!String(process.env[k] || '').trim()) problems.push(`${k} is missing`);
  }
  if ((process.env.INTEGRATION_ENCRYPTION_KEY || '').length < 32) {
    problems.push('INTEGRATION_ENCRYPTION_KEY must be at least 32 characters');
  }
  if ((process.env.SLINK_ADMIN_OTP_SECRET || '').length < 32) {
    problems.push('SLINK_ADMIN_OTP_SECRET must be at least 32 characters');
  }
  assert.deepEqual(problems, [], `Production env validation failed:\n- ${problems.join('\n- ')}`);
  console.log('PASS: Production environment variables validated.');
}

async function checkLiveServerAndSeoSmoke() {
  const { buildServer } = require('../server');
  const { openPGliteRuntime } = require('../server/pglite-runtime');

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'slink-preflight-'));
  const db = await openPGliteRuntime({
    dataDirectory: tmpDir,
    migrationsDirectory: path.join(ROOT, 'server', 'migrations'),
  });
  const app = await buildServer({
    pool: db.pool,
    logger: false,
    env: {
      NODE_ENV: 'test',
      PUBLIC_ORIGIN: 'https://slink.com.vn',
      DEMO_DISABLE_EMAIL_VERIFICATION: 'true',
      SLINK_ADMIN_OTP_SECRET: 'preflight-otp-secret-minimum-32-chars!!',
    },
  });

  try {
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(health.statusCode, 200);

    const ready = await app.inject({ method: 'GET', url: '/api/ready' });
    assert.equal(ready.statusCode, 200, `/api/ready failed: ${ready.body}`);

    const publicPages = [
      '/',
      '/huong-dan',
      '/lien-he',
      '/legal/terms',
      '/legal/privacy',
      '/legal/payment-policy',
      '/legal/service-policy',
      '/legal/dpa',
    ];
    for (const url of publicPages) {
      const res = await app.inject({ method: 'GET', url });
      assert.equal(res.statusCode, 200, `${url} must return 200`);
      const body = res.body;
      if (url === '/') {
        const csp = String(res.headers['content-security-policy'] || '');
        assert.ok(csp.includes('https://img.vietqr.io'), 'CSP img-src must allow https://img.vietqr.io');
      }
      const h1Count = (body.match(/<h1[\s>]/gi) || []).length;
      if (url !== '/') assert.equal(h1Count, 1, `${url} must have exactly 1 <h1>`);
      else assert.ok(h1Count >= 1, '/ must have <h1> in noscript fallback');
      assert.match(body, /rel="canonical"/i, `${url} missing canonical`);
      const ldMatches = Array.from(body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi));
      assert.ok(ldMatches.length >= 1, `${url} missing JSON-LD`);
      for (const m of ldMatches) JSON.parse(m[1]);
    }

    const robots = await app.inject({ method: 'GET', url: '/robots.txt' });
    assert.equal(robots.statusCode, 200);
    for (const expected of ['Sitemap: https://slink.com.vn/sitemap.xml', 'Disallow: /quan-tri-noi-bo', 'Disallow: /goi-slink', 'Disallow: /yeu-cau-du-lieu']) {
      assert.ok(robots.body.includes(expected), `robots.txt missing ${expected}`);
    }

    const sitemap = await app.inject({ method: 'GET', url: '/sitemap.xml' });
    assert.equal(sitemap.statusCode, 200);
    for (const route of publicPages) {
      const fullLoc = route === '/' ? 'https://slink.com.vn/' : `https://slink.com.vn${route}`;
      assert.ok(sitemap.body.includes(`<loc>${fullLoc}</loc>`), `sitemap.xml missing ${fullLoc}`);
    }

    for (const noindexRoute of ['/goi-slink', '/yeu-cau-du-lieu', '/quan-tri-noi-bo']) {
      const r = await app.inject({ method: 'GET', url: noindexRoute });
      assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow', `${noindexRoute} must send X-Robots-Tag: noindex, nofollow`);
    }

    assert.equal((await app.inject({ method: 'GET', url: '/api/privacy/requests' })).statusCode, 401);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: 'https://slink.com.vn' },
      payload: {
        email: `preflight-${randomUUID().slice(0, 8)}@example.com`,
        password: 'Preflight-Password-1234!',
        displayName: 'Preflight Owner',
        storeName: 'Preflight Store',
      },
    });
    assert.equal(reg.statusCode, 201, reg.body);
    const cookie = reg.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
    const storeId = reg.json().stores[0].id;
    const subStatus = await app.inject({
      method: 'GET',
      url: `/api/stores/${encodeURIComponent(storeId)}/subscription-status`,
      headers: { cookie },
    });
    assert.equal(subStatus.statusCode, 200, `subscription-status must return 200, got ${subStatus.statusCode}: ${subStatus.body}`);
    const subJson = subStatus.json();
    assert.ok(typeof subJson.plan === 'string' && Array.isArray(subJson.transactions));

    console.log('PASS: Live buildServer + PGlite SEO, CSP, Privacy, and Billing preflight smoke checks passed.');
  } finally {
    await app.close();
    await db.pool.end();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  checkDockerfileAssetParity();
  checkJsSyntaxAndCssBalance();
  checkMigrationsRls();
  if (process.argv.includes('--check-env')) {
    checkProductionEnvVars();
  }
  await checkLiveServerAndSeoSmoke();
  console.log('ALL PRODUCTION PREFLIGHT CHECKS PASSED.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
