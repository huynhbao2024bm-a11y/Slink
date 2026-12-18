const Fastify = require('fastify');
const { LogController } = Fastify;
const cookie = require('@fastify/cookie');
const helmet = require('@fastify/helmet');
const rateLimit = require('@fastify/rate-limit');
const staticFiles = require('@fastify/static');
const { existsSync, readFileSync } = require('node:fs');
const { createHash, timingSafeEqual } = require('node:crypto');
const { brotliCompressSync, constants: zlibConstants, gzipSync } = require('node:zlib');
const path = require('node:path');
const { ApiError, emailVerificationDisabled, registerAuthRoutes } = require('./auth');
const { isFirebaseFullyConfigured, loadServiceAccount } = require('./firebase-auth');
const { createPool } = require('./db');
const { databaseTransportOptions } = require('./database-transport');
const { registerProductRoutes } = require('./products');
const { registerSerialRoutes } = require('./serials');
const { registerProductImageRoutes } = require('./product-images');
const { registerAffiliateRoutes } = require('./affiliate');
const { assertRuntimeSchema } = require('./runtime-schema');
const { registerSalesRoutes } = require('./sales');
const { registerPromotionRoutes } = require('./promotions');
const { registerReturnRoutes } = require('./returns');
const { registerExchangeRoutes } = require('./exchanges');
const { registerOfflineConflictRoutes } = require('./offline-conflicts');
const { registerRecordRoutes } = require('./records');
const { registerStockRoutes } = require('./stock');
const { registerPaymentRoutes } = require('./payments');
const { registerPurchaseRoutes } = require('./purchases');
const { registerSupplierReturnRoutes } = require('./supplier-returns');
const { registerPurchaseOrderRoutes } = require('./purchase-orders');
const { registerFinanceRoutes } = require('./finance');
const { registerAnalyticsRoutes } = require('./analytics');
const { registerDashboardRoutes } = require('./dashboard');
const { registerStoreSettingsRoutes } = require('./settings');
const { registerExportRoutes } = require('./exports');
const { registerAccountingTt152Routes } = require('./accounting-tt152');
const { registerAiAssistantRoutes } = require('./ai-assistant');
const { registerSikRoutes } = require('./sik-agent');
const { registerStaffRoutes } = require('./staff');
const { registerCashRegisterRoutes } = require('./cash-register');
const { registerAuditRoutes } = require('./audit');
const { registerSecurityRoutes } = require('./security');
const { registerWarehouseRoutes } = require('./warehouses');
const { registerChannelMappingRoutes } = require('./channel-mappings');
const { registerChannelOrderRoutes } = require('./channel-orders');
const { registerIntegrationRoutes } = require('./integrations');
const { registerHrCrmRoutes } = require('./hr-crm');
const { registerWorkflowProfileRoutes } = require('./workflow-profile');
const { registerWholesaleRoutes } = require('./wholesale');
const { registerDiningRoutes } = require('./dining');
const { registerHousekeepingRoutes } = require('./lodging-housekeeping');
const { registerLodgingFolioRoutes } = require('./lodging-folio');
const { registerLodgingRoutes } = require('./lodging');
const { registerBatchRoutes, batchPostingErrors } = require('./batches');
const { registerShiftRoutes } = require('./shifts');
const { registerOpsExtensionsRoutes } = require('./ops-extensions');
const { registerOpsWave22Routes } = require('./ops-wave22');
const { registerPrivacyRoutes } = require('./platform-privacy');
const { registerAiSampleRoutes } = require('./platform-ai-samples');
const { registerSubscriptionRoutes } = require('./platform-subscriptions');
const { registerPlatformAdminRoutes } = require('./platform-admin');
const { registerControlPlaneRoutes } = require('./control-plane');
const { DOCUMENTS, readPublicConfig, publicBanner, renderPublishedPolicy } = require('./platform-config');
const { createAnomalyTracker } = require('./security-alerts');
const { buildConcatenatedCss, buildConcatenatedJs, rewriteHtmlWithBundles } = require('./asset-bundles');
const legalContent = require('../legal-content');

const APP_ROOT = path.resolve(__dirname, '..');
const ASSETS = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/verify', 'index.html'],
  ['/invite', 'index.html'],
  ['/google02950e16d4d7ed98.html', 'google02950e16d4d7ed98.html'],
  ['/assets/slink-showcase-web-pos.webp', 'assets/slink-showcase-web-pos.webp'],
  ['/assets/slink-showcase-web-dashboard.webp', 'assets/slink-showcase-web-dashboard.webp'],
  ['/assets/slink-showcase-mobile-pos.webp', 'assets/slink-showcase-mobile-pos.webp'],
  ['/assets/slink-og-cover.png', 'assets/slink-og-cover.png'],
  ['/favicon.ico', 'assets/slink-icon-192.png'],
  ['/assets/fonts/jetbrains-mono-cyrillic-e17cfd15fb96.woff2', 'assets/fonts/jetbrains-mono-cyrillic-e17cfd15fb96.woff2'],
  ['/assets/fonts/jetbrains-mono-cyrillic-ext-62213be8a78b.woff2', 'assets/fonts/jetbrains-mono-cyrillic-ext-62213be8a78b.woff2'],
  ['/assets/fonts/jetbrains-mono-greek-0a557721b1f8.woff2', 'assets/fonts/jetbrains-mono-greek-0a557721b1f8.woff2'],
  ['/assets/fonts/jetbrains-mono-latin-83c005d49d8a.woff2', 'assets/fonts/jetbrains-mono-latin-83c005d49d8a.woff2'],
  ['/assets/fonts/jetbrains-mono-latin-ext-db5ff4db83e5.woff2', 'assets/fonts/jetbrains-mono-latin-ext-db5ff4db83e5.woff2'],
  ['/assets/fonts/jetbrains-mono-vietnamese-c89b9cc0bc62.woff2', 'assets/fonts/jetbrains-mono-vietnamese-c89b9cc0bc62.woff2'],
  ['/assets/fonts/plus-jakarta-sans-cyrillic-ext-c46a510ab439.woff2', 'assets/fonts/plus-jakarta-sans-cyrillic-ext-c46a510ab439.woff2'],
  ['/assets/fonts/plus-jakarta-sans-latin-153fc85b7029.woff2', 'assets/fonts/plus-jakarta-sans-latin-153fc85b7029.woff2'],
  ['/assets/fonts/plus-jakarta-sans-latin-ext-38e3b8fd8045.woff2', 'assets/fonts/plus-jakarta-sans-latin-ext-38e3b8fd8045.woff2'],
  ['/assets/fonts/plus-jakarta-sans-vietnamese-b275d1258601.woff2', 'assets/fonts/plus-jakarta-sans-vietnamese-b275d1258601.woff2'],

  ['/styles.css', 'styles.css'],
  ['/workspace.css', 'workspace.css'],
  ['/assets/vendor/gsap.min.js', 'assets/vendor/gsap.min.js'],
  ['/app.js', 'app.js'],
  ['/offline-store.js', 'offline-store.js'],
  ['/offline-ledger.js', 'offline-ledger.js'],
  ['/purchase-units.js', 'purchase-units.js'],
  ['/money-inputs.js', 'money-inputs.js'],
  ['/offline-sync.js', 'offline-sync.js'],
  ['/offline-conflict-ui.js', 'offline-conflict-ui.js'],
  ['/supplier-returns-ui.js', 'supplier-returns-ui.js'],
  ['/barcode-tools.js', 'barcode-tools.js'],
  ['/banks-vn.js', 'banks-vn.js'],
  ['/vietqr-tools.js', 'vietqr-tools.js'],
  ['/escpos-printer.js', 'escpos-printer.js'],
  ['/integrations-ui.js', 'integrations-ui.js'],
  ['/finance-vouchers-ui.js', 'finance-vouchers-ui.js'],
  ['/firebase-auth-ui.js', 'firebase-auth-ui.js'],
  ['/legal-content.js', 'legal-content.js'],
  ['/sync-bus.js', 'sync-bus.js'],
  ['/pos-hardware.js', 'pos-hardware.js'],
  ['/receipt-image.js', 'receipt-image.js'],
  ['/client/core.js', 'client/core.js'],
  ['/client/charts.js', 'client/charts.js'],
  ['/client/landing.js', 'client/landing.js'],
  ['/client/shell.js', 'client/shell.js'],
  ['/client/dashboard.js', 'client/dashboard.js'],
  ['/client/pos.js', 'client/pos.js'],
  ['/client/products.js', 'client/products.js'],
  ['/client/orders.js', 'client/orders.js'],
  ['/client/inventory.js', 'client/inventory.js'],
  ['/client/image-compress.js', 'client/image-compress.js'],
  ['/client/sik-chat.js', 'client/sik-chat.js'],
  ['/client/customers.js', 'client/customers.js'],
  ['/client/finance.js', 'client/finance.js'],
  ['/client/reports.js', 'client/reports.js'],
  ['/client/staff.js', 'client/staff.js'],
  ['/client/settings.js', 'client/settings.js'],
  ['/client/lodging.js', 'client/lodging.js'],
  ['/client/lodging-folio.js', 'client/lodging-folio.js'],
  ['/client/dining.js', 'client/dining.js'],
  ['/client/wholesale.js', 'client/wholesale.js'],
  ['/client/workflow-profile.js', 'client/workflow-profile.js'],
  ['/client/actions.js', 'client/actions.js'],
  ['/register-sw.js', 'register-sw.js'],
  ['/guides.js', 'guides.js'],
  ['/manifest.webmanifest', 'manifest.webmanifest'],
  ['/sw.js', 'sw.js'],
  ['/assets/slink-icon.svg', 'assets/slink-icon.svg'],
  ['/assets/slink-icon-180.png', 'assets/slink-icon-180.png'],
  ['/assets/slink-icon-192.png', 'assets/slink-icon-192.png'],
  ['/assets/slink-icon-512.png', 'assets/slink-icon-512.png'],
  ['/assets/slink-icon-maskable-512.png', 'assets/slink-icon-maskable-512.png'],
]);

const APP_ASSET_VERSION = createHash('sha256').update(Array.from(new Set(ASSETS.values())).map(file => readFileSync(path.join(APP_ROOT, file))).map(content => createHash('sha256').update(content).digest('hex')).join('|')).digest('hex').slice(0, 20);

const LONG_LIVED_ASSETS = new Set([
  '/favicon.ico',
  '/assets/fonts/jetbrains-mono-cyrillic-e17cfd15fb96.woff2',
  '/assets/fonts/jetbrains-mono-cyrillic-ext-62213be8a78b.woff2',
  '/assets/fonts/jetbrains-mono-greek-0a557721b1f8.woff2',
  '/assets/fonts/jetbrains-mono-latin-83c005d49d8a.woff2',
  '/assets/fonts/jetbrains-mono-latin-ext-db5ff4db83e5.woff2',
  '/assets/fonts/jetbrains-mono-vietnamese-c89b9cc0bc62.woff2',
  '/assets/fonts/plus-jakarta-sans-cyrillic-ext-c46a510ab439.woff2',
  '/assets/fonts/plus-jakarta-sans-latin-153fc85b7029.woff2',
  '/assets/fonts/plus-jakarta-sans-latin-ext-38e3b8fd8045.woff2',
  '/assets/fonts/plus-jakarta-sans-vietnamese-b275d1258601.woff2',

  '/assets/slink-icon.svg',
  '/assets/slink-icon-180.png',
  '/assets/slink-icon-192.png',
  '/assets/slink-icon-512.png',
  '/assets/slink-icon-maskable-512.png',
  '/assets/slink-showcase-web-pos.webp',
  '/assets/slink-showcase-web-dashboard.webp',
  '/assets/slink-showcase-mobile-pos.webp',
  '/assets/slink-og-cover.png',
  '/assets/vendor/gsap.min.js',
]);

const TEXT_CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
]);

const STATIC_TEXT_CACHE = new Map();
function buildStaticTextEntry(rawInput, contentType) {
  const raw = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput, 'utf8');
  const etag = `W/"${createHash('sha256').update(raw).digest('hex').slice(0, 16)}"`;
  return {
    contentType,
    etag,
    raw,
    gzip: gzipSync(raw, { level: 6 }),
    br: brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } }),
  };
}

for (const fileName of new Set(ASSETS.values())) {
  if (fileName === 'sw.js') continue;
  const contentType = TEXT_CONTENT_TYPES.get(path.extname(fileName));
  if (!contentType) continue;
  STATIC_TEXT_CACHE.set(fileName, buildStaticTextEntry(readFileSync(path.join(APP_ROOT, fileName)), contentType));
}

const VIRTUAL_BUNDLES = new Map();
VIRTUAL_BUNDLES.set('/slink-app.css', buildStaticTextEntry(buildConcatenatedCss(APP_ROOT), 'text/css; charset=utf-8'));
VIRTUAL_BUNDLES.set('/slink-app.js', buildStaticTextEntry(buildConcatenatedJs(APP_ROOT), 'application/javascript; charset=utf-8'));

const DEFAULT_PUBLIC_ORIGIN = 'https://slink.com.vn';
const SITEMAP_HOME_LASTMOD = '2026-11-25';

function parseGoogleSiteVerification(env = {}) {
  const metaTokens = new Set();
  const fileNames = new Set();
  const inputs = [env.GOOGLE_SITE_VERIFICATION, env.GOOGLE_SITE_VERIFICATION_FILE]
    .filter((value) => typeof value === 'string' && value.trim())
    .join('\n');
  if (!inputs) return { metaTokens: [], fileNames: [] };

  let remainder = inputs.replace(/<meta\b[^>]*>/gi, (tag) => {
    const contentMatch = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (contentMatch && /^[A-Za-z0-9_-]{8,128}$/.test(contentMatch[1].trim())) {
      metaTokens.add(contentMatch[1].trim());
    }
    return ' ';
  });
  remainder = remainder.replace(/\bgoogle-site-verification\s*:\s*(google[A-Za-z0-9_-]{8,64}\.html)\b/gi, (_, file) => {
    fileNames.add(file);
    return ' ';
  });
  for (const part of remainder.split(/[\s,;]+/)) {
    const item = part.trim();
    if (!item) continue;
    if (/^google[A-Za-z0-9_-]{8,64}\.html$/i.test(item)) {
      fileNames.add(item);
    } else if (/^[A-Za-z0-9_-]{8,128}$/.test(item)) {
      metaTokens.add(item);
    }
  }
  return {
    metaTokens: Array.from(metaTokens),
    fileNames: Array.from(fileNames),
  };
}

function prepareIndexEntry(env = {}, metaTokens = []) {
  const baseEntry = STATIC_TEXT_CACHE.get('index.html');
  let html = rewriteHtmlWithBundles(baseEntry.raw.toString('utf8'), 'v', APP_ASSET_VERSION);
  let originOverride = '';
  if (env.PUBLIC_ORIGIN) {
    try {
      const parsed = new URL(env.PUBLIC_ORIGIN);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        originOverride = parsed.origin;
      }
    } catch {
      // Fallback to default canonical origin when PUBLIC_ORIGIN is unset or invalid.
    }
  }
  if (originOverride && originOverride !== DEFAULT_PUBLIC_ORIGIN) {
    html = html.split(DEFAULT_PUBLIC_ORIGIN).join(originOverride);
  }
  if (metaTokens.length > 0) {
    const tags = metaTokens
      .map((token) => `    <meta name="google-site-verification" content="${token}" />`)
      .join('\n');
    html = html.replace('  </head>', `${tags}\n  </head>`);
  }
  return html === baseEntry.raw.toString('utf8')
    ? baseEntry
    : buildStaticTextEntry(html, baseEntry.contentType);
}

function isFrontendPath(pathName, verificationFiles = null) {
  return ASSETS.has(pathName)
    || VIRTUAL_BUNDLES.has(pathName)
    || pathName === '/robots.txt'
    || pathName === '/sitemap.xml'
    || pathName.startsWith('/legal/')
    || Boolean(verificationFiles && pathName.length > 1 && verificationFiles.has(pathName.slice(1)));
}

function resolvePublicOrigin(request, env) {
  if (env.PUBLIC_ORIGIN) {
    try {
      return new URL(env.PUBLIC_ORIGIN).origin;
    } catch {
      // Fallback to request host when running locally with invalid or unset PUBLIC_ORIGIN.
    }
  }
  const host = typeof request.headers.host === 'string' && /^[a-z0-9.:-]+$/i.test(request.headers.host)
    ? request.headers.host
    : 'slink.com.vn';
  return `${request.protocol === 'https' ? 'https' : 'http'}://${host}`;
}

function sendLatestAndroidApkRedirect(reply) {
  reply.header('cache-control', 'no-store, no-cache, must-revalidate, max-age=0');
  reply.header('pragma', 'no-cache');
  reply.header('x-robots-tag', 'noindex, nofollow');
  return reply.redirect('https://github.com/huynhbao2024bm-a11y/Slink/releases/download/android-current/Slink.apk');
}

function serveCachedTextAsset(request, reply, entry) {
  if (request.headers['if-none-match'] === entry.etag) {
    return reply.code(304).header('etag', entry.etag).send();
  }
  const accept = typeof request.headers['accept-encoding'] === 'string' ? request.headers['accept-encoding'] : '';
  reply.header('etag', entry.etag).header('vary', 'accept-encoding').type(entry.contentType);
  if (/\bbr\b/i.test(accept)) {
    return reply.header('content-encoding', 'br').send(entry.br);
  }
  if (/\bgzip\b/i.test(accept)) {
    return reply.header('content-encoding', 'gzip').send(entry.gzip);
  }
  return reply.send(entry.raw);
}

function trustedProxies(addressesValue, hopsValue) {
  const addresses = (addressesValue || '').split(',').map((item) => item.trim()).filter(Boolean);
  const hops = (hopsValue || '').trim();
  if (addresses.length && hops) {
    throw new Error('Configure either TRUSTED_PROXY_IPS or TRUSTED_PROXY_HOPS, not both.');
  }
  if (addresses.length) return addresses;
  if (!hops) return false;
  if (!/^[1-5]$/.test(hops)) {
    throw new Error('TRUSTED_PROXY_HOPS must be an integer from 1 to 5.');
  }
  return Number(hops);
}

function validateProductionConfig(env) {
  if (env.DEMO_DISABLE_EMAIL_VERIFICATION && !['true', 'false'].includes(env.DEMO_DISABLE_EMAIL_VERIFICATION)) {
    throw new Error('DEMO_DISABLE_EMAIL_VERIFICATION must be either true or false.');
  }
  if (env.NODE_ENV !== 'production') return;
  databaseTransportOptions(env, env.APP_DATABASE_URL, 'APP_DATABASE_URL');
  let publicOrigin;
  try {
    publicOrigin = new URL(env.PUBLIC_ORIGIN);
  } catch {
    throw new Error('Production requires a valid HTTPS PUBLIC_ORIGIN.');
  }
  if (publicOrigin.protocol !== 'https:' || publicOrigin.pathname !== '/' || publicOrigin.search || publicOrigin.hash || publicOrigin.username || publicOrigin.password) {
    throw new Error('Production PUBLIC_ORIGIN must be an HTTPS origin without a path or credentials.');
  }
  const firebaseConfigured = isFirebaseFullyConfigured(env, Boolean(loadServiceAccount(env)));
  const effectiveDeliveryUrl = env.EMAIL_DELIVERY_URL || (env.RESEND_API_KEY?.trim() ? 'https://api.resend.com/emails' : '');
  const effectiveDeliveryToken = env.EMAIL_DELIVERY_TOKEN || env.RESEND_API_KEY || '';
  if (!firebaseConfigured) {
    let deliveryUrl;
    try {
      deliveryUrl = new URL(effectiveDeliveryUrl);
    } catch {
      throw new Error('Production requires Firebase Auth configuration or valid EMAIL_DELIVERY_URL (or RESEND_API_KEY) values.');
    }
    if (deliveryUrl.protocol !== 'https:' || typeof effectiveDeliveryToken !== 'string' || effectiveDeliveryToken.length < 32) {
      throw new Error('Production requires an HTTPS email delivery endpoint and a token of at least 32 characters.');
    }
    if (typeof env.EMAIL_FROM !== 'string' || !env.EMAIL_FROM.trim() || env.EMAIL_FROM.length > 320 || /[\r\n]/.test(env.EMAIL_FROM)) {
      throw new Error('Production requires EMAIL_FROM to be set; its domain must be verified with the email provider.');
    }
  }
}

async function buildServer({ pool = null, env = process.env, logger = true, firebaseVerifier = null, aiClient = null, sendAdminOtp, subscriptionPayos, securityAlertFetch = globalThis.fetch } = {}) {
  const anomalyTracker = createAnomalyTracker({ env, fetchImpl: securityAlertFetch });
  const originSecretBuf = typeof env.SLINK_ORIGIN_SECRET === 'string' && env.SLINK_ORIGIN_SECRET.trim()
    ? Buffer.from(env.SLINK_ORIGIN_SECRET.trim(), 'utf8')
    : null;
  let allowedCorsOrigin = '';
  if (typeof env.PUBLIC_ORIGIN === 'string' && env.PUBLIC_ORIGIN.trim()) {
    try {
      allowedCorsOrigin = new URL(env.PUBLIC_ORIGIN.trim()).origin;
    } catch {}
  }

  const app = Fastify({
    logController: new LogController({
      disableRequestLogging: (request) => request.url.startsWith('/api/') || request.url.includes('?'),
    }),
    logger: logger ? {
      level: env.LOG_LEVEL || 'info',
      redact: {
        paths: [
          'req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]',
          'req.headers["x-admin-csrf-token"]', 'req.headers["x-slink-origin-secret"]',
          'req.headers["secure-token"]', 'req.headers["x-webhook-token"]', 'req.headers["x-ghn-webhook-secret"]',
          'req.headers["x-api-key"]', 'req.headers["token"]',
          'req.body.password', 'req.body.currentPassword', 'req.body.newPassword', 'req.body.pin',
          'req.body.secret', 'req.body.code', 'req.body.totpCode', 'req.body.token', 'req.body.idToken', 'req.body.firebaseIdToken',
          'req.body.phone', 'req.body.email',
          'req.body.captchaToken', 'req.body.captchaAnswer', 'req.body.registrationTicket',
          'req.body.imageBase64',
          'req.body.refreshToken', 'req.body.signature', 'req.body.credentials', 'req.body.credentials.*',
        ],
        censor: '[REDACTED]',
      },
    } : false,
    bodyLimit: 1024 * 1024,
    trustProxy: trustedProxies(env.TRUSTED_PROXY_IPS, env.TRUSTED_PROXY_HOPS),
    routerOptions: { ignoreTrailingSlash: true },
  });
  app.decorate('slinkEmailVerificationDisabled', emailVerificationDisabled(env));

  const rawFbDomain = typeof env.FIREBASE_AUTH_DOMAIN === 'string' ? env.FIREBASE_AUTH_DOMAIN.trim() : '';
  const firebaseAuthOrigin = rawFbDomain && /^[a-z0-9.-]+$/i.test(rawFbDomain)
    ? `https://${rawFbDomain}`
    : 'https://slink-ad8be.firebaseapp.com';

  await app.register(helmet, {
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        scriptSrc: ["'self'", 'https://www.gstatic.com', 'https://apis.google.com'],
        connectSrc: ["'self'", 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com', 'https://www.googleapis.com'],
        frameSrc: ["'self'", firebaseAuthOrigin, 'https://accounts.google.com'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://lh3.googleusercontent.com', 'https://www.gstatic.com', 'https://img.vietqr.io'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
      },
    },
  });
  await app.register(cookie);
  const googleVerification = parseGoogleSiteVerification(env);
  const verificationFiles = new Set(googleVerification.fileNames);
  const indexEntry = prepareIndexEntry(env, googleVerification.metaTokens);

  await app.register(rateLimit, {
    global: true,
    // Loading the frontend pulls dozens of assets. Keep those reads separate from the API limit.
    keyGenerator: (request) => isFrontendPath(request.url.split('?')[0], verificationFiles) ? request.ip + ':frontend' : request.ip,
    max: (request) => {
      if (env.NODE_ENV === 'test') return 2000;
      if (isFrontendPath(request.url.split('?')[0], verificationFiles)) return 1200;
      return request.url.startsWith('/api/stores/') ? 600 : 300;
    },
    timeWindow: '1 minute',
    errorResponseBuilder: () => Object.assign(
      new Error('Quá nhiều yêu cầu. Vui lòng thử lại sau.'),
      { statusCode: 429, code: 'rate_limit' }
    ),
  });
  await app.register(staticFiles, { root: APP_ROOT, prefix: '/', serve: false });

  app.addHook('onRequest', async (request, reply) => {
    const pathName = request.url.split('?')[0];
    if (originSecretBuf && pathName !== '/health' && pathName !== '/api/health' && pathName !== '/api/ready') {
      const provided = typeof request.headers['x-slink-origin-secret'] === 'string'
        ? Buffer.from(request.headers['x-slink-origin-secret'], 'utf8')
        : null;
      if (!provided || provided.length !== originSecretBuf.length || !timingSafeEqual(provided, originSecretBuf)) {
        return reply.code(403).send({
          error: { code: 'origin_forbidden', message: 'Truy cập trực tiếp không hợp lệ.' },
        });
      }
    }
    const reqOrigin = typeof request.headers.origin === 'string' ? request.headers.origin.trim() : '';
    if (allowedCorsOrigin && reqOrigin && reqOrigin === allowedCorsOrigin) {
      reply.header('vary', 'Origin');
      reply.header('access-control-allow-origin', allowedCorsOrigin);
      reply.header('access-control-allow-credentials', 'true');
      reply.header('access-control-allow-headers', 'Content-Type, Authorization, X-CSRF-Token, X-Admin-CSRF-Token');
      reply.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (request.method === 'OPTIONS') {
        return reply.code(204).send();
      }
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const pathName = request.url.split('?')[0];
    reply.header('permissions-policy', 'camera=(self), microphone=(self), geolocation=(), payment=()');
    if (
      pathName.startsWith('/api/')
      || pathName === '/verify'
      || pathName === '/invite'
      || pathName.startsWith('/download/')
      || pathName === '/quan-tri-noi-bo'
      || pathName.startsWith('/quan-tri-noi-bo/')
      || pathName === '/goi-slink'
      || pathName === '/yeu-cau-du-lieu'
      || pathName === '/mau-cai-thien-ai'
    ) {
      reply.header('x-robots-tag', 'noindex, nofollow');
    }
    if (
      pathName === '/quan-tri-noi-bo'
      || pathName.startsWith('/quan-tri-noi-bo/')
      || pathName === '/goi-slink'
      || pathName === '/yeu-cau-du-lieu'
      || pathName === '/mau-cai-thien-ai'
    ) {
      reply.header('cache-control', 'no-store');
      reply.header('pragma', 'no-cache');
    }
    if (pathName.startsWith('/api/') && !reply.getHeader('cache-control')) {
      reply.header('cache-control', 'no-store');
      reply.header('pragma', 'no-cache');
    }
    if (!reply.getHeader('x-content-type-options')) reply.header('x-content-type-options', 'nosniff');
    if (!reply.getHeader('x-frame-options')) reply.header('x-frame-options', 'DENY');
    if (!reply.getHeader('referrer-policy')) reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    if (VIRTUAL_BUNDLES.has(pathName)) {
      reply.header('cache-control', request.query?.v === APP_ASSET_VERSION
        ? 'public, max-age=31536000, immutable'
        : 'no-cache');
    } else if (ASSETS.has(pathName)) {
      const isImmutableFont = pathName.startsWith('/assets/fonts/') && pathName.endsWith('.woff2');
      reply.header('cache-control', pathName === '/sw.js'
        ? 'no-store'
        : isImmutableFont ? 'public, max-age=31536000, immutable'
        : LONG_LIVED_ASSETS.has(pathName) ? 'public, max-age=86400' : 'no-cache');
    }
    return payload;
  });

  app.addHook('onResponse', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    if (reply.statusCode >= 500) {
      anomalyTracker.recordHttp5xx({
        route: request.routeOptions.url || '/api/:unmatched',
        statusCode: reply.statusCode,
      });
    }
    request.log.info({
      method: request.method,
      route: request.routeOptions.url || '/api/:unmatched',
      statusCode: reply.statusCode,
      responseTimeMs: Math.round(reply.elapsedTime),
    }, 'API request completed');
  });

  app.get('/download/android', async (_request, reply) => sendLatestAndroidApkRedirect(reply));
  app.get('/download/slink-latest.apk', async (_request, reply) => sendLatestAndroidApkRedirect(reply));
  app.get('/robots.txt', async (request, reply) => {
    const origin = resolvePublicOrigin(request, env);
    return reply
      .header('cache-control', 'public, max-age=3600')
      .type('text/plain; charset=utf-8')
      .send([
        'User-agent: *',
        'Allow: /',
        'Allow: /huong-dan',
        'Allow: /lien-he',
        'Allow: /legal/',
        'Allow: /assets/',
        'Disallow: /api/',
        'Disallow: /verify',
        'Disallow: /invite',
        'Disallow: /download/',
        'Disallow: /quan-tri-noi-bo',
        'Disallow: /goi-slink',
        'Disallow: /yeu-cau-du-lieu',
        'Disallow: /mau-cai-thien-ai',
        `Sitemap: ${origin}/sitemap.xml`,
        '',
      ].join('\n'));
  });
  app.get('/sitemap.xml', async (request, reply) => {
    const origin = resolvePublicOrigin(request, env);
    const legalLastMod = legalContent.LAST_UPDATED_ISO || SITEMAP_HOME_LASTMOD;
    const escapeXml = (str) => String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
    const homeImages = [
      { loc: `${origin}/assets/slink-og-cover.png`, title: 'Slink — Phần mềm quản lý bán hàng POS và đa kho' },
      { loc: `${origin}/assets/slink-showcase-web-pos.webp`, title: 'Màn hình bán hàng tại quầy (POS) Slink trên máy tính' },
      { loc: `${origin}/assets/slink-showcase-web-dashboard.webp`, title: 'Tổng quan doanh thu, lãi gộp và tồn kho Slink' },
      { loc: `${origin}/assets/slink-showcase-mobile-pos.webp`, title: 'Ứng dụng bán hàng Slink trên điện thoại Android' },
    ]
      .map((img) => `\n    <image:image><image:loc>${escapeXml(img.loc)}</image:loc><image:title>${escapeXml(img.title)}</image:title></image:image>`)
      .join('');
    const entries = [
      `  <url>\n    <loc>${escapeXml(origin)}/</loc>\n    <lastmod>${SITEMAP_HOME_LASTMOD}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>${homeImages}\n  </url>`,
      `  <url>\n    <loc>${escapeXml(origin)}/huong-dan</loc>\n    <lastmod>${legalLastMod}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>`,
      `  <url>\n    <loc>${escapeXml(origin)}/lien-he</loc>\n    <lastmod>${legalLastMod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>`,
      `  <url>\n    <loc>${escapeXml(origin)}/legal/terms</loc>\n    <lastmod>${legalLastMod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.5</priority>\n  </url>`,
      `  <url>\n    <loc>${escapeXml(origin)}/legal/privacy</loc>\n    <lastmod>${legalLastMod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.5</priority>\n  </url>`,
      `  <url>\n    <loc>${escapeXml(origin)}/legal/payment-policy</loc>\n    <lastmod>${legalLastMod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.5</priority>\n  </url>`,
      `  <url>\n    <loc>${escapeXml(origin)}/legal/service-policy</loc>\n    <lastmod>${legalLastMod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.5</priority>\n  </url>`,
      `  <url>\n    <loc>${escapeXml(origin)}/legal/dpa</loc>\n    <lastmod>${legalLastMod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.4</priority>\n  </url>`,
    ].join('\n');
    return reply
      .header('cache-control', 'public, max-age=3600')
      .type('application/xml; charset=utf-8')
      .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${entries}\n</urlset>\n`);
  });
  for (const fileName of googleVerification.fileNames) {
    if (ASSETS.has(`/${fileName}`)) continue;
    app.get(`/${fileName}`, async (_request, reply) => reply
      .header('cache-control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(`google-site-verification: ${fileName}\n`));
  }
  const healthCheck = async (_request, reply) => {
    if (!pool) return { status: 'ok' };
    try {
      await pool.query('SELECT 1');
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable', database: 'error' });
    }
  };
  app.get('/health', healthCheck);
  app.get('/api/health', healthCheck);
  app.get('/api/platform-public', async () => {
    const config = await readPublicConfig(pool);
    return { identity: config.identity?.value || {}, banner: publicBanner(config),
      maintenance: config.maintenance?.value || {}, pricing: require('./platform-config').sanitizePublicPricing(config.pricing?.value),
      documents: Array.from(DOCUMENTS.keys()).filter(key => config[key]?.value?.body) };
  });
  app.get('/lien-he', async (request, reply) => {
    const config = pool ? await readPublicConfig(pool, 'public') : {};
    return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(legalContent.renderStandaloneContactPage({
      origin: resolvePublicOrigin(request, env),
      identity: config.identity?.value || {},
    }));
  });

  for (const [key, title] of DOCUMENTS) {
    app.get('/legal/' + key, async (request, reply) => {
      const config = await readPublicConfig(pool);
      const published = config[key];
      return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(legalContent.renderStandaloneLegalPage(key, {
        origin: resolvePublicOrigin(request, env),
        title,
        published,
        publishedMarkup: renderPublishedPolicy(published),
        identity: config.identity?.value || {},
      }));
    });
  }
  app.addHook('preHandler', async (request, reply) => {
    if (!pool || !/^(POST|PUT|PATCH|DELETE)$/.test(request.method) || !request.url.startsWith('/api/stores/')) return;
    const config = await readPublicConfig(pool, 'maintenance');
    if (config.maintenance?.value?.enabled) {
      return reply.code(503).header('retry-after', '60').send({ error: { code: 'maintenance', message: config.maintenance.value.message || 'Slink đang bảo trì. Hãy thử lại sau.' } });
    }
  });
  app.get('/api/ready', async (_request, reply) => {
    if (!pool) return reply.code(503).send({ status: 'unavailable' });
    try {
      // Parse the live schema without reading customer rows. A reachable database
      // with missing release tables must not be reported ready for traffic.
      await pool.query(`SELECT p.batch_tracked, b.id, s.id
        FROM public.products p
        LEFT JOIN public.product_batches b ON false
        LEFT JOIN public.staff_shifts s ON false
        WHERE false`);
      const adminSchema = await pool.query(`SELECT
        to_regclass('public.platform_admins') IS NOT NULL
        AND to_regclass('public.platform_admin_events') IS NOT NULL
        AND to_regclass('public.platform_ai_samples') IS NOT NULL
        AND to_regclass('public.platform_ai_global_usage') IS NOT NULL
        AND has_function_privilege(current_user, 'public.platform_ai_sample_owner(uuid,text,jsonb)', 'EXECUTE')
        AND has_function_privilege(current_user, 'public.platform_is_admin()', 'EXECUTE')
        AND has_function_privilege(current_user, 'public.platform_admin_totp(text,jsonb)', 'EXECUTE')
        AND has_function_privilege(current_user, 'public.platform_ai_release(uuid,text,boolean)', 'EXECUTE')
        AND has_function_privilege(current_user, 'public.platform_admin_execute(text,uuid,jsonb)', 'EXECUTE')
        AND has_function_privilege(current_user, to_regprocedure('public.platform_control_plane_admin(text,jsonb)'), 'EXECUTE')
        AND has_function_privilege(current_user, to_regprocedure('public.platform_control_plane_store(text,uuid,jsonb)'), 'EXECUTE') AS ready`);
      if (!adminSchema.rows[0]?.ready) return reply.code(503).send({ status: 'unavailable' });
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  if (pool) {
    registerAuthRoutes(app, { pool, env, firebaseVerifier });
    registerPlatformAdminRoutes(app, { pool, env, sendOtp: sendAdminOtp, anomalyTracker });
    registerControlPlaneRoutes(app, { pool, env });
    registerPrivacyRoutes(app,{pool,env});
    registerAiSampleRoutes(app,{pool,env});
    registerSubscriptionRoutes(app, { pool, env, payos:subscriptionPayos });
    registerProductRoutes(app, { pool, env });
    registerProductImageRoutes(app, { pool, env });
    registerSerialRoutes(app, { pool, env });
    registerAffiliateRoutes(app, { pool, env });
    registerSalesRoutes(app, { pool, env });
    registerPromotionRoutes(app, { pool, env });
    registerReturnRoutes(app, { pool, env });
    registerExchangeRoutes(app, { pool, env });
    registerOfflineConflictRoutes(app, { pool, env });
    registerRecordRoutes(app, { pool, env });
    registerStockRoutes(app, { pool, env });
    registerPaymentRoutes(app, { pool, env });
    registerPurchaseRoutes(app, { pool, env });
    registerSupplierReturnRoutes(app, { pool, env });
    registerPurchaseOrderRoutes(app, { pool, env });
    registerFinanceRoutes(app, { pool, env });
    registerAnalyticsRoutes(app, { pool, env });
    registerDashboardRoutes(app, { pool, env });
    registerStoreSettingsRoutes(app, { pool, env });
    registerExportRoutes(app, { pool, env });
    registerAccountingTt152Routes(app, { pool, env });
    registerAiAssistantRoutes(app, { pool, env, aiClient, securityAlertFetch, anomalyTracker });
    registerSikRoutes(app, { pool, env, aiClient, securityAlertFetch, anomalyTracker });
    registerStaffRoutes(app, { pool, env });
    registerCashRegisterRoutes(app, { pool, env });
    registerAuditRoutes(app, { pool, env });
    registerSecurityRoutes(app, { pool, env, firebaseVerifier });
    registerWarehouseRoutes(app, { pool, env });
    registerChannelMappingRoutes(app, { pool, env });
    registerChannelOrderRoutes(app, { pool, env });
    registerIntegrationRoutes(app, { pool, env });
    registerHrCrmRoutes(app, { pool, env });
    registerBatchRoutes(app, { pool, env });
    registerLodgingRoutes(app, { pool, env });
    registerLodgingFolioRoutes(app, { pool, env });
    registerHousekeepingRoutes(app, { pool, env });
    registerDiningRoutes(app, { pool, env });
    registerWorkflowProfileRoutes(app, { pool, env });
    registerWholesaleRoutes(app, { pool, env });
    registerShiftRoutes(app, { pool, env });
    registerOpsExtensionsRoutes(app, { pool, env });
    registerOpsWave22Routes(app, { pool, env });
  }

  for (const [bundleRoute, entry] of VIRTUAL_BUNDLES) {
    app.get(bundleRoute, async (request, reply) => serveCachedTextAsset(request, reply, entry));
  }

  for (const [route, fileName] of ASSETS) {
    if (route === '/sw.js') {
      app.get(route, async (_request, reply) => reply.header('cache-control', 'no-store').type('application/javascript; charset=utf-8').send(readFileSync(path.join(APP_ROOT, fileName), 'utf8').replaceAll('__SLINK_ASSET_VERSION__', APP_ASSET_VERSION)));
    } else if (fileName === 'index.html') {
      app.get(route, async (request, reply) => serveCachedTextAsset(request, reply, indexEntry));
    } else if (STATIC_TEXT_CACHE.has(fileName)) {
      const entry = STATIC_TEXT_CACHE.get(fileName);
      app.get(route, async (request, reply) => serveCachedTextAsset(request, reply, entry));
    } else app.get(route, async (_request, reply) => reply.sendFile(fileName));
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: { code: 'not_found', message: 'Không tìm thấy chức năng này.' } });
    }
    return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
  });

  app.setErrorHandler((error, request, reply) => {
    const batchError = batchPostingErrors.get(error?.code);
    if (batchError) error = new ApiError(409, ...batchError);
    const isRateLimitError = error?.code === 'rate_limit';
    if (error?.code === 'email_unavailable') {
      request.log.warn({ code: error.code, ...(Number.isInteger(error.providerStatus) ? { providerStatus: error.providerStatus } : {}) }, 'Email delivery failed');
    } else if (!(error instanceof ApiError) && !isRateLimitError) {
      request.log.error({ route: request.routeOptions.url || '/api/:unmatched', err: error }, 'Request failed');
    }
    const safeApiErrorStatus = error instanceof ApiError
      && Number.isInteger(error.statusCode)
      && error.statusCode >= 400
      && error.statusCode < 600
      && error.statusCode !== 500;
    const safeClientStatus = Number.isInteger(error.statusCode)
      && error.statusCode >= 400
      && error.statusCode < 500;
    const statusCode = isRateLimitError
      ? 429
      : (safeApiErrorStatus ? error.statusCode : (safeClientStatus ? error.statusCode : 500));
    const internalFailure = statusCode >= 500 && !safeApiErrorStatus;
    if (statusCode >= 500) {
      const routeLabel = request.routeOptions?.url || '/api/:unmatched';
      anomalyTracker.recordHttp5xx({ route: routeLabel, statusCode });
      anomalyTracker.recordCriticalError({
        category: internalFailure ? 'http_500' : 'upstream_error',
        storeId: request.params?.storeId || null,
        route: routeLabel,
        code: internalFailure ? 'internal_error' : (error?.code || `http_${statusCode}`),
        message: internalFailure ? '' : (error?.message || ''),
      });
    }
    return reply.code(statusCode).send({
      error: {
        code: internalFailure ? 'internal_error' : (error.code || 'request_error'),
        message: internalFailure ? 'Đã xảy ra lỗi. Vui lòng thử lại.' : error.message,
      },
    });
  });

  if (pool) {
    const { runDueExpiryEmailSweep } = require('./lifecycle-emails');
    const expiryTimer = setInterval(() => {
      runDueExpiryEmailSweep(pool, env).catch(() => {});
    }, 6 * 3600 * 1000);
    expiryTimer.unref();
    app.addHook('onClose', async () => {
      clearInterval(expiryTimer);
      await pool.end();
    });
  }
  return app;
}

async function main() {
  const envFile = path.resolve(APP_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  validateProductionConfig(process.env);
  const pool = createPool();
  const app = await buildServer({ pool });
  try {
    const maxAttempts = process.env.RENDER === 'true' || process.env.NODE_ENV === 'production' ? 24 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await assertRuntimeSchema(pool);
        break;
      } catch (err) {
        if (attempt >= maxAttempts) throw err;
        app.log.warn({ attempt, maxAttempts, err: err.message }, 'Waiting for database schema migration to complete...');
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
    }
  } catch (error) {
    await app.close();
    throw error;
  }
  if (emailVerificationDisabled(process.env)) {
    app.log.warn('Demo mode is enabled: store-owner sign-up skips email verification. Turn it off after the demonstration.');
  }
  const port = Number(process.env.PORT || 3000);
  // Render's proxy cannot reach a listener bound only to loopback, even if HOST
  // was set to 127.0.0.1 in the service dashboard.
  const host = process.env.RENDER === 'true'
    ? '0.0.0.0'
    : (process.env.HOST || '127.0.0.1');
  await app.listen({ port, host });
  app.log.info({ address: `http://${host}:${port}` }, 'Slink API listening');
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`Slink failed to start: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { buildServer, validateProductionConfig };
