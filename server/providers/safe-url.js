'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const https = require('node:https');

const providerHosts = {
  MOMO_ENDPOINT: ['payment.momo.vn', 'test-payment.momo.vn'],
  VNPAY_ENDPOINT: ['pay.vnpay.vn', 'sandbox.vnpayment.vn'],
  MISA_EINVOICE_URL: ['api.meinvoice.vn', 'testapi.meinvoice.vn'],
  VIETTEL_EINVOICE_URL: ['api-vinvoice.viettel.vn'],
  GHN_ENDPOINT: ['online-gateway.ghn.vn', 'dev-online-gateway.ghn.vn'],
  GHTK_ENDPOINT: ['services.giaohangtietkiem.vn'],
  VTP_ENDPOINT: ['partner.viettelpost.vn'],
};

function isPrivateOrDisallowedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // Unspecified, RFC1918 10/8, Loopback 127/8
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16/12
  if (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(parts[2])))) return true;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && parts[2] === 100))) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a >= 224) return true; // Multicast & Reserved
  return false;
}

function isDisallowedIpv6(ip) {
  const normalized = String(ip || '').toLowerCase().split('%')[0];
  const [first, second] = normalized.split(':').map((part) => Number.parseInt(part, 16));
  return !Number.isInteger(first) || (first & 0xe000) !== 0x2000
    || first === 0x2002 || (first === 0x2001 && (!Number.isInteger(second) || second < 0x0200 || second === 0x0db8));
}

function assertSafeOutboundUrl(raw, { allowLocalInTest = false, label = 'URL' } = {}) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw new Error(`Địa chỉ ${label} không hợp lệ.`);
  }
  if (url.username || url.password) {
    throw new Error(`Địa chỉ ${label} không được chứa thông tin xác thực trong URL.`);
  }
  if (allowLocalInTest) {
    if (!['https:', 'http:'].includes(url.protocol)) {
      throw new Error(`Địa chỉ ${label} phải dùng http hoặc https.`);
    }
    return url;
  }
  if (url.protocol !== 'https:') {
    throw new Error(`Địa chỉ ${label} bắt buộc sử dụng HTTPS.`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) {
    throw new Error(`Địa chỉ ${label} thiếu tên máy chủ.`);
  }
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host === 'metadata'
    || host === 'metadata.google.internal'
    || host.endsWith('.internal')
    || host.endsWith('.local')
    || host.endsWith('.home.arpa')
    || /(^|\.)(nip\.io|sslip\.io|localtest\.me)$/i.test(host)
  ) {
    throw new Error(`Địa chỉ ${label} không được trỏ tới mạng nội bộ.`);
  }
  const ipVersion = net.isIP(host);
  if (ipVersion === 4 && isPrivateOrDisallowedIpv4(host)) {
    throw new Error(`Địa chỉ ${label} không được trỏ tới IP nội bộ hoặc riêng tư.`);
  }
  if (ipVersion === 6 && isDisallowedIpv6(host)) {
    throw new Error(`Địa chỉ ${label} không được trỏ tới IPv6 nội bộ hoặc riêng tư.`);
  }
  return url;
}

function providerUrl(raw, key, allowLocalInTest = false) {
  const url = assertSafeOutboundUrl(raw, { allowLocalInTest, label: key });
  if (!allowLocalInTest && (!providerHosts[key]?.includes(url.hostname) || url.port || url.hash)) {
    throw new Error(`Địa chỉ ${key} phải dùng máy chủ HTTPS chính thức của nhà cung cấp.`);
  }
  return url;
}

async function publicRecords(host) {
  const records = await dns.lookup(host, { all: true, order: 'verbatim' });
  if (!records.length || records.some(({ family, address }) =>
    family === 4 ? isPrivateOrDisallowedIpv4(address) : family !== 6 || isDisallowedIpv6(address))) {
    throw new Error('Tên miền phân giải tới địa chỉ mạng không được phép.');
  }
  return records;
}

async function requestProvider(raw, init, key, env) {
  const allowLocalInTest = env.NODE_ENV === 'test';
  const url = providerUrl(raw, key, allowLocalInTest);
  if (allowLocalInTest) return fetch(url, { ...init, redirect: 'error' });
  const signal = init.signal || AbortSignal.timeout(10000);
  signal.throwIfAborted();
  const records = await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    publicRecords(url.hostname).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: init.method,
      headers: init.body ? { ...init.headers, 'content-length': Buffer.byteLength(init.body) } : init.headers,
      signal,
      agent: false,
      servername: url.hostname,
      rejectUnauthorized: true,
      lookup(hostname, options, callback) {
        if (hostname !== url.hostname) return callback(new Error('Máy chủ kết nối không khớp.'));
        const eligible = options.family ? records.filter(({ family }) => family === options.family) : records;
        if (!eligible.length) return callback(new Error('Không tìm được địa chỉ IP phù hợp.'));
        return options.all ? callback(null, eligible) : callback(null, eligible[0].address, eligible[0].family);
      },
    }, (response) => {
      const status = response.statusCode;
      if (status >= 300 && status < 400) {
        response.destroy();
        reject(new Error('Nhà cung cấp chuyển hướng kết nối.'));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) response.destroy(new Error('Phản hồi nhà cung cấp quá lớn.'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        resolve({ status, ok: status >= 200 && status < 300,
          json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      });
    });
    request.on('error', reject);
    request.end(init.body);
  });
}

module.exports = { assertSafeOutboundUrl, providerUrl, publicRecords, requestProvider };
