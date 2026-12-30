// Only cache the interface at this deployment path, never device messages or credentials.
const prefix = 'xiaozhi-panel:' + self.registration.scope + ':';
const cacheKey = prefix + 'v3';
const root = new URL('./', self.registration.scope).href;
const files = ['index.html','styles.css?v=3','panel.js?v=3','mqtt.min.js','app.webmanifest','icon.svg','aurora.png'];
const urls = new Set(files.map(file => new URL(file,root).href));
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(cacheKey);
  await cache.addAll([...urls].filter(url => !url.endsWith('aurora.png')));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && key !== cacheKey) await caches.delete(key);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = event.request.url === root ? root + 'index.html' : event.request.url;
  if (!urls.has(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheKey);
    const saved = await cache.match(url);
    if (saved) return saved;
    const res = await fetch(event.request);
    if (res.ok && !res.redirected) await cache.put(url,res.clone());
    return res;
  })());
});
