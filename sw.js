// Offline support. Bump CACHE whenever any file below changes, so phones pick up the new version.
const CACHE = 'milk-collection-v64';
const FILES = [
  './', 'index.html', 'farmer.html', 'farmer.js', 'farmer.webmanifest', 'styles.css', 'icons.js', 'i18n.js', 'store.js', 'vendor/firebase-app-compat.js', 'vendor/firebase-auth-compat.js', 'sync-config.js', 'sync.js', 'content.js', 'app.js', 'manifest.json',
  'fonts/poppins-latin-500-normal.woff2', 'fonts/poppins-latin-600-normal.woff2', 'fonts/poppins-latin-700-normal.woff2', 'fonts/hind-latin-400-normal.woff2', 'fonts/hind-latin-500-normal.woff2', 'fonts/hind-latin-600-normal.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/logo.png'
];

// A new version is downloaded whole, straight from the server, into its own cache. Only when every file has
// arrived does it take over, so the app never runs with some files from one version and some from another.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// The app's own files always come from the saved set: it opens at once, with or without internet. Everything
// else (sign-in pages, the version check, the admin panel) goes to the network and is never stored.
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/__/') || /(^|\/)(version\.json|sw\.js|admin\.[a-z]+|desktop-login\.[a-z]+)$/.test(url.pathname)) return;
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      try { return await fetch(req); }
      catch (err) {   // offline and not saved: a page request still opens the app
        if (req.mode === 'navigate') { const home = await cache.match('index.html'); if (home) return home; }
        throw err;
      }
    })
  );
});
