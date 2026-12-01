'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const sharp = require('sharp');
const { buildServer } = require('../index');
const { withUser } = require('../db');
const { openPGliteRuntime } = require('../pglite-runtime');

test('training samples require consent, owner scope and admin OTP, and withdrawals remove future exports', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-ai-samples-'));
  const runtime = await openPGliteRuntime({ dataDirectory: directory, migrationsDirectory: path.join(__dirname, '..', 'migrations') });
  let otp;
  const app = await buildServer({ pool: runtime.pool, logger: false,
    env: { NODE_ENV: 'test', DEMO_DISABLE_EMAIL_VERIFICATION: 'true', SLINK_SUPER_ADMIN_EMAILS: 'reviewer@slink.invalid',
      SLINK_ADMIN_OTP_SECRET: 'fixture-samples-otp-secret-32-chars' },
    sendAdminOtp: async (_env, _email, _subject, body) => { otp = body.match(/\b\d{6}\b/)[0]; return { delivered: true }; },
  });
  t.after(async () => {
    await app.close(); await runtime.pool.end(); await fs.rm(directory, { recursive: true, force: true });
  });
  async function account(email, remoteAddress) {
    const response = await app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress,
      payload: { email, displayName: 'Fixture user', storeName: 'Fixture shop', password: 'Fixture-password-123!' } });
    assert.equal(response.statusCode, 201, response.body);
    const cookies = response.headers['set-cookie'].map((entry) => entry.split(';')[0]);
    return { ...response.json(), remoteAddress,
      headers: { cookie: cookies.join('; '), 'x-csrf-token': cookies.find((entry) => entry.startsWith('slink_csrf=')).split('=')[1] } };
  }
  const reviewer = await account('reviewer@slink.invalid', '127.0.0.2');
  const owner = await account('owner@slink.invalid', '127.0.0.3');
  const ops = await account('ops@slink.invalid', '127.0.0.4');
  const send = (actor, url, payload, headers = actor.headers) => app.inject({ url, headers, remoteAddress: actor.remoteAddress,
    ...(payload ? { method: 'POST', payload } : {}) });
  const store = owner.stores[0].id, userPath = '/api/ai-samples/' + store, adminPath = '/api/platform/ai-samples';
  const draft = { task: 'ai-invoice', key: randomUUID(), consentVersion: 'slink-ai-sample-v1', confirmed: true,
    text: 'Hai hộp bút bi, mỗi hộp 25.000 đ', totalVnd: '50000',
    items: [{ name: 'Bút bi', quantity: '2', unit: 'hộp', unitPriceVnd: '25000', lineTotalVnd: '50000', customerId: 'ignored-value' }] };
  assert.equal((await send(owner, userPath, draft)).statusCode, 403, 'unverified owner');
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('UPDATE users SET email_verified_at=now()');
  await runtime.pool.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'super'),($2,'ops')", [reviewer.user.id, ops.user.id]);
  assert.equal((await send(reviewer, adminPath)).json().error.code, 'otp_required');
  for (const admin of [reviewer, ops]) {
    assert.equal((await send(admin, '/api/platform/session/request', {})).statusCode, 200);
    assert.equal((await send(admin, '/api/platform/session/verify', { code: otp })).statusCode, 200);
  }
  assert.equal((await send(ops, adminPath)).statusCode, 403);
  assert.equal((await send(reviewer, userPath, draft)).statusCode, 403, 'platform role does not submit for another shop');
  await assert.rejects(withUser(runtime.pool, owner.user.id, (client) => client.query('SELECT input FROM platform_ai_samples')), /permission denied/);
  assert.equal((await send(owner, userPath)).json().accepting, false);
  assert.equal((await send(owner, userPath, draft)).json().error.code, 'sample_collection_disabled');
  const flags = { requestId: randomUUID(), reason: 'Bật nhận mẫu thử', confirmation: 'XAC NHAN',
    key: 'flags', revision: 0, value: { orderAi: true, purchaseAi: true, channelAi: true, trainingSamples: true } };
  assert.equal((await send(reviewer, '/api/platform/settings', flags)).statusCode, 200);
  assert.equal((await send(owner, userPath, draft, { cookie: owner.headers.cookie })).statusCode, 403);
  assert.equal((await send(owner, userPath, { ...draft, confirmed: false })).statusCode, 400);
  assert.equal((await send(owner, userPath, { ...draft, text: 'Liên hệ fixture@example.invalid' })).json().error.code, 'sample_personal_details');
  assert.equal((await send(owner, userPath, { ...draft, text: null })).statusCode, 400);
  assert.equal((await send(owner, userPath, { ...draft, imageBase64: 'bm90IGFuIGltYWdl' })).json().error.code, 'invalid_sample_image');
  const image = await sharp({ create: { width: 160, height: 100, channels: 3, background: '#fff' } }).jpeg()
    .withMetadata({ exif: { IFD0: { Copyright: 'fixture metadata' } } }).toBuffer();
  const sample = { ...draft, imageBase64: image.toString('base64') };
  const submitted = await send(owner, userPath, sample);
  assert.equal(submitted.statusCode, 200, submitted.body);
  const id = submitted.json().id;
  assert.equal((await send(owner, userPath, sample)).json().id, id);
  assert.equal((await send(owner, userPath, { ...sample, totalVnd: '0' })).statusCode, 409);
  const detail = (await send(reviewer, adminPath + '/' + id)).json();
  assert.equal(detail.output.items[0].customerId, undefined);
  assert.equal(detail.input.image.mimeType, 'image/webp');
  assert.equal((await sharp(Buffer.from(detail.input.image.base64, 'base64')).metadata()).exif, undefined);
  assert.equal((await send(ops, adminPath + '/' + id)).statusCode, 403);
  const exportPayload = { task: 'ai-invoice', reason: 'Xuất bộ mẫu thử', confirmation: 'XAC NHAN' };
  const download = () => send(reviewer, adminPath + '/export', exportPayload);
  assert.equal((await download()).body, '', 'pending samples are excluded');
  assert.equal((await send(ops, adminPath + '/export', exportPayload)).statusCode, 403);
  const review = { requestId: randomUUID(), reason: 'Đã xem nội dung thử', confirmation: 'XAC NHAN', expectedStatus: 'pending', status: 'approved' };
  assert.equal((await send(ops, adminPath + '/' + id + '/review', review)).statusCode, 403);
  const approved = await send(reviewer, adminPath + '/' + id + '/review', review);
  assert.equal(approved.statusCode, 200, approved.body);
  assert.equal((await send(reviewer, adminPath + '/' + id + '/review', review)).json().state, 'approved');
  const exported = await download();
  assert.equal(exported.statusCode, 200, exported.body);
  assert.equal(exported.headers['cache-control'], 'no-store');
  assert.match(exported.headers['content-disposition'], /\.jsonl/);
  assert.deepEqual(JSON.parse(exported.body), { task: 'ai-invoice', input: detail.input, output: detail.output });
  assert.equal((await send(reviewer, '/api/platform/settings', { ...flags, requestId: randomUUID(), revision: 1,
    value: { ...flags.value, trainingSamples: false } })).statusCode, 200);
  assert.equal((await send(ops, userPath + '/' + id + '/withdraw', {})).statusCode, 403);
  assert.equal((await send(owner, userPath + '/' + id + '/withdraw', {})).json().state, 'withdrawn');
  assert.equal((await send(owner, userPath + '/' + id + '/withdraw', {})).json().state, 'withdrawn');
  assert.equal((await send(reviewer, adminPath + '/' + id)).statusCode, 404);
  assert.equal((await download()).body, '', 'withdrawn samples are excluded');
  await runtime.pool.query('RESET ROLE');
  assert.deepEqual((await runtime.pool.query('SELECT input,output FROM platform_ai_samples WHERE id=$1', [id])).rows[0], { input: null, output: null });
  const audit = (await runtime.pool.query("SELECT before_value,after_value FROM platform_admin_events WHERE action IN ('ai-sample-review','ai-sample-export')")).rows;
  assert.equal(audit.filter((line) => line.after_value.state === 'approved').length, 1);
  assert.equal(audit.filter((line) => line.after_value.count === 1).length, 1);
  assert.doesNotMatch(JSON.stringify(audit), /Bút bi|fixture metadata/);
});

test('AI sample multi-part export handles mid-export withdrawal and revoked ownership blocks withdrawal', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'slink-ai-samples-part-'));
  const runtime = await openPGliteRuntime({ dataDirectory: directory, migrationsDirectory: path.join(__dirname, '..', 'migrations') });
  let otp;
  const app = await buildServer({
    pool: runtime.pool, logger: false,
    env: { NODE_ENV: 'test', DEMO_DISABLE_EMAIL_VERIFICATION: 'true', SLINK_SUPER_ADMIN_EMAILS: 'reviewer@slink.invalid',
      SLINK_ADMIN_OTP_SECRET: 'fixture-samples-otp-secret-32-chars' },
    sendAdminOtp: async (_env, _email, _subject, body) => { otp = body.match(/\b\d{6}\b/)[0]; return { delivered: true }; },
  });
  t.after(async () => {
    await app.close(); await runtime.pool.end(); await fs.rm(directory, { recursive: true, force: true });
  });
  async function account(email, remoteAddress) {
    const response = await app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress,
      payload: { email, displayName: 'Fixture user', storeName: 'Fixture shop', password: 'Fixture-password-123!' } });
    assert.equal(response.statusCode, 201, response.body);
    const cookies = response.headers['set-cookie'].map((entry) => entry.split(';')[0]);
    return { ...response.json(), remoteAddress,
      headers: { cookie: cookies.join('; '), 'x-csrf-token': cookies.find((entry) => entry.startsWith('slink_csrf=')).split('=')[1] } };
  }
  const reviewer = await account('reviewer@slink.invalid', '127.0.0.2');
  const owner = await account('owner@slink.invalid', '127.0.0.3');
  const owner2 = await account('owner2@slink.invalid', '127.0.0.4');
  const send = (actor, url, payload) => app.inject({ url, headers: actor.headers, remoteAddress: actor.remoteAddress,
    ...(payload ? { method: 'POST', payload } : {}) });
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query('UPDATE users SET email_verified_at=now()');
  await runtime.pool.query("INSERT INTO platform_admins(user_id,role) VALUES($1,'super')", [reviewer.user.id]);
  assert.equal((await send(reviewer, '/api/platform/session/request', {})).statusCode, 200);
  assert.equal((await send(reviewer, '/api/platform/session/verify', { code: otp })).statusCode, 200);
  assert.equal((await send(reviewer, '/api/platform/settings', {
    requestId: randomUUID(), reason: 'Bật nhận mẫu kiểm thử', confirmation: 'XAC NHAN',
    key: 'flags', revision: 0, value: { orderAi: true, purchaseAi: true, channelAi: true, trainingSamples: true },
  })).statusCode, 200);

  const store = owner.stores[0].id;
  const userPath = '/api/ai-samples/' + store;
  const store2 = owner2.stores[0].id;
  const userPath2 = '/api/ai-samples/' + store2;
  const adminPath = '/api/platform/ai-samples';
  const ids = [];
  for (let i = 0; i < 14; i++) {
    const actor = i < 7 ? owner : owner2;
    const pathUrl = i < 7 ? userPath : userPath2;
    const res = await send(actor, pathUrl, {
      task: 'ai-invoice', key: randomUUID(), consentVersion: 'slink-ai-sample-v1', confirmed: true,
      text: `Hóa đơn nhập số ${i + 1}`, totalVnd: '10000',
      items: [{ name: `Sản phẩm ${i + 1}`, quantity: '1', unit: 'cái', unitPriceVnd: '10000', lineTotalVnd: '10000' }],
    });
    assert.equal(res.statusCode, 200, res.body);
    const sampleId = res.json().id;
    ids.push({ id: sampleId, owner: actor, userPath: pathUrl });
    const rev = await send(reviewer, `${adminPath}/${sampleId}/review`, {
      requestId: randomUUID(), reason: 'Duyệt kiểm thử', confirmation: 'XAC NHAN', expectedStatus: 'pending', status: 'approved',
    });
    assert.equal(rev.statusCode, 200, rev.body);
  }
  ids.sort((a, b) => a.id.localeCompare(b.id));

  const part1 = await send(reviewer, adminPath + '/export', { task: 'ai-invoice', reason: 'Xuất phần 1', confirmation: 'XAC NHAN' });
  assert.equal(part1.statusCode, 200);
  const nextCursor = part1.headers['x-slink-next-sample'];
  assert.ok(nextCursor, 'expected cursor for 14 samples');
  const part1Lines = part1.body.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(part1Lines.length, 12);

  // Withdraw one of the remaining 2 samples (ids[12]) before downloading part 2
  const withdrawnRes = await send(ids[12].owner, `${ids[12].userPath}/${ids[12].id}/withdraw`, {});
  assert.equal(withdrawnRes.statusCode, 200);
  assert.equal(withdrawnRes.json().state, 'withdrawn');

  // Reviewing an already-withdrawn sample must fail with 409 state mismatch
  const reviewWithdrawn = await send(reviewer, `${adminPath}/${ids[12].id}/review`, {
    requestId: randomUUID(), reason: 'Thử duyệt lại mẫu đã rút', confirmation: 'XAC NHAN', expectedStatus: 'approved', status: 'rejected',
  });
  assert.equal(reviewWithdrawn.statusCode, 409);

  const part2 = await send(reviewer, adminPath + '/export', { task: 'ai-invoice', after: nextCursor, reason: 'Xuất phần 2', confirmation: 'XAC NHAN' });
  assert.equal(part2.statusCode, 200);
  assert.equal(part2.headers['x-slink-next-sample'], undefined);
  const part2Lines = part2.body.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(part2Lines.length, 1);
  assert.match(part2Lines[0].input.text, /^Hóa đơn nhập số \d+$/);
  const allTexts = new Set([...part1Lines, ...part2Lines].map((row) => row.input.text));
  assert.equal(allTexts.size, 13, 'total exported approved samples across both parts equals 13');

  // Revoke owner membership -> withdrawal of remaining sample (ids[13]) must return 403
  await runtime.pool.query('RESET ROLE');
  await runtime.pool.query("UPDATE memberships SET role='cashier' WHERE store_id=$1 AND user_id=$2", [ids[13].owner.stores[0].id, ids[13].owner.user.id]);
  const deniedWithdraw = await send(ids[13].owner, `${ids[13].userPath}/${ids[13].id}/withdraw`, {});
  assert.equal(deniedWithdraw.statusCode, 403);
  assert.equal(deniedWithdraw.json().error.code, 'sample_owner_required');
});
