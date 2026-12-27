'use strict';

const { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { renderQrSvg } = require('../client/shared/vietqr-tools');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function encodeBase32(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(input) {
  const clean = String(input || '').toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid Base32 TOTP secret');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpSecret() {
  return encodeBase32(randomBytes(20));
}

function computeTotp(secretBase32, step) {
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

function verifyTotp(secretBase32, code, { window = 1, nowMs = Date.now(), minStep = null } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    return { valid: false, step: null };
  }
  const currentStep = Math.floor(nowMs / 30_000);
  const candidateBuf = Buffer.from(code, 'utf8');
  for (let delta = -window; delta <= window; delta += 1) {
    const step = currentStep + delta;
    if (minStep !== null && step <= minStep) continue;
    const expected = computeTotp(secretBase32, step);
    if (timingSafeEqual(candidateBuf, Buffer.from(expected, 'utf8'))) {
      return { valid: true, step };
    }
  }
  return { valid: false, step: null };
}

function deriveCipherKey(masterSecret) {
  if (typeof masterSecret !== 'string' || masterSecret.length < 32) {
    throw new Error('SLINK_ADMIN_OTP_SECRET (>= 32 chars) is required for TOTP encryption.');
  }
  return createHash('sha256').update('slink-totp-key-v1:').update(masterSecret).digest();
}

function encryptTotpSecret(secretBase32, masterSecret) {
  const key = deriveCipherKey(masterSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join(':');
}

function decryptTotpSecret(payload, masterSecret) {
  const parts = String(payload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Invalid encrypted TOTP format.');
  const [, ivB64, tagB64, dataB64] = parts;
  const key = deriveCipherKey(masterSecret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
}

function buildTotpUri({ issuer = 'Slink Admin', accountName, secret }) {
  const label = `${issuer}:${accountName}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${params.toString()}`;
}

function renderTotpQrSvg(uri) {
  return renderQrSvg(uri, { label: 'Mã QR Google Authenticator', quiet: 3, modulePx: 4 });
}

function generateSuperAdminPassword() {
  return randomBytes(48).toString('base64url');
}

module.exports = {
  generateTotpSecret,
  computeTotp,
  verifyTotp,
  encryptTotpSecret,
  decryptTotpSecret,
  buildTotpUri,
  renderTotpQrSvg,
  generateSuperAdminPassword,
};
