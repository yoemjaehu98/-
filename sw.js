// 화면 파일을 휴대폰에 저장해서 인터넷이 없어도 사이트가 열리게 합니다.
// 여행 데이터와 토큰은 여기서 다루지 않습니다.
"use strict";

const CACHE = "trip-shell-v1";
const FILES = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"];
const URLS = new Set(FILES.map((f) => new URL(f, self.location).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: "no-cache" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("trip-shell-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// 새 파일을 먼저 받아 보고, 4초 안에 안 오면 저장해 둔 파일을 씁니다.
self.addEventListener("fetch", (event) => {
  const url = event.request.url.split(/[?#]/)[0];
  if (event.request.method !== "GET" || !URLS.has(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(url);
    const fresh = fetch(url, { cache: "no-cache" }).then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      event.waitUntil(cache.put(url, response.clone()));
      return response;
    });
    if (!saved) return fresh;
    const slow = new Promise((resolve) => { setTimeout(() => resolve(saved), 4000); });
    return Promise.race([fresh.catch(() => saved), slow]);
  })());
});
