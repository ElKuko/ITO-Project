// Service Worker for Ito Merchandising PWA: the app opens and works without signal.
const CACHE_NAME = 'ito-v3';
const APP_SHELL = [
  '/',
  '/index.html',
  '/css/style.css',
  '/js/app.js',
  '/js/api.js',
  '/js/offline.js',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/leaflet.js',
  '/manifest.json',
];
const NETWORK_TIMEOUT_MS = 3500;  // weak signal: use the saved copy instead of waiting

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

function isShell(url) {
  return APP_SHELL.includes(url.pathname) || url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/icons/');
}

// Network first (so updates arrive), the saved copy if there's no signal or it's too slow.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // API calls and photos (private, need the login) always go to the network
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;
  const navigate = request.mode === 'navigate';
  if (!navigate && !isShell(url)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    // index.html loads its files as /js/app.js?v=…: one saved copy per file, whatever the version
    const cached = () => cache.match(navigate ? '/index.html' : request, { ignoreSearch: true });
    const network = fetch(request).then((response) => {
      if (response.ok) cache.put(navigate ? '/index.html' : url.pathname, response.clone());
      return response;
    });
    const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT_MS, null));
    try {
      const response = await Promise.race([network, timeout]);
      if (response) return response;
      const saved = await cached();
      return saved || await network;
    } catch (err) {
      const saved = await cached();
      return saved || new Response('Sin señal', { status: 503 });
    }
  })());
});
