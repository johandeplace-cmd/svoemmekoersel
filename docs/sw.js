// Version 202701020200
// Service worker: viser push-beskeder og åbner appen, når man trykker på dem.
// Den gemmer ikke noget offline, så appen altid er den nyeste version.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Svømmekørsel", {
    body: d.body || "", tag: d.tag, icon: "ikoner/ikon-192.png", badge: "ikoner/badge-96.png", data: { url: d.url || "#plan" },
  }));
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const u = e.notification.data?.url || "";
  const url = /^https?:/.test(u) ? u : new URL("./" + u, self.registration.scope).href;
  const side = url.includes("side.html");
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(l => {
    for (const c of l) if (c.url.startsWith(self.registration.scope) && c.url.includes("side.html") === side) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
