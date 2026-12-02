'use strict';

const path = require('node:path');
const sharp = require('sharp');
sharp.concurrency(1);
const { ApiError, authenticate, requireCsrf } = require('./auth');
const { UUID_PATTERN, withUser } = require('./db');

const AI_SAMPLE_TASKS = new Set(['ai-order', 'ai-invoice', 'ai-voice']);
const CONSENT_VERSION = 'slink-ai-sample-v1';
const PAGE = '/mau-cai-thien-ai';
const API = '/api/ai-samples/:storeId';
const MAX_IMAGE_BASE64 = 400000;

function invalidSample() {
  return new ApiError(400, 'invalid_ai_sample', 'Kiểm tra nội dung, số lượng, giá và xác nhận đồng ý trước khi gửi.');
}

function sampleText(value, max, min = 0) {
  if (typeof value !== 'string' || value.length > max) throw invalidSample();
  const result = value.normalize('NFKC').trim();
  if (result.length < min || result.length > max || /[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u.test(result)) throw invalidSample();
  if (/[\w.+-]+@[\w.-]+\.[\p{L}]{2,}|https?:\/\/|(?:^|\D)(?:\+?84|0)(?:[ .()-]*\d){9,10}(?!\d)|\b\d{12,}\b|(?:địa chỉ|tài khoản ngân hàng|số điện thoại|mã số thuế|cccd)\s*[:=]/iu.test(result)) {
    throw new ApiError(400, 'sample_personal_details', 'Hãy bỏ thông tin liên hệ, địa chỉ, mã định danh hoặc liên kết khỏi mẫu.');
  }
  return result;
}

function sampleMoney(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,12})$/.test(value)) throw invalidSample();
  return value;
}

async function normalizedImage(encoded) {
  if (typeof encoded !== 'string' || encoded.length > MAX_IMAGE_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw invalidSample();
  try {
    const source = sharp(Buffer.from(encoded, 'base64'), { limitInputPixels: 4_000_000, failOn: 'error' });
    const metadata = await source.metadata();
    if (!['jpeg', 'png', 'webp'].includes(metadata.format) || (metadata.pages || 1) !== 1) throw invalidSample();
    const image = await source.autoOrient().resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).webp({ quality: 77 }).toBuffer();
    if (image.length > 295000) throw invalidSample();
    return { mimeType: 'image/webp', base64: image.toString('base64') };
  } catch {
    throw new ApiError(400, 'invalid_sample_image', 'Chọn một ảnh JPEG, PNG hoặc WebP đã che thông tin riêng.');
  }
}

async function samplePayload(body) {
  const { task, key, confirmed, consentVersion, text = '', imageBase64, items, totalVnd } = body;
  if (!AI_SAMPLE_TASKS.has(task) || typeof key !== 'string' || !UUID_PATTERN.test(key) || confirmed !== true
    || consentVersion !== CONSENT_VERSION || !Array.isArray(items) || items.length < 1 || items.length > 25
    || (imageBase64 != null && task !== 'ai-invoice')) throw invalidSample();
  const input = { text: sampleText(typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : text, 2500, imageBase64 ? 0 : 3) };
  const output = { items: items.map(item => {
    if (!item || typeof item.quantity !== 'string' || !/^\d{1,7}(?:\.\d{1,3})?$/.test(item.quantity) || Number(item.quantity) <= 0) throw invalidSample();
    return { name: sampleText(item.name, 130, 1), quantity: item.quantity, unit: sampleText(item.unit || '', 30),
      unitPriceVnd: sampleMoney(item.unitPriceVnd), lineTotalVnd: sampleMoney(item.lineTotalVnd) };
  }), totalVnd: sampleMoney(totalVnd) };
  if (imageBase64 != null) input.image = await normalizedImage(imageBase64);
  return { key, confirmed, consentVersion, task, input, output };
}

function registerAiSampleRoutes(app, { pool, env }) {
  async function authorize(request) {
    const { storeId } = request.params;
    if (!UUID_PATTERN.test(storeId)) throw invalidSample();
    const auth = await authenticate(pool, request);
    if (request.method !== 'GET') requireCsrf(request, env);
    return { auth, storeId };
  }

  async function change({ auth, storeId }, op, data) {
    try {
      return await withUser(pool, auth.userId, async client => {
        const result = await client.query('SELECT public.platform_ai_sample_owner($1,$2,$3::jsonb) AS value', [storeId, op, JSON.stringify(data)]);
        return result.rows[0].value;
      });
    } catch (error) {
      if (error.message === 'sample_collection_disabled') throw new ApiError(403, 'sample_collection_disabled', 'Slink đang tạm ngừng nhận mẫu.');
      if (error.code === '42501') throw new ApiError(403, 'sample_owner_required', 'Cần dùng tài khoản chủ cửa hàng đã xác minh email.');
      if (error.code === '54000') throw new ApiError(429, 'sample_daily_limit', 'Cửa hàng đã gửi đủ mẫu trong 24 giờ.');
      if (error.code === '40001') throw new ApiError(409, 'sample_content_changed', 'Nội dung đã đổi. Hãy tạo lượt gửi mới.');
      if (error.code === 'P0002') throw new ApiError(404, 'sample_not_found', 'Không tìm thấy mẫu.');
      if (error.code === '22023') throw invalidSample();
      throw error;
    }
  }

  const assets = path.join(__dirname, '..', 'admin');
  app.get(PAGE, async (request, reply) => {
    await authenticate(pool, request);
    return reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow').sendFile('ai-samples.html', assets);
  });
  app.get(PAGE + '/page.js', (_request, reply) => reply.sendFile('ai-samples.js', assets));
  app.get(PAGE + '/page.css', (_request, reply) => reply.sendFile('admin.css', assets));
  app.get(API, async (request, reply) => {
    const owner = await authorize(request);
    const offset = Number(request.query.offset || 0);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw invalidSample();
    const result = await change(owner, 'list', { offset });
    return reply.header('Cache-Control', 'no-store').send({ ...result, userId: owner.auth.userId,
      items: result.items.slice(0, 50), hasMore: result.items.length > 50 });
  });
  app.post(API, { config: { rateLimit: { max: 12, timeWindow: '1 minute' } }, bodyLimit: 450000 }, async (request, reply) => {
    const owner = await authorize(request);
    // Validate membership before spending CPU decoding a supplied image.
    await change(owner, 'authorize', {});
    const result = await change(owner, 'submit', await samplePayload(request.body || {}));
    return reply.header('Cache-Control', 'no-store').send(result);
  });
  app.post(API + '/:id/withdraw', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const owner = await authorize(request);
    if (!UUID_PATTERN.test(request.params.id)) throw invalidSample();
    const result = await change(owner, 'withdraw', { id: request.params.id });
    return reply.header('Cache-Control', 'no-store').send(result);
  });
}

module.exports = { AI_SAMPLE_TASKS, registerAiSampleRoutes };
