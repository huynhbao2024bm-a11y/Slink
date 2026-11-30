'use strict';
const MarkdownIt = require('markdown-it');
const { ApiError } = require('./auth');

const DOCUMENTS = new Map([
  ['terms','Điều khoản sử dụng'], ['privacy','Chính sách bảo vệ thông tin cá nhân'],
  ['payment-policy','Thanh toán, gia hạn và hoàn tiền'], ['service-policy','Chính sách cung cấp dịch vụ'],
]);
const FEATURES = ['orderAi', 'purchaseAi', 'channelAi'];
const markdown = new MarkdownIt({ html:false,linkify:false,typographer:false,maxNesting:12 });
markdown.disable(['image']);
markdown.validateLink = value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
};

function renderPublishedPolicy(published) {
  if (published?.value?.format !== 'markdown') return undefined;
  return markdown.render(published.value.body);
}

const IDENTITY = ['legalName','registrationNumber','issuedOn','issuedBy','address','phone','email','fanpage','zalo','ministryUrl','ministryImage'];

function validateConfig(key, revision, input) {
  const invalid = () => { throw new ApiError(400, 'invalid_config', 'Kiểm tra lại các giá trị cấu hình.'); };
  const string = (value, limit) => typeof value === 'string' && value.length <= limit ? value.trim() : invalid();
  const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max ? value : invalid();
  const boolean = value => typeof value === 'boolean' ? value : invalid();
  const date = value => {
    if (!value) return null;
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return invalid();
    return new Date(value).toISOString();
  };
  const url = (value, host) => {
    const raw = string(value, 1000);
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
          (!host || parsed.hostname === host || parsed.hostname.endsWith('.' + host))) return parsed.href;
    } catch {}
    return invalid();
  };
  integer(revision, 0, 2147483646);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  if (DOCUMENTS.has(key)) {
    const body = string(input.body, 30000);
    if (!body || (input.format !== undefined && !['text','markdown'].includes(input.format))) return invalid();
    return input.format === 'markdown' ? { body,format:'markdown' } : { body };
  }
  if (key === 'identity') {
    const ministryImage = string(input.ministryImage || '', 90000);
    if (ministryImage && !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(ministryImage)) return invalid();
    return Object.fromEntries(IDENTITY.map(name => [name, name === 'ministryUrl' ? url(input[name] || '', 'online.gov.vn') :
      name === 'ministryImage' ? ministryImage : ['fanpage','zalo'].includes(name) ? url(input[name] || '') : string(input[name] || '', 400)]));
  }
  if (key === 'banner') {
    const value = { enabled: boolean(input.enabled), message: string(input.message, 240), startsAt: date(input.startsAt), endsAt: date(input.endsAt) };
    if ((value.enabled && !value.message) || (value.startsAt && value.endsAt && value.startsAt >= value.endsAt)) return invalid();
    return value;
  }
  if (key === 'maintenance') return { enabled: boolean(input.enabled), message: string(input.message, 240) };
  if (key === 'flags') return Object.fromEntries(FEATURES.map(name => [name, boolean(input[name])]));
  if (key === 'referral') return { shops: integer(input.shops,1,100), percent: integer(input.percent,1,99), months: integer(input.months,1,12) };
  if (key === 'pricing') {
    const plans = [1,6,12].map(months => {
      const plan = input.plans?.find(item => item?.months === months);
      if (!plan) return invalid();
      const price = integer(plan.priceVnd, 1, 1000000000);
      return { months, priceVnd: price, promoVnd: plan.promoVnd == null ? null : integer(plan.promoVnd, 1, price), description: string(plan.description || '', 500) };
    });
    return { plans, trialDays: integer(input.trialDays, 0, 365),
      enforceAiQuota: boolean(input.enforceAiQuota),
      enforceAccountingExport: boolean(input.enforceAccountingExport ?? false),
      trialAi: integer(input.trialAi, 0, 10000), proAi: integer(input.proAi, 0, 100000),
      freeAi: integer(input.freeAi, 0, 10000) };
  }
  if (['ai-order','ai-invoice','ai-voice'].includes(key)) {
    const model = value => {
      const name = string(value || '', 100);
      if (name && !/^gemini-[a-z0-9.-]+$/.test(name)) return invalid();
      return name;
    };
    return { enabled: boolean(input.enabled), prompt: string(input.prompt, 8000),
      model: model(input.model), fallback: model(input.fallback),
      maxTokens: integer(input.maxTokens, 256, 16384),
      temperature: input.temperature == null ? null : typeof input.temperature === 'number' && input.temperature >= 0 && input.temperature <= 2 ? input.temperature : invalid(),
      inputPerMillionVnd: input.inputPerMillionVnd == null ? null : integer(input.inputPerMillionVnd,0,1000000000),
      outputPerMillionVnd: input.outputPerMillionVnd == null ? null : integer(input.outputPerMillionVnd,0,1000000000) };
  }
  return invalid();
}

async function readPublicConfig(pool, scope = 'public') {
  if (!pool) return {};
  const result = await pool.query('SELECT public.platform_public_config($1) AS value', [scope]);
  return result.rows[0]?.value || {};
}

function publicBanner(config, now = new Date().toISOString()) {
  const banner = config.banner?.value;
  return banner?.enabled && (!banner.startsAt || banner.startsAt <= now) && (!banner.endsAt || now < banner.endsAt) ? banner.message : '';
}

module.exports = { DOCUMENTS, validateConfig, readPublicConfig, publicBanner, renderPublishedPolicy };
