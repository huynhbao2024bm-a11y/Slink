const CACHE_NAME = 'slink-offline-__SLINK_ASSET_VERSION__';
const IMAGE_CACHE_NAME = 'slink-product-images-v2';
const IMAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const APP_SHELL = ['./assets/fonts/jetbrains-mono-cyrillic-e17cfd15fb96.woff2', './assets/fonts/jetbrains-mono-cyrillic-ext-62213be8a78b.woff2', './assets/fonts/jetbrains-mono-greek-0a557721b1f8.woff2', './assets/fonts/jetbrains-mono-latin-83c005d49d8a.woff2', './assets/fonts/jetbrains-mono-latin-ext-db5ff4db83e5.woff2', './assets/fonts/jetbrains-mono-vietnamese-c89b9cc0bc62.woff2', './assets/fonts/plus-jakarta-sans-cyrillic-ext-c46a510ab439.woff2', './assets/fonts/plus-jakarta-sans-latin-153fc85b7029.woff2', './assets/fonts/plus-jakarta-sans-latin-ext-38e3b8fd8045.woff2', './assets/fonts/plus-jakarta-sans-vietnamese-b275d1258601.woff2', './assets/vendor/gsap.min.js', './assets/slink-showcase-web-pos.webp', './', './index.html', './styles.css', './workspace.css', './app.js', './client/core.js', './client/charts.js', './client/landing.js', './client/shell.js', './client/dashboard.js', './client/pos.js', './client/products.js', './client/orders.js', './client/inventory.js', './client/image-compress.js', './client/sik-chat.js', './client/customers.js', './client/finance.js', './client/reports.js', './client/staff.js', './client/settings.js', './client/lodging.js', './client/lodging-folio.js', './client/dining.js', './client/wholesale.js', './client/workflow-profile.js', './client/actions.js', './offline-store.js', './offline-ledger.js', './purchase-units.js', './money-inputs.js', './offline-sync.js', './offline-conflict-ui.js', './supplier-returns-ui.js', './barcode-tools.js', './banks-vn.js', './vietqr-tools.js', './escpos-printer.js', './integrations-ui.js', './finance-vouchers-ui.js', './firebase-auth-ui.js', './legal-content.js', './sync-bus.js', './pos-hardware.js', './receipt-image.js', './register-sw.js', './manifest.webmanifest', './assets/slink-icon.svg', './assets/slink-icon-180.png', './assets/slink-icon-192.png', './assets/slink-icon-512.png', './assets/slink-icon-maskable-512.png'];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE_NAME).then(function (cache) { return cache.addAll(APP_SHELL); }));
});

self.addEventListener('message', function (event) {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key.startsWith('slink-') && key !== CACHE_NAME && key !== IMAGE_CACHE_NAME; }).map(function (key) { return caches.delete(key); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  const requestUrl = new URL(event.request.url);
  const savedFor = requestUrl.searchParams.get('savedFor');
  const productImage = /^\/api\/stores\/[^/]+\/products\/[^/]+\/image$/.test(requestUrl.pathname) && /^[0-9a-f-]{36}$/i.test(savedFor || '');
  if (productImage && event.request.method === 'GET' && requestUrl.origin === self.location.origin) {
    const network = fetch(event.request);
    event.waitUntil(network.then(async function (response) {
      if (response.ok && response.headers.get('x-slink-offline-owner') === savedFor
        && (response.headers.get('content-type') || '').startsWith('image/')) {
        const copy = response.clone();
        const cache = await caches.open(IMAGE_CACHE_NAME);
        const headers = new Headers(copy.headers);
        headers.set('x-slink-cached-at', String(Date.now()));
        await cache.put(event.request, new Response(copy.body, { headers }));
      }
    }).catch(() => {}));
    event.respondWith(network.catch(async function () {
      const cache = await caches.open(IMAGE_CACHE_NAME);
      const cached = await cache.match(event.request);
      const age = Date.now() - Number(cached?.headers.get('x-slink-cached-at'));
      if (cached && cached.headers.get('x-slink-offline-owner') === savedFor && age >= 0 && age < IMAGE_MAX_AGE_MS) return cached;
      if (cached) await cache.delete(event.request);
      return new Response('', { status: 503 });
    }));
    return;
  }
  if (event.request.method !== 'GET' || requestUrl.origin !== self.location.origin || requestUrl.pathname.startsWith('/api/') || requestUrl.pathname === '/yeu-cau-du-lieu' || requestUrl.pathname.startsWith('/yeu-cau-du-lieu/') || requestUrl.pathname === '/goi-slink' || requestUrl.pathname.startsWith('/goi-slink/') || requestUrl.pathname === '/huong-dan' || requestUrl.pathname.startsWith('/huong-dan/') || requestUrl.pathname === '/quan-tri-noi-bo' || requestUrl.pathname.startsWith('/quan-tri-noi-bo/') || requestUrl.pathname.startsWith('/download/') || requestUrl.pathname.startsWith('/legal/') || requestUrl.pathname === '/verify' || requestUrl.pathname === '/invite' || requestUrl.pathname === '/robots.txt' || requestUrl.pathname === '/sitemap.xml' || /^\/google[A-Za-z0-9_-]{8,64}\.html$/i.test(requestUrl.pathname) || requestUrl.searchParams.has('token')) return;
  if (event.request.mode === 'navigate' && requestUrl.origin === self.location.origin) {
    event.respondWith(fetch(event.request).then(function (response) {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(function (cache) { cache.put('./index.html', copy); });
      }
      return response;
    }).catch(async function () {
      return (await caches.match(event.request)) || (await caches.match('./index.html')) || Response.error();
    }));
    return;
  }
  const cleanPathname = requestUrl.pathname;
  const shellFile = APP_SHELL.some(function (file) { return new URL(file, self.location.href).pathname === cleanPathname; });
  if (shellFile) {
    event.respondWith(fetch(event.request).then(function (response) {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
      }
      return response;
    }).catch(async function () {
      return (await caches.match(event.request)) || (await caches.match(cleanPathname, { ignoreSearch: true })) || Response.error();
    }));
    return;
  }
  event.respondWith(caches.match(event.request).then(function (cached) {
    const fresh = fetch(event.request).then(function (response) {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
      }
      return response;
    }).catch(function () { return cached || Response.error(); });
    return fresh;
  }));
});
