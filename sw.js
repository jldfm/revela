// Guarda o app no aparelho para abrir sem internet. As fotos nunca passam por aqui.
const V = "revela-m10";
const FILES = ["./", "index.html", "app.css", "app.js", "engine.js", "style.js", "style-data.js", "icon.png", "manifest.webmanifest"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  // always ask the server first, skipping the browser's own cache, so a new version shows on the next opening
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => { const cp = r.clone(); caches.open(V).then((c) => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
