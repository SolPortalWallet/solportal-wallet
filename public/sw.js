/* SolPortal service worker: installable app + offline shell. Never caches API calls.
   Documents are never taken from the HTTP cache: a document held across a deploy names
   hashed chunks that no longer exist. Only this worker's own app-shell cache is managed
   here; wallet storage (localStorage / IndexedDB) is never touched. */
const VERSION = "sp-v3";
const SHELL = ["/", "/icons/icon-192.png", "/icons/icon-512.png", "/__grok/icon-180.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) =>
        Promise.all(
          SHELL.map((path) =>
            fetch(path, { cache: "no-store", credentials: "same-origin" })
              .then((res) => (res.ok ? cache.put(path, res) : undefined))
              .catch(() => undefined),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_vercel/")) return;

  // Pages: network only, bypassing the HTTP cache, so deploys show up at once;
  // cached shell when offline. A failed or non-ok response never replaces it.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req.url, { cache: "no-store", credentials: "same-origin" })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((cache) => cache.put("/", copy));
          }
          return res;
        })
        .catch(() => caches.match("/").then((hit) => hit || Response.error())),
    );
    return;
  }

  // Hashed build assets and images: cache first.
  if (url.pathname.startsWith("/assets/") || /\.(png|jpe?g|webp|svg|woff2?)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(VERSION).then((cache) => cache.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});
