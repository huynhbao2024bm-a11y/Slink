'use strict';
const MarkdownIt = require('markdown-it');
const { ApiError } = require('./auth');
const { assertSafeOutboundUrl } = require('./providers/safe-url');

const DOCUMENTS = new Map([
  ['terms','Điều khoản sử dụng'], ['privacy','Chính sách bảo vệ dữ liệu cá nhân'],
  ['payment-policy','Thanh toán, gia hạn và hoàn tiền'], ['service-policy','Chính sách cung cấp dịch vụ'],
  ['dpa','Thỏa thuận xử lý dữ liệu (DPA)'],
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

const PRO_FEATURES = ['Bán hàng và quản lý đơn', 'Theo dõi tồn kho, nhập hàng', 'Sổ thu chi và công nợ', 'Báo cáo bán hàng'];
const BUSINESS_FEATURES = ['Các công cụ của Pro', 'Quản lý nhiều kho', 'Điều chuyển và kiểm kê hàng', 'Phân quyền theo công việc'];
const DEFAULT_PRICING_PLANS = [
    ['pro', 'Pro', 99000, 990000, 'Cho cửa hàng bán lẻ.', PRO_FEATURES],
    ['business', 'Business', 179000, 1779000, 'Cho đội ngũ quản lý nhiều kho.', BUSINESS_FEATURES],
  ].flatMap(([tier, label, price, annual, description, features]) =>
    [1, 12].map(months => {
      const billingCycle = months === 1 ? 'monthly' : 'yearly';
      return {
        code: `${tier}_${billingCycle}`, tier, billingCycle, months, name: label,
        priceVnd: price * months, promoVnd: months === 1 ? null : annual,
        description, features, hidden: false, badge: '', savingsLabel: '',
      };
    }));

const DEFAULT_CONFIG_ENTRIES = {
  flags: { orderAi: true, purchaseAi: true, channelAi: true, trainingSamples: false },
  'feature-flags': {
    ai_voice_order: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Lên đơn nhanh bằng giọng nói / văn bản' },
    ai_invoice_scan: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Đọc ảnh hóa đơn nhập hàng bằng AI' },
    ai_channel_order: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Điền đơn kênh sàn TMĐT bằng AI' },
    auto_tax_report: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['trial', 'pro'], allowedStoreIds: [], description: 'Xuất sổ sách kế toán TT152/2025' },
    offline_pos_sync: { enabled: true, killSwitch: false, rolloutPercent: 100, allowedPlans: ['free', 'trial', 'pro'], allowedStoreIds: [], description: 'Bán hàng ngoại tuyến & đồng bộ hàng đợi' },
    e_invoice_beta: { enabled: false, killSwitch: false, rolloutPercent: 0, allowedPlans: ['pro', 'business'], allowedStoreIds: [], description: 'Kết nối phát hành hóa đơn điện tử' },
  },
  vietqr: {
    enabled: false,
    bankBin: '',
    bankName: '',
    accountNo: '',
    accountName: '',
    transferPrefix: 'SLK',
    note: 'Chuyển khoản đúng nội dung rồi bấm "Tôi đã chuyển khoản" để Admin kích hoạt.',
  },
  'cms-home': {
    heroTitle: 'Quản lý bán hàng nhanh gọn, chính xác từng đồng',
    heroSubtitle: 'Bán hàng tại quầy (POS), tồn kho đa chi nhánh, biến thể màu/size, công nợ khách hàng và sổ quỹ số nguyên VND.',
    heroCtaPrimary: 'Dùng thử miễn phí 14 ngày',
    heroCtaSecondary: 'Xem bảng giá',
    noticeText: '',
    apkDownloadUrl: '/download/android',
    apkVersion: '0.10.0',
    faqs: [
      { q: 'Slink có dùng được khi mất mạng không?', a: 'Có. POS lưu đơn ngoại tuyến vào IndexedDB và tự đồng bộ lên máy chủ ngay khi có mạng.' },
      { q: 'Dữ liệu tiền tệ có bị làm tròn sai số không?', a: 'Không. Toàn bộ số tiền được lưu và tính toán bằng số nguyên VND (BigInt).' },
      { q: 'Có xuất được sổ sách cho hộ kinh doanh không?', a: 'Có. Slink hỗ trợ xuất báo cáo doanh thu, thu chi và sổ sách theo chuẩn Thông tư 152.' },
    ],
    onboardingChecklist: [
      { key: 'add_product', label: 'Thêm sản phẩm đầu tiên', description: 'Tạo hoặc nhập nhanh danh sách hàng hóa kèm giá vốn/giá bán.' },
      { key: 'first_sale', label: 'Tạo đơn bán hàng thử', description: 'Mở quầy POS, chọn sản phẩm và hoàn tất một đơn thu tiền.' },
      { key: 'setup_vietqr', label: 'Khai báo tài khoản VietQR', description: 'Cấu hình ngân hàng nhận tiền để hiển thị mã QR ngay khi thanh toán.' },
    ],
  },
  guides: {
    title: 'Trung tâm Hướng dẫn Sử dụng Slink',
    subtitle: 'Tài liệu thao tác thực tế cho chủ cửa hàng, thu ngân, thủ kho và kế toán.',
    categories: [
      {
        id: 'pos',
        name: 'Bán hàng POS & In bill',
        articles: [
          { id: 'pos-quick', title: 'Bán hàng tại quầy & phím tắt F1-F9', summary: 'Tìm hàng nhanh, áp dụng giảm giá, chọn khách hàng và thanh toán tiền mặt/VietQR.', body: 'Nhấn F1 để tìm sản phẩm theo tên hoặc mã vạch, F2 mở thanh toán, F4 chuyển chế độ giao hàng, F9 hoàn tất đơn.', shortcut: 'F1 / F2 / F9' },
          { id: 'pos-print', title: 'Kết nối máy in nhiệt Bluetooth 58mm/80mm', summary: 'In hóa đơn trực tiếp từ trình duyệt hoặc ứng dụng Android.', body: 'Vào Cài đặt -> Phần cứng in để chọn khổ giấy 58mm hoặc 80mm và in thử biên nhận.' },
        ],
      },
      {
        id: 'inventory',
        name: 'Kho đa chi nhánh & Nhập hàng',
        articles: [
          { id: 'inv-receive', title: 'Nhập hàng từ ảnh hóa đơn (AI)', summary: 'Chụp ảnh hóa đơn giấy để tự điền mặt hàng, số lượng và giá nhập.', body: 'Trong mục Nhập hàng, chọn Đọc ảnh hóa đơn, kiểm tra lại đơn giá từng dòng trước khi lưu.' },
          { id: 'inv-transfer', title: 'Điều chuyển & Kiểm kê kho', summary: 'Luân chuyển hàng giữa các chi nhánh và chốt tồn kho theo phiên.', body: 'Tạo phiếu chuyển kho ở trạng thái Đang đi, kho nhận kiểm đếm thực tế và bấm Nhận hàng.' },
        ],
      },
      {
        id: 'finance',
        name: 'Sổ quỹ, Công nợ & Kế toán TT152',
        articles: [
          { id: 'fin-cashbook', title: 'Mở/Đóng ca két & Thu chi tiền mặt', summary: 'Đối chiếu tiền đầu ca, tiền thu bán hàng và chênh lệch cuối ca.', body: 'Thu ngân mở ca trước khi bán và đếm tiền thực tế khi đóng ca để hệ thống ghi nhận chênh lệch minh bạch.' },
          { id: 'fin-tt152', title: 'Xuất sổ sách doanh thu & thuế', summary: 'Tải bảng kê doanh thu, chi phí và báo cáo theo Thông tư 152.', body: 'Vào Báo cáo -> Chọn kỳ kế toán và xuất file Excel/CSV phục vụ kê khai thuế.' },
        ],
      },
    ],
  },
  'tax-rules': {
    rules: [
      { code: 'RETAIL_GOODS', name: 'Phân phối, cung cấp hàng hóa (Bán lẻ)', circularRef: 'TT 40/2021 & TT 152', industry: 'retail', vatRatePct: '1.0', pitRatePct: '0.5', revenueThresholdVnd: 100000000, effectiveFrom: '2026-01-01', note: 'Áp dụng cho cửa hàng tạp hóa, thời trang, mỹ phẩm.' },
      { code: 'FNB_SERVICE', name: 'Dịch vụ ăn uống, cafe, lưu trú', circularRef: 'TT 40/2021 & TT 152', industry: 'fnb', vatRatePct: '3.0', pitRatePct: '1.5', revenueThresholdVnd: 100000000, effectiveFrom: '2026-01-01', note: 'Áp dụng cho quán cafe, trà sữa, nhà hàng.' },
    ],
    reportHeaderNote: 'Số liệu trích xuất từ hệ thống Slink POS — đơn vị tiền tệ VND nguyên.',
    eInvoiceHub: [
      { provider: 'misa', label: 'MISA meInvoice', endpoint: '', enabled: false },
      { provider: 'viettel', label: 'Viettel S-Invoice', endpoint: '', enabled: false },
    ],
  },
  'remote-config': {
    maxImageUploadMb: 5,
    defaultTrialDays: 14,
    sessionIdleMinutes: 30,
    loginMaxAttempts: 5,
    pwaVersionNote: 'Bản ổn định Production',
  },
  'ai-sik': {
    enabled: true,
    provider: 'gemini',
    model: 'gemini-3-flash-preview',
    fallbackModel: 'gemini-2.5-flash',
    openaiBaseUrl: '',
    openaiModel: '',
    prompt: '',
    maxTokens: 1536,
    temperature: 0.2,
    circuitBreakerDailyLimit: 1500,
    circuitBreakerSpikeFactor: 3,
    circuitBreakerMinBaseline: 20,
    circuitBreakerManualOpen: false,
  },
};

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
    if (raw.startsWith('/')) return raw;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' && !urlHasCreds(parsed) &&
          (!host || parsed.hostname === host || parsed.hostname.endsWith('.' + host))) return parsed.href;
    } catch {}
    return invalid();
  };
  const urlHasCreds = parsed => Boolean(parsed.username || parsed.password);
  const strictOutboundUrl = (value, label) => {
    const raw = string(value, 1000);
    if (!raw) return '';
    if (raw.startsWith('/')) return invalid();
    try {
      return assertSafeOutboundUrl(raw, { allowLocalInTest: false, label }).href;
    } catch {
      return invalid();
    }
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
  if (key === 'flags') return {
    ...Object.fromEntries(FEATURES.map(name => [name, boolean(input[name])])),
    trainingSamples: boolean(input.trainingSamples ?? false),
  };
  if (key === 'feature-flags') {
    const out = {};
    for (const [fk, fv] of Object.entries(input)) {
      if (!/^[a-z0-9_]{2,64}$/.test(fk) || !fv || typeof fv !== 'object') return invalid();
      const plans = fv.allowedPlans ?? ['free','trial','pro','business'];
      if (!Array.isArray(plans) || plans.some(p => !['free','trial','pro','business'].includes(p))) return invalid();
      if (fv.allowedStoreIds != null && !Array.isArray(fv.allowedStoreIds)) return invalid();
      const stores = [...new Set((fv.allowedStoreIds || []).map(s => string(s,64).toLowerCase()))];
      if (stores.length > 200 || stores.some(id => !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id))) return invalid();
      out[fk] = {
        enabled: boolean(fv.enabled),
        killSwitch: boolean(fv.killSwitch ?? false),
        rolloutPercent: integer(fv.rolloutPercent ?? 100, 0, 100),
        allowedPlans: [...new Set(plans)],
        ...(fv.explicitPlans === true ? { explicitPlans:true } : {}),
        allowedStoreIds: stores,
        description: string(fv.description || '', 240),
      };
    }
    return out;
  }
  if (key === 'vietqr') {
    return {
      enabled: boolean(input.enabled),
      bankBin: string(input.bankBin || '', 16),
      bankName: string(input.bankName || '', 120),
      accountNo: string(input.accountNo || '', 40),
      accountName: string(input.accountName || '', 120),
      transferPrefix: string(input.transferPrefix || 'SLK', 16) || 'SLK',
      note: string(input.note || '', 300),
    };
  }
  if (key === 'cms-home') {
    const faqs = Array.isArray(input.faqs) ? input.faqs.slice(0, 30).map(f => ({ q: string(f?.q || '', 300), a: string(f?.a || '', 2000) })).filter(f => f.q && f.a) : [];
    const checklist = Array.isArray(input.onboardingChecklist) ? input.onboardingChecklist.slice(0, 20).map(c => ({ key: string(c?.key || '', 64), label: string(c?.label || '', 160), description: string(c?.description || '', 400) })).filter(c => c.key && c.label) : [];
    return {
      heroTitle: string(input.heroTitle || '', 240),
      heroSubtitle: string(input.heroSubtitle || '', 600),
      heroCtaPrimary: string(input.heroCtaPrimary || '', 120),
      heroCtaSecondary: string(input.heroCtaSecondary || '', 120),
      noticeText: string(input.noticeText || '', 400),
      apkDownloadUrl: url(input.apkDownloadUrl || '/download/android'),
      apkVersion: string(input.apkVersion || '', 40),
      faqs,
      onboardingChecklist: checklist,
    };
  }
  if (key === 'guides') {
    const categories = Array.isArray(input.categories) ? input.categories.slice(0, 20).map(cat => ({
      id: string(cat?.id || '', 64),
      name: string(cat?.name || '', 120),
      articles: Array.isArray(cat?.articles) ? cat.articles.slice(0, 40).map(a => ({
        id: string(a?.id || '', 64),
        title: string(a?.title || '', 200),
        summary: string(a?.summary || '', 400),
        body: string(a?.body || '', 8000),
        shortcut: string(a?.shortcut || '', 80),
      })).filter(a => a.id && a.title) : [],
    })).filter(c => c.id && c.name) : [];
    return { title: string(input.title || '', 160), subtitle: string(input.subtitle || '', 400), categories };
  }
  if (key === 'tax-rules') {
    const rules = Array.isArray(input.rules) ? input.rules.slice(0, 50).map(r => ({
      code: string(r?.code || '', 64),
      name: string(r?.name || '', 200),
      circularRef: string(r?.circularRef || '', 120),
      industry: string(r?.industry || 'retail', 64),
      vatRatePct: string(String(r?.vatRatePct ?? '0'), 16),
      pitRatePct: string(String(r?.pitRatePct ?? '0'), 16),
      revenueThresholdVnd: integer(Number(r?.revenueThresholdVnd ?? 100000000), 0, 100000000000),
      effectiveFrom: string(r?.effectiveFrom || '', 40),
      note: string(r?.note || '', 400),
    })).filter(r => r.code && r.name) : [];
    if (!Array.isArray(input.rules) || rules.length !== input.rules.length ||
        new Set(rules.map(r => r.code.toLowerCase())).size !== rules.length) return invalid();
    for (const rule of rules) {
      for (const key of ['vatRatePct','pitRatePct']) {
        const rate = rule[key].replace(',', '.');
        if (!/^\d{1,3}(?:\.\d{1,4})?$/.test(rate) || Number(rate) > 100) return invalid();
        rule[key] = rate;
      }
      const date = new Date(rule.effectiveFrom);
      if (rule.effectiveFrom && (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== rule.effectiveFrom)) return invalid();
    }
    const eInvoiceHub = Array.isArray(input.eInvoiceHub) ? input.eInvoiceHub.slice(0, 20).map(h => ({
      provider: string(h?.provider || '', 64),
      label: string(h?.label || '', 120),
      endpoint: strictOutboundUrl(h?.endpoint || '', 'eInvoiceHub'),
      enabled: boolean(Boolean(h?.enabled)),
    })).filter(h => h.provider) : [];
    return { rules, reportHeaderNote: string(input.reportHeaderNote || '', 400), eInvoiceHub };
  }
  if (key === 'remote-config') {
    return {
      maxImageUploadMb: integer(input.maxImageUploadMb ?? 5, 1, 25),
      defaultTrialDays: integer(input.defaultTrialDays ?? 14, 0, 365),
      sessionIdleMinutes: integer(input.sessionIdleMinutes ?? 30, 5, 1440),
      loginMaxAttempts: integer(input.loginMaxAttempts ?? 5, 3, 20),
      pwaVersionNote: string(input.pwaVersionNote || '', 200),
    };
  }
  if (key === 'referral') return { shops: integer(input.shops,1,100), percent: integer(input.percent,1,99), months: integer(input.months,1,12) };
  if (key === 'pricing') {
    const rawPlans = Array.isArray(input.plans) && input.plans.length ? input.plans : invalid();
    const seen = new Set();
    if (rawPlans.length > 12) return invalid();
    const codes = new Set();
    const plans = rawPlans.map(plan => {
      const months = integer(plan?.months, 1, 60);
      const tier = plan?.tier == null || plan?.tier === '' ? 'pro' : string(String(plan.tier), 20).toLowerCase();
      if (!['pro', 'business'].includes(tier)) return invalid();
      const dedupKey = `${tier}:${months}`;
      if (seen.has(dedupKey)) return invalid();
      seen.add(dedupKey);
      const price = integer(plan.priceVnd, 1, 1000000000);
      const cycle = plan?.billingCycle == null || plan?.billingCycle === ''
        ? (months >= 12 ? 'yearly' : 'monthly')
        : string(String(plan.billingCycle), 20).toLowerCase();
      if (!['monthly', 'yearly'].includes(cycle)) return invalid();
      const rawCode = plan?.code == null || plan?.code === '' ? `${tier}_${months}m` : string(String(plan.code), 40).toLowerCase();
      if (!/^[a-z0-9_-]{2,40}$/.test(rawCode) || codes.has(rawCode) || plan.features?.length > 15) return invalid();
      codes.add(rawCode);
      return {
        code: rawCode,
        tier,
        billingCycle: cycle,
        months,
        name: string(plan.name || `${tier === 'business' ? 'Business' : 'Pro'} ${months} tháng`, 80),
        badge: string(plan.badge || '', 40),
        priceVnd: price,
        promoVnd: plan.promoVnd == null ? null : integer(plan.promoVnd, 1, price),
        savingsLabel: string(plan.savingsLabel || '', 80),
        description: string(plan.description || '', 500),
        features: Array.isArray(plan.features) ? plan.features.slice(0, 15).map(f => string(String(f), 160)).filter(Boolean) : [],
        hidden: boolean(plan.hidden ?? false),
      };
    });
    return { plans, trialDays: integer(input.trialDays, 0, 365),
      freeAllMode: boolean(input.freeAllMode ?? false),
      enforceAiQuota: boolean(input.enforceAiQuota),
      enforceAccountingExport: boolean(input.enforceAccountingExport ?? false),
      enforceDeviceSyncLimit: boolean(input.enforceDeviceSyncLimit ?? false),
      enforceGlobalAiKillSwitch: boolean(input.enforceGlobalAiKillSwitch ?? false),
      trialAi: integer(input.trialAi, 0, 10000), proAi: integer(input.proAi, 0, 100000),
      freeAi: integer(input.freeAi, 0, 10000),
      maxFreeDevices: input.maxFreeDevices == null ? 1 : integer(input.maxFreeDevices, 1, 100),
      maxProDevices: input.maxProDevices == null ? 10 : integer(input.maxProDevices, 1, 500),
      aiAnomalyCalls: input.aiAnomalyCalls == null ? 100 : integer(input.aiAnomalyCalls, 1, 100000),
      aiAnomalyCostVnd: input.aiAnomalyCostVnd == null ? 100000 : integer(input.aiAnomalyCostVnd, 1, 1000000000),
      globalAiDailyLimit: input.globalAiDailyLimit == null ? 1500 : integer(input.globalAiDailyLimit, 1, 1000000) };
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
  if (key === 'ai-sik') {
    const provider = string(input.provider || 'gemini', 40).toLowerCase();
    if (!['gemini', 'openai_compatible'].includes(provider)) return invalid();
    const modelId = value => {
      const name = string(value || '', 120);
      if (name && !/^[a-zA-Z0-9._:/-]+$/.test(name)) return invalid();
      return name;
    };
    return {
      enabled: boolean(input.enabled ?? true),
      provider,
      model: modelId(input.model || 'gemini-3-flash-preview'),
      fallbackModel: modelId(input.fallbackModel ?? input.fallback ?? ''),
      openaiBaseUrl: strictOutboundUrl(input.openaiBaseUrl || '', 'openaiBaseUrl'),
      openaiModel: modelId(input.openaiModel || ''),
      prompt: string(input.prompt || '', 8000),
      maxTokens: integer(input.maxTokens ?? 1536, 256, 8192),
      temperature: input.temperature == null ? 0.2 : typeof input.temperature === 'number' && input.temperature >= 0 && input.temperature <= 2 ? input.temperature : invalid(),
      circuitBreakerDailyLimit: integer(input.circuitBreakerDailyLimit ?? 1500, 10, 1000000),
      circuitBreakerSpikeFactor: integer(input.circuitBreakerSpikeFactor ?? 3, 2, 20),
      circuitBreakerMinBaseline: integer(input.circuitBreakerMinBaseline ?? 20, 5, 10000),
      circuitBreakerManualOpen: boolean(input.circuitBreakerManualOpen ?? false),
    };
  }
  return invalid();
}

function isFeatureEnabled(config, flagKey, { storeId = '', plan = 'free', storeOverrides = {} } = {}) {
  const ff = (config?.['feature-flags']?.value || DEFAULT_CONFIG_ENTRIES['feature-flags'])[flagKey];
  if (ff?.killSwitch) return false;
  if (storeOverrides && Object.hasOwn(storeOverrides, flagKey)) return storeOverrides[flagKey] === true;
  if (!ff) return true;
  if (!ff.enabled) return false;
  if (ff.priority === true || ff.allowedStoreIds?.includes(storeId)) return true;
  if (Array.isArray(ff.allowedPlans) && (ff.explicitPlans || ff.allowedPlans.length)) {
    const match = ff.allowedPlans.includes(plan) || (!ff.explicitPlans && plan === 'business' && ff.allowedPlans.includes('pro'));
    if (!match) return false;
  }
  const pct = Number(ff.rolloutPercent ?? 100);
  if (pct >= 100) return true;
  if (pct <= 0) return false;
  let hash = 0;
  for (let i = 0; i < storeId.length; i++) hash = ((hash * 31) + storeId.charCodeAt(i)) % 100;
  return hash < pct;
}

// Missing rules preserve prior access. Staff permissions, quotas and entitlements still apply.
async function readStoreFeatures(client, storeId) {
  const { rows } = await client.query('SELECT public.platform_store_feature_policy($1) AS policy', [storeId]);
  const { rules, overrides, plan } = rows[0].policy;
  const config = { 'feature-flags': { value: rules } };
  return Object.fromEntries(['ai_voice_order','ai_invoice_scan','ai_channel_order','auto_tax_report']
    .map(key => [key, isFeatureEnabled(config, key, { storeId, plan, storeOverrides: overrides })]));
}

function computeConfigRevision(config) {
  return Object.values(config || {}).reduce((sum, entry) => sum + Number(entry?.revision || 0), 0);
}

const PUBLIC_CONFIG_TTL_MS = 15_000;
const publicConfigCache = new WeakMap();

function clearPublicConfigCache(pool) {
  if (pool) publicConfigCache.delete(pool);
}

async function readPublicConfig(pool, scope = 'public') {
  if (!pool) return {};
  let scopeCache = publicConfigCache.get(pool);
  if (!scopeCache) {
    scopeCache = new Map();
    publicConfigCache.set(pool, scopeCache);
  }
  const now = Date.now();
  const cached = scopeCache.get(scope);
  if (cached && cached.expiresAt > now) return cached.value;
  const result = await pool.query('SELECT public.platform_public_config($1) AS value', [scope]);
  const value = result.rows[0]?.value || {};
  scopeCache.set(scope, { value, expiresAt: now + PUBLIC_CONFIG_TTL_MS });
  return value;
}

function publicBanner(config, now = new Date().toISOString()) {
  const banner = config.banner?.value;
  return banner?.enabled && (!banner.startsAt || banner.startsAt <= now) && (!banner.endsAt || now < banner.endsAt) ? banner.message : '';
}

// Read inside the write transaction. The public bootstrap cache may still hold an older price.
async function checkSubscriptionPlan(client, { planCode, tier, months }) {
  if (!planCode) return; // Legacy clients use tier + duration directly in the SQL function.
  const { rows } = await client.query("SELECT public.platform_public_config('public') AS value");
  const { plans } = sanitizePublicPricing(rows[0].value?.pricing?.value);
  const plan = plans.find(p => p.tier === tier && p.months === months);
  if (!plan || plan.code !== planCode) {
    throw new ApiError(409, 'subscription_plan_changed', 'Gói đã thay đổi. Hãy tải lại bảng giá.');
  }
}

function sanitizePublicPricing(pricing) {
  const src = pricing && typeof pricing === 'object' ? pricing : {};
  const plans = (Array.isArray(src.plans) ? src.plans : DEFAULT_PRICING_PLANS)
    .filter(p => !p.hidden)
    .map(p => ({ ...p, name: p.name || (p.tier === 'business' ? 'Business' : 'Pro'),
      tier: p.tier || 'pro', code: p.code || `${p.tier || 'pro'}_${p.months}m`,
      billingCycle: p.billingCycle || (p.months >= 12 ? 'yearly' : 'monthly') }));
  return {
    plans,
    trialDays: src.trialDays ?? 14,
    enforceAiQuota: Boolean(src.enforceAiQuota),
    enforceAccountingExport: Boolean(src.enforceAccountingExport),
    enforceDeviceSyncLimit: Boolean(src.enforceDeviceSyncLimit),
    trialAi: src.trialAi ?? 30,
    proAi: src.proAi ?? 200,
    freeAi: src.freeAi ?? 10,
    maxFreeDevices: src.maxFreeDevices ?? 1,
    maxProDevices: src.maxProDevices ?? 10,
  };
}

function sanitizePublicFeatureFlags(flags) {
  const src = flags && typeof flags === 'object' ? flags : DEFAULT_CONFIG_ENTRIES['feature-flags'];
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (v && typeof v === 'object') {
      out[k] = { enabled: Boolean(v.enabled && !v.killSwitch) };
    }
  }
  return out;
}

module.exports = {
  DOCUMENTS,
  DEFAULT_PRICING_PLANS,
  DEFAULT_CONFIG_ENTRIES,
  validateConfig,
  readPublicConfig,
  clearPublicConfigCache,
  publicBanner,
  sanitizePublicPricing,
  checkSubscriptionPlan,
  sanitizePublicFeatureFlags,
  renderPublishedPolicy,
  isFeatureEnabled,
  readStoreFeatures,
  computeConfigRevision,
};
