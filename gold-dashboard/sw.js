/* سبائك الفخامة — Service Worker
   يخزن قشرة الصفحة للعمل دون اتصال، ولا يخزن أبدًا استجابات الأسعار الحية. */
const CACHE = "sabaaek-dashboard-v1";
const SHELL = [
  "./",
  "index.html",
  "assets/styles.css",
  "assets/app.js",
  "assets/gold-math.js",
  "assets/favicon.svg",
  "assets/noto-kufi-arabic-extrabold.ttf",
  "assets/noto-kufi-arabic-medium.ttf",
  "assets/icon-192.png",
  "assets/icon-512.png",
  "manifest.webmanifest"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // الأسعار الحية تبقى من الشبكة دائمًا

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
