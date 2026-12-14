const CACHE_NAME = 'slink-offline-__SLINK_ASSET_VERSION__';
const IMAGE_CACHE_NAME = 'slink-product-images-v2';
const IMAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STATIC_SHELL_ASSETS = [
  './assets/fonts/jetbrains-mono-latin-83c005d49d8a.woff2',
  './assets/fonts/jetbrains-mono-vietnamese-c89b9cc0bc62.woff2',
  './assets/fonts/plus-jakarta-sans-latin-153fc85b7029.woff2',
  './assets/fonts/plus-jakarta-sans-vietnamese-b275d1258601.woff2',
  './assets/vendor/gsap.min.js',
  './assets/slink-showcase-web-pos.webp',
  './slink-app.css?v=__SLINK_ASSET_VERSION__',
  './slink-app.js?v=__SLINK_ASSET_VERSION__',
  './manifest.webmanifest',
  './assets/slink-icon.svg',
  './assets/slink-icon-180.png',
  './assets/slink-icon-192.png',
  './assets/slink-icon-512.png',
  './assets/slink-icon-maskable-512.png',
];
const APP_SHELL = ['./', './index.html'].concat(STATIC_SHELL_ASSETS);
const STATIC_EXT_RE = /\.(?:js|css|woff2|svg|png|webp|ico|webmanifest)$/i;

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(APP_SHELL);
    })
  );
});

self.addEventListener('message', function (event) {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (key) { return key.startsWith('slink-') && key !== CACHE_NAME && key !== IMAGE_CACHE_NAME; })
          .map(function (key) { return caches.delete(key); })
      );
    }).then(function () { return self.clients.claim(); })
  );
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

  if (
    event.request.method !== 'GET'
    || requestUrl.origin !== self.location.origin
    || requestUrl.pathname.startsWith('/api/')
    || requestUrl.pathname === '/sw.js'
    || requestUrl.pathname === '/yeu-cau-du-lieu'
    || requestUrl.pathname.startsWith('/yeu-cau-du-lieu/')
    || requestUrl.pathname === '/goi-slink'
    || requestUrl.pathname.startsWith('/goi-slink/')
    || requestUrl.pathname === '/huong-dan'
    || requestUrl.pathname.startsWith('/huong-dan/')
    || requestUrl.pathname === '/quan-tri-noi-bo'
    || requestUrl.pathname.startsWith('/quan-tri-noi-bo/')
    || requestUrl.pathname.startsWith('/download/')
    || requestUrl.pathname.startsWith('/legal/')
    || requestUrl.pathname === '/verify'
    || requestUrl.pathname === '/invite'
    || requestUrl.pathname === '/robots.txt'
    || requestUrl.pathname === '/sitemap.xml'
    || /^\/google[A-Za-z0-9_-]{8,64}\.html$/i.test(requestUrl.pathname)
    || requestUrl.searchParams.has('token')
  ) return;

  const cleanPathname = requestUrl.pathname;
  if (event.request.mode === 'navigate' || cleanPathname === '/' || cleanPathname === '/index.html') {
    event.respondWith(
      fetch(event.request).then(function (response) {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put('./index.html', copy); });
        }
        return response;
      }).catch(async function () {
        return (await caches.match(event.request)) || (await caches.match('./index.html')) || Response.error();
      })
    );
    return;
  }

  const isStaticShell = STATIC_SHELL_ASSETS.some(function (file) {
    return new URL(file, self.location.href).pathname === cleanPathname;
  }) || STATIC_EXT_RE.test(cleanPathname);

  if (isStaticShell) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async function (cache) {
        const cached = (await cache.match(event.request)) || (await cache.match(cleanPathname));
        if (cached) return cached;
        const response = await fetch(event.request);
        if (response && response.ok) cache.put(event.request, response.clone());
        return response;
      })
    );
    return;
  }

  event.respondWith(
    fetch(event.request).then(function (response) {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
      }
      return response;
    }).catch(async function () {
      return (await caches.match(event.request)) || Response.error();
    })
  );
});
