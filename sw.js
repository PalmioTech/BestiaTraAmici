// A ogni rilascio aumenta il numero qui e in index.html (?v=): i telefoni scaricano i file nuovi.
const V = 6;
const CACHE = `bestia-v${V}`;
const ASSETS = [
    './',
    './index.html',
    `./style.css?v=${V}`,
    `./vendor/qrcode.js?v=${V}`,
    `./config.js?v=${V}`,
    `./live.js?v=${V}`,
    `./script.js?v=${V}`,
    './manifest.webmanifest',
    './fonts/sansita-900.woff2',
    './fonts/asap.woff2',
    './icons/icon-192.png',
    './icons/icon-512.png'
];

self.addEventListener('install', (e) => {
    self.skipWaiting();
    e.waitUntil(caches.open(CACHE).then(c =>
        c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))
    ));
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            // solo le cache di questa app: su github.io il dominio è condiviso con altri progetti
            .then(keys => Promise.all(keys.filter(k => k.startsWith('bestia-') && k !== CACHE).map(k => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

// Prima la rete (così gli aggiornamenti arrivano subito); se manca o è lenta, la copia salvata.
self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

    e.respondWith((async () => {
        const cached = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
        const network = fetch(req, { cache: 'no-cache' }).then(async (res) => {
            if (res.ok) {
                const copy = res.clone();
                const c = await caches.open(CACHE);
                await c.put(req, copy);
            }
            return res;
        });
        if (!cached) return network;
        network.catch(() => {});
        const timeout = new Promise(ok => setTimeout(() => ok(cached), 2500));
        return Promise.race([network.catch(() => cached), timeout]);
    })());
});
