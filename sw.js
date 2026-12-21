// Offline support. Bump CACHE whenever any file below changes, so phones pick up the new version.
const CACHE = 'milk-collection-v58';
const FILES = [
  './', 'index.html', 'farmer.html', 'farmer.js', 'farmer.webmanifest', 'styles.css', 'icons.js', 'i18n.js', 'store.js', 'vendor/firebase-app-compat.js', 'vendor/firebase-auth-compat.js', 'sync-config.js', 'sync.js', 'content.js', 'app.js', 'manifest.json',
  'fonts/poppins-latin-500-normal.woff2', 'fonts/poppins-latin-600-normal.woff2', 'fonts/poppins-latin-700-normal.woff2', 'fonts/hind-latin-400-normal.woff2', 'fonts/hind-latin-500-normal.woff2', 'fonts/hind-latin-600-normal.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/logo.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Online: always take the newest file from the network and keep a copy. Offline or slow: use the saved copy.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const hit = await cache.match(req, { ignoreSearch: true });
      const fresh = fetch(req, { cache: 'no-cache' }).then(res => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      });
      if (!hit) return fresh;
      const slow = new Promise(resolve => setTimeout(() => resolve(hit), 3500));
      return Promise.race([fresh.catch(() => hit), slow]);
    })
  );
});
