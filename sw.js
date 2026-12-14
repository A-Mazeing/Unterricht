// Offline support, network first: online, every start loads the current version
// (all files from the same deploy); if the network is gone or takes over 3 s, the
// last saved copy is used. Each successful load refreshes the saved copy.
const CACHE = 'cockpit';
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/core.js', 'js/crypto.js', 'js/drive.js', 'js/store.js',
  'js/seating.js', 'js/classroom.js', 'js/picker.js', 'js/report.js', 'js/dom.js',
  'js/plans.js', 'js/lesson.js', 'js/groups.js', 'js/ampel.js', 'js/beamer.js', 'beamer.html',
  'js/grades.js', 'js/support.js', 'js/worktimer.js', 'js/theme.js', 'js/beamer-page.js', 'js/planner.js',
  'js/review.js', 'js/gradebook.js', 'js/wuedraw.js',
  'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});

self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  // no-cache: ask the server every time instead of trusting the browser's HTTP cache
  const network = fetch(e.request, { cache: 'no-cache' }).then(async (res) => {
    if (res.ok) await (await caches.open(CACHE)).put(e.request, res.clone());
    return res;
  });
  e.waitUntil(network.catch(() => {}));
  e.respondWith((async () => {
    try {
      const res = await Promise.race([network, new Promise((r) => setTimeout(r, 3000))]);
      if (res) return res;
    } catch { /* offline */ }
    return (await caches.match(e.request, { ignoreSearch: true })) ?? network;
  })());
});
