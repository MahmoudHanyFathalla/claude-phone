// Claude Phone service worker: runs in the background on the phone.
// - "ask" push   -> show a notification with YES / NO buttons.
// - "close" push -> remove that notification (answered on the PC, or time up).
// - YES / NO tap -> send the answer straight away, without opening the app.
// - Tap on the box itself -> open the app (big buttons + "tell Claude" box).
// No secrets here: each push carries what it needs, encrypted for this phone only.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(onPush(d));
});

async function onPush(d) {
  if (d.type === "close") {
    for (const n of await self.registration.getNotifications({ tag: d.id })) n.close();
  } else if (d.type === "ask") {
    // A reminder only pops again if the question is still open (not answered on the phone yet).
    if (d.remind && !(await self.registration.getNotifications({ tag: d.id })).length) return refreshPages();
    await show(d); // plain text only: Chrome's spam filter flags loud / repeated wording
  }
  await refreshPages();
}

function show(d, extra = "") {
  return self.registration.showNotification(d.title || "Claude", {
    body: (extra ? extra + "\n" : "") + (d.body || ""),
    tag: d.id,
    renotify: true,
    requireInteraction: true,
    icon: "icon-192.png",
    badge: "badge.png",
    actions: [{ action: "yes", title: "Yes" }, { action: "no", title: "No" }],
    data: d,
  });
}

self.addEventListener("notificationclick", e => {
  const n = e.notification;
  const d = n.data || {};
  if (e.action === "yes" || e.action === "no") {
    n.close();
    e.waitUntil(answer(d, e.action));
  } else {
    e.waitUntil(openApp());
  }
});

async function answer(d, ans) {
  try {
    const r = await fetch(`${d.s}/${d.t}-reply`, { method: "POST", body: `${d.id} ${ans}` });
    if (!r.ok) throw new Error(r.status);
  } catch {
    await show(d, "Could not send. Try again."); // put it back so the answer isn't lost
  }
  await refreshPages();
}

async function openApp() {
  const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (wins.length) return wins[0].focus();
  return self.clients.openWindow("./");
}

async function refreshPages() {
  for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) c.postMessage("refresh");
}
