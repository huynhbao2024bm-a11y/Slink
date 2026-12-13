'use strict';

const { randomUUID } = require('node:crypto');

function requireEnv(name, fallback = '') {
  const val = String(process.env[name] ?? fallback).trim();
  if (!val) throw new Error(`Missing required env var: ${name}`);
  return val;
}

function parseCookies(response, jar) {
  const setCookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  for (const header of setCookies) {
    const pair = header.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

function cookieHeader(jar) {
  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

async function apiJson(origin, path, { method = 'GET', body, jar, extraHeaders = {} } = {}) {
  const headers = { origin, ...extraHeaders };
  if (jar?.size) headers.cookie = cookieHeader(jar);
  if (jar?.get('slink_csrf') && !['GET', 'HEAD'].includes(method)) {
    headers['x-csrf-token'] = jar.get('slink_csrf');
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${origin}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (jar) parseCookies(res, jar);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, ok: res.ok, json };
}

async function main() {
  const origin = requireEnv('SMOKE_ORIGIN', 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const email = requireEnv('SMOKE_EMAIL');
  const password = requireEnv('SMOKE_PASSWORD');
  const jar = new Map();

  // 1. Health + Readiness check
  const ready = await apiJson(origin, '/api/ready');
  if (!ready.ok || ready.json?.status !== 'ready') {
    throw new Error(`Readiness check failed: HTTP ${ready.status} ${JSON.stringify(ready.json)}`);
  }
  console.log('1/4 PASS /api/ready:', JSON.stringify(ready.json));

  // 2. Login as production test account
  const login = await apiJson(origin, '/api/auth/login', {
    method: 'POST',
    jar,
    body: { email, password },
  });
  if (!login.ok || !login.json?.stores?.length) {
    throw new Error(`Login failed: HTTP ${login.status} ${JSON.stringify(login.json)}`);
  }
  const storeId = process.env.SMOKE_STORE_ID || login.json.stores[0].id;
  console.log(`2/4 PASS Login OK (store ${storeId})`);

  // 3. Create 1 POS test order and immediately void it cleanly so ledger & stock stay untouched
  const products = await apiJson(origin, `/api/stores/${encodeURIComponent(storeId)}/products?limit=20`, { jar });
  const item = (products.json?.products || []).find((p) => Number(p.sale_price_vnd || 0) >= 1000 && !p.serial_tracked && (!p.inventory_tracked || Number(p.on_hand || 0) >= 1));
  if (item) {
    const unitPrice = Number(item.sale_price_vnd);
    const order = await apiJson(origin, `/api/stores/${encodeURIComponent(storeId)}/sales`, {
      method: 'POST',
      jar,
      extraHeaders: { 'idempotency-key': `smoke-pos-${randomUUID()}` },
      body: {
        items: [{ productId: item.id, quantity: 1 }],
        method: 'bank_transfer',
        amountReceivedVnd: unitPrice,
        note: 'Smoke test production',
      },
    });
    if (!order.ok) throw new Error(`POS order smoke failed: HTTP ${order.status} ${JSON.stringify(order.json)}`);
    const createdOrderId = order.json?.order?.id;
    const voidRes = await apiJson(origin, `/api/stores/${encodeURIComponent(storeId)}/orders/${encodeURIComponent(createdOrderId)}/void`, {
      method: 'POST',
      jar,
      body: { reason: 'Smoke test cleanup', stockConfirmed: true },
    });
    if (!voidRes.ok) {
      throw new Error(`POS order smoke void cleanup failed: HTTP ${voidRes.status} ${JSON.stringify(voidRes.json)}`);
    }
    console.log(`3/4 PASS POS sale + void cleanup OK (${order.json?.order?.number || createdOrderId})`);
  } else {
    console.log('3/4 SKIP POS sale (no stocked active test product >= 1000 VND found on smoke account)');
  }

  // 4. SIK Read + Status + Pre-filter check
  const sikStatus = await apiJson(origin, `/api/stores/${encodeURIComponent(storeId)}/sik/status`, { jar });
  if (!sikStatus.ok) throw new Error(`SIK status failed: HTTP ${sikStatus.status}`);
  const sikPing = await apiJson(origin, `/api/stores/${encodeURIComponent(storeId)}/sik/chat`, {
    method: 'POST',
    jar,
    body: { message: 'xin chào' },
  });
  if (!sikPing.ok || !sikPing.json?.reply) {
    throw new Error(`SIK chat check failed: HTTP ${sikPing.status} ${JSON.stringify(sikPing.json)}`);
  }
  console.log(`4/4 PASS SIK OK (enabled=${sikStatus.json.enabled}, circuitOpen=${sikStatus.json.circuitOpen})`);
}

main().catch((err) => {
  console.error('SMOKE TEST FAILED:', err.message);
  process.exit(1);
});
