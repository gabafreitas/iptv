// Service worker: guarda SOMENTE a interface estática. Nunca guarda API, streams, credenciais ou gravações.
const V = 'iptv-pessoal-shell-0.3.0';
const SHELL = ['./', 'index.html', 'diagnostico.html', 'manifest.webmanifest', 'css/app.css', 'js/app.js', 'js/util.js', 'js/store.js', 'js/xtream.js', 'js/catalog.js', 'js/player.js', 'js/recorder.js', 'js/mp4check.js', 'js/mse-tap.js', 'js/mp4mux.js', 'js/segrec.js', 'js/engine.js', 'js/vendor/hls.min.js', 'js/vendor/mpegts.js', 'js/diag.js', 'icons/logo.png', 'icons/favicon-32.png', 'icons/favicon-48.png', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(path => new Request(path, { cache: 'reload' }))))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('iptv-pessoal-shell-') && k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;      // API, stream e imagens externas: direto na rede
  if (r.headers.has('range') || r.destination === 'video' || r.destination === 'audio') return;
  e.respondWith(caches.open(V).then(c => c.match(r, { ignoreSearch: true })).then(hit => hit || fetch(r)));
});
