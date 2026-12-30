/* RouteSync — service worker (coque de l'application uniquement).
 * Les donnees live (/api/*, /ws) et les tuiles (/tiles/*) ne sont jamais mises en cache.
 * Le service worker ne s'active qu'en HTTPS ou sur localhost (contexte securise).
 */
const CACHE = 'routesync-shell-v35';
const SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/settings.html',
  '/settings.css',
  '/settings.js',
  '/manifest.webmanifest',
  '/vendor/leaflet/leaflet.js',
  '/vendor/leaflet/leaflet.css',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/media/keepawake.mp4',
  '/media/map-background.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Donnees temps reel et tuiles : toujours le reseau, jamais de cache.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/tiles/') || url.pathname === '/ws') return;

  // Reseau d'abord (fichiers toujours a jour, y compris apres une mise a jour de
  // l'application) ; le cache ne sert que de secours hors ligne.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || Response.error())),
  );
});
