// Cache the anonymous home shell and its immutable build assets. Audio,
// collection membership and account data remain in their existing stores.
const CACHE = "shubhu-shell-v2";
const OFFLINE_URL = "/offline.html";
const SHELL_URL = "/";
const PLACEHOLDER_URL = "/placeholder.svg";
const isStaticAsset = url => url.origin === self.location.origin && url.pathname.startsWith("/_next/static/");

async function cacheShell(cache) {
  const response = await fetch(SHELL_URL, { credentials: "omit", cache: "reload" });
  if (!response.ok || !response.headers.get("Content-Type")?.includes("text/html")) return;
  const markup = await response.clone().text();
  const dependencies = [...new Set(
    Array.from(markup.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g), match => match[1]),
  )];
  await cache.addAll(dependencies);
  await cache.put(SHELL_URL, response);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async cache => {
        await cache.addAll([OFFLINE_URL, PLACEHOLDER_URL]);
        await cacheShell(cache).catch(() => {});
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("shubhu-shell-") && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(async () => {
      const cache = await caches.open(CACHE);
      return (url.pathname === "/" && await cache.match(SHELL_URL)) ||
        await cache.match(OFFLINE_URL) || Response.error();
    }));
  } else if (isStaticAsset(url) || (url.origin === self.location.origin && url.pathname === PLACEHOLDER_URL)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const existing = await cache.match(event.request);
      if (existing) return existing;
      const response = await fetch(event.request);
      if (response.ok) await cache.put(event.request, response.clone()).catch(() => {});
      return response;
    })());
  }
});
