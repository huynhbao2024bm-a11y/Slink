'use strict';

const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { providerUrl } = require('./safe-url');

const ALLOWED_CREDENTIAL_KEYS = [
  'GHN_TOKEN',
  'GHN_SHOP_ID',
  'GHN_SANDBOX',
  'GHN_WEBHOOK_SECRET',
  'GHTK_TOKEN',
  'VTP_TOKEN',
  'SEPAY_WEBHOOK_TOKEN',
  'CASSO_SECURE_TOKEN',
  'PAYOS_CLIENT_ID',
  'PAYOS_API_KEY',
  'PAYOS_CHECKSUM_KEY',
  'MOMO_PARTNER_CODE',
  'MOMO_ACCESS_KEY',
  'MOMO_SECRET_KEY',
  'MOMO_ENDPOINT',
  'VNPAY_TMN_CODE',
  'VNPAY_HASH_SECRET',
  'MISA_EINVOICE_URL',
  'MISA_APP_ID',
  'MISA_SECRET',
  'VIETTEL_EINVOICE_URL',
  'VIETTEL_EINVOICE_USER',
  'VIETTEL_EINVOICE_PASS',
];

const ALLOWED_KEY_SET = new Set(ALLOWED_CREDENTIAL_KEYS);
const PROVIDER_GROUPS = [
  ['GHN_TOKEN','GHN_SHOP_ID','GHN_WEBHOOK_SECRET','GHN_ENDPOINT','GHN_API_URL','GHN_SANDBOX'],
  ['GHTK_TOKEN','GHTK_ENDPOINT','GHTK_API_URL'],
  ['VTP_TOKEN','VTP_ENDPOINT','VTP_API_URL','VTP_GROUPADDRESS_ID','VTP_CUS_ID'],
  ['SEPAY_WEBHOOK_TOKEN'], ['CASSO_SECURE_TOKEN'],
  ['PAYOS_CLIENT_ID','PAYOS_API_KEY','PAYOS_CHECKSUM_KEY'],
  ['MOMO_PARTNER_CODE','MOMO_ACCESS_KEY','MOMO_SECRET_KEY','MOMO_ENDPOINT','MOMO_API_URL'],
  ['VNPAY_TMN_CODE','VNPAY_HASH_SECRET','VNPAY_ENDPOINT','VNPAY_API_URL'],
  ['MISA_EINVOICE_URL','MISA_APP_ID','MISA_SECRET'],
  ['VIETTEL_EINVOICE_URL','VIETTEL_EINVOICE_USER','VIETTEL_EINVOICE_PASS'],
];

function integrationKey(env, id) {
  const activeId = env.INTEGRATION_ENCRYPTION_KEY_ID || 'primary';
  const seed = id === 'legacy'
    ? env.INTEGRATION_LEGACY_ENCRYPTION_KEY || env.INTEGRATION_ENCRYPTION_KEY
    : id === activeId ? env.INTEGRATION_ENCRYPTION_KEY
      : id === env.INTEGRATION_PREVIOUS_ENCRYPTION_KEY_ID ? env.INTEGRATION_PREVIOUS_ENCRYPTION_KEY : null;
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(activeId) || activeId === 'legacy') {
    throw new Error('INTEGRATION_ENCRYPTION_KEY_ID không hợp lệ.');
  }
  if (env.NODE_ENV === 'production' && (!seed || (id !== 'legacy' && String(seed).length < 32))) {
    throw new Error('Production requires INTEGRATION_ENCRYPTION_KEY (at least 32 characters) for store secret encryption.');
  }
  if (!seed && id !== 'legacy' && id !== activeId) throw new Error('Không có khóa tích hợp cho phiên bản này.');
  return createHash('sha256').update(String(seed || 'slink-local-dev-integration-key'), 'utf8').digest();
}

function decryptStoreCredentials(encoded, env = process.env) {
  const raw = String(encoded || '').trim();
  if (!raw) return {};
  const [version, ...fields] = raw.split(':');
  if (!((version === 'v1' && fields.length === 3) || (version === 'v2' && fields.length === 4))) {
    throw new Error('Dữ liệu khóa tích hợp cửa hàng không nguyên vẹn.');
  }
  try {
    const id = version === 'v2' ? fields.shift() : 'legacy';
    if (version === 'v2' && (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || id === 'legacy')) throw new Error('Phiên bản khóa tích hợp không hợp lệ.');
    const [iv, tag, ciphertext] = fields.map(value => Buffer.from(value, 'base64'));
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Dữ liệu khóa tích hợp cửa hàng không nguyên vẹn.');
    const decipher = createDecipheriv('aes-256-gcm', integrationKey(env, id), iv);
    if (version === 'v2') decipher.setAAD(Buffer.from(`slink:integration:v2:${id}`));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Nội dung khóa tích hợp cửa hàng không hợp lệ.');
    }
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (ALLOWED_KEY_SET.has(k) && typeof v === 'string' && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch (err) {
    throw new Error(err?.message?.includes('khóa tích hợp') ? err.message : 'Không giải mã được khóa tích hợp cửa hàng (kiểm tra INTEGRATION_ENCRYPTION_KEY).');
  }
}

function isCurrentCredentialVersion(encoded, env = process.env) {
  return String(encoded || '').startsWith('v2:' + (env.INTEGRATION_ENCRYPTION_KEY_ID || 'primary') + ':');
}

function encryptStoreCredentials(creds, env = process.env) {
  const clean = {};
  for (const [k, v] of Object.entries(creds || {})) {
    if (ALLOWED_KEY_SET.has(k) && typeof v === 'string' && v.trim()) {
      clean[k] = v.trim();
    }
  }
  if (!Object.keys(clean).length) return '';
  const iv = randomBytes(12);
  const id = env.INTEGRATION_ENCRYPTION_KEY_ID || 'primary';
  const cipher = createCipheriv('aes-256-gcm', integrationKey(env, id), iv);
  cipher.setAAD(Buffer.from(`slink:integration:v2:${id}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(clean), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2:${id}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

function mergeCredentialUpdates(existingCreds, incomingCreds, clearKeys = []) {
  const next = { ...(existingCreds || {}) };
  const changedKeys = [];
  if (Array.isArray(clearKeys)) {
    for (const key of clearKeys) {
      if (ALLOWED_KEY_SET.has(key) && Object.prototype.hasOwnProperty.call(next, key)) {
        delete next[key];
        changedKeys.push(key);
      }
    }
  }
  if (incomingCreds && typeof incomingCreds === 'object' && !Array.isArray(incomingCreds)) {
    for (const [key, val] of Object.entries(incomingCreds)) {
      if (!ALLOWED_KEY_SET.has(key)) continue;
      if (typeof val !== 'string') continue;
      const trimmed = val.trim();
      if (!trimmed) continue;
      if (trimmed.length > 512) {
        throw new Error(`Giá trị cấu hình ${key} quá dài (tối đa 512 ký tự).`);
      }
      if (key === 'GHN_SHOP_ID' && !/^\d{1,12}$/.test(trimmed)) {
        throw new Error('Shop ID GHN phải là số nguyên do GHN cấp.');
      }
      if (key === 'GHN_SANDBOX' && !/^(true|false)$/.test(trimmed)) {
        throw new Error('Môi trường GHN chỉ nhận true (staging) hoặc false (production).');
      }
      if (/_URL$|_ENDPOINT$/.test(key)) {
        providerUrl(trimmed, key);
      }
      next[key] = trimmed;
      if (!changedKeys.includes(key)) changedKeys.push(key);
    }
  }
  return { next, changedKeys };
}

function maskValue(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= 4) return '••••';
  return `••••${s.slice(-4)}`;
}

function buildStoreEnv(baseEnv, storeRow, storeId = storeRow?.id) {
  const storeCreds = decryptStoreCredentials(storeRow?.integration_secrets_enc, baseEnv);
  const sharedMode = String(baseEnv?.ALLOW_SHARED_HOST_INTEGRATIONS || '').toLowerCase() === 'true';
  const safeBase = { ...(baseEnv || {}) };
  const sharedStore = sharedMode && (baseEnv.NODE_ENV === 'test'
    || (Boolean(storeId) && baseEnv.SHARED_HOST_INTEGRATION_STORE_ID === storeId));
  for (const group of PROVIDER_GROUPS) {
    if (sharedStore && group.every(key => !Object.hasOwn(storeCreds, key))) continue;
    for (const key of group) delete safeBase[key];
  }
  return { ...safeBase, ...storeCreds };
}

function summarizeCredentialStatus(storeEnv) {
  const out = {};
  for (const key of ALLOWED_CREDENTIAL_KEYS) {
    const val = typeof storeEnv?.[key] === 'string' ? storeEnv[key].trim() : '';
    out[key] = {
      set: Boolean(val),
      // The environment is a public flag. Keep older clients that inspect
      // "masked" from confusing a four-character value with a hidden secret.
      masked: key === 'GHN_SANDBOX' ? val : val ? maskValue(val) : '',
      ...(key === 'GHN_SANDBOX' ? { sandbox: val === 'true' ? true : val === 'false' ? false : null } : {}),
    };
  }
  return out;
}

module.exports = {
  ALLOWED_CREDENTIAL_KEYS,
  buildStoreEnv,
  decryptStoreCredentials,
  encryptStoreCredentials,
  isCurrentCredentialVersion,
  mergeCredentialUpdates,
  summarizeCredentialStatus,
};
