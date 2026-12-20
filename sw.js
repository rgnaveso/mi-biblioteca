// Guarda la "carcasa" de la app para que abra al instante.
// Los datos (índice, portadas, libros) no pasan por aquí.
const VERSION = "v6";
const FICHEROS = ["./", "index.html", "app.js", "config.js", "estilo.css", "manifest.webmanifest",
  "icono.svg", "icono-192.png", "icono-512.png", "icono-maskable-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open("app-" + VERSION).then((c) => c.addAll(FICHEROS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(
    ks.filter((k) => k.startsWith("app-") && k !== "app-" + VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Red primero (para recibir actualizaciones), caché si no hay conexión.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && !url.search) caches.open("app-" + VERSION).then((c) => c.put(e.request, r.clone()));
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
