// FieldCAB service worker: app disponible sin conexión + teselas del mapa en caché
const VERSION = 'fieldcab-v1.0.0';
const TILE_CACHE = 'fieldcab-tiles';
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/store.js', 'js/geo.js', 'js/formats.js', 'js/tiles.js', 'js/app.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/proj4.js', 'vendor/jszip.min.js', 'vendor/shp.min.js',
  'vendor/images/layers.png', 'vendor/images/marker-icon.png',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TILE_CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // app: primero la red (para coger actualizaciones), si no hay, la caché
    // (con cobertura muy mala, a los 3 s se usa la copia guardada)
    const fromCache = () => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'));
    const net = fetch(req).then(r => {
      if (r.ok) { const cp = r.clone(); caches.open(VERSION).then(c => c.put(req, cp)); }
      return r;
    });
    const timeout = new Promise(res => setTimeout(res, 3000)).then(fromCache);
    e.respondWith(Promise.race([net.catch(fromCache), timeout.then(r => r || net)]));
    return;
  }
  if (req.destination === 'image') {
    // teselas: primero la caché, si no, red y se guarda
    e.respondWith(caches.open(TILE_CACHE).then(async c => {
      const hit = await c.match(req.url);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok || r.type === 'opaque') c.put(req.url, r.clone()).catch(() => { });
      return r;
    }));
  }
});
