/* Placar — service worker
   Concha do app em cache e, quando o servidor não responde, a última leitura
   de cada dia. Assim o app abre mesmo com o computador desligado ou o túnel
   trocado. */

const VERSION = "placar-v19";
const DATA = "placar-data-v1";
const SHELL = [
  "/",
  "/index.html",
  "/styles.css?v=19",
  "/app.js?v=19",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== VERSION && key !== DATA).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

/* Cópia marcada: o app sabe que o dado veio do cache e avisa na tela. */
async function offlineCopy(response) {
  const body = await response.arrayBuffer();
  const headers = new Headers(response.headers);
  headers.set("x-placar-offline", "1");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

async function apiWithFallback(request) {
  const cache = await caches.open(DATA);
  const hit = await cache.match(request);

  // Sem rede no aparelho: nem tenta, vai direto na cópia guardada.
  if (self.navigator && self.navigator.onLine === false && hit) return offlineCopy(hit);

  const controller = new AbortController();
  // Vídeos e detalhes podem levar ~10s na fonte: o corte é folgado.
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(request, { signal: controller.signal });
    if (response.ok) cache.put(request, response.clone()).catch(() => {});
    return response;
  } catch {
    if (hit) return offlineCopy(hit);
    return new Response(JSON.stringify({ error: "Sem conexão com o servidor.", offline: true }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "x-placar-offline": "1" },
    });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Escudos e logos vêm de outro domínio. Cache próprio para não rebaixar a
  // mesma imagem a cada abertura e evitar o "pisca" na lista.
  if (url.hostname === "storage.lsmedia1.com") {
    event.respondWith(
      caches.open(VERSION).then((cache) => cache.match(request).then((hit) => hit || fetch(request).then((response) => {
        if (response.ok) cache.put(request, response.clone()).catch(() => {});
        return response;
      }))),
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Eventos ao vivo não passam pelo cache.
  if (url.pathname === "/api/stream") return;

  // Dados: rede primeiro, cache como reserva (e cópia para a próxima queda).
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(apiWithFallback(request));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // 502/530 = túnel fora do ar; a concha guardada é melhor que a
          // página de erro do Cloudflare.
          if (!response.ok && response.status >= 500) throw new Error(`HTTP ${response.status}`);
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put("/index.html", copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match("/index.html").then((hit) => hit || caches.match("/"))),
    );
    return;
  }

  // Arquivos do app: rede primeiro (para refletir atualizações), cache como reserva.
  if (/\.(png|svg|ico|webp|jpe?g)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then((hit) => hit || fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })),
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request).then((hit) => hit || caches.match("/index.html"))),
  );
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Placar", body: event.data ? event.data.text() : "" };
  }
  const options = {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url: data.url || "/" },
    vibrate: [90, 40, 90],
  };
  if (data.tag) {
    options.tag = data.tag;
    options.renotify = true;
  }
  event.waitUntil(self.registration.showNotification(data.title || "Placar", options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (client.url === target && "focus" in client) return client.focus();
    }
    if (self.clients.openWindow) return self.clients.openWindow(target);
    return null;
  })());
});
