// Guarda la pantalla en el celular para que abra sin señal.
// Al cambiar cualquier archivo, subir el número de versión.
const CACHE = 'vendi-2';
const ARCHIVOS = ['./', 'app.css', 'app.js', 'manifest.webmanifest', 'fraunces.woff2', 'dm-sans.woff2', 'icono-192.png', 'icono-512.png', 'icono-180.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ARCHIVOS.map((a) => new Request(a, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const clave = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith(caches.match(clave, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});
