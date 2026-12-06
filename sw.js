/**
 * Service worker: cho phép cài trang như ứng dụng và mở được giao diện khi mạng chập chờn.
 * - Chỉ xử lý file của chính trang (HTML/CSS/JS/biểu tượng). KHÔNG đụng tới API backend:
 *   trạng thái thiết bị và lệnh bật/tắt luôn đi thẳng ra mạng, không bao giờ lấy từ bộ nhớ đệm.
 * - Ưu tiên mạng: có mạng thì luôn lấy bản mới nhất, mất mạng mới dùng bản đã lưu.
 */
const CACHE = "tuya-home-shell-v1";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    } catch (e) {
      const cached = await caches.match(req, { ignoreSearch: req.mode === "navigate" });
      if (cached) return cached;
      throw e;
    }
  })());
});
