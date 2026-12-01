// Claude Phone service worker: runs in the background on the phone.
// - "ask" push   -> remember the question; show a notification only if the app isn't on screen.
// - "close" push -> forget it and remove its notification (answered on the PC, or time up).
// - YES / NO tap on a notification -> send the answer straight away, without opening the app.
// - Tap on the notification itself -> open the app.
// No secrets here: each push carries what it needs, encrypted for this phone only.

const STORE = "claude-phone";
const OPEN = "/open-questions";
const MAX_AGE = 11 * 60 * 1000; // the PC stops waiting after 10 minutes

async function readOpen() {
  const r = await (await caches.open(STORE)).match(OPEN);
  const list = r ? await r.json() : [];
  return list.filter(q => Date.now() - (q.at || 0) < MAX_AGE);
}
async function writeOpen(list) {
  await (await caches.open(STORE)).put(OPEN, new Response(JSON.stringify(list)));
}
async function addOpen(d) {
  const list = (await readOpen()).filter(q => q.id !== d.id);
  list.push(d);
  await writeOpen(list);
}
async function removeOpen(id) {
  await writeOpen((await readOpen()).filter(q => q.id !== id));
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(onPush(d));
});

// Small log of the last message received, shown at the bottom of the app (to find problems).
async function logLast(what) {
  try { await (await caches.open(STORE)).put("/last-push", new Response(JSON.stringify({ at: Date.now(), what }))); } catch {}
}

async function onPush(d) {
  try {
    if (d.type === "close") {
      await removeOpen(d.id);
      for (const n of await self.registration.getNotifications({ tag: d.id })) n.close();
      await logLast("close");
    } else if (d.type === "ask") {
      const isOpen = (await readOpen()).some(q => q.id === d.id);
      if (d.remind && !isOpen) { await logLast("reminder skipped (already answered)"); return refreshPages(); }
      if (!d.remind) await addOpen(d);
      if (await appOnScreen()) {
        await logLast("question: shown in the app (app on screen)");
      } else {
        await show(d);
        await logLast("question: notification shown");
      }
    } else {
      await logLast("unknown message");
    }
  } catch (e) {
    await logLast("error: " + (e && e.message || e));
    await show({ ...d, title: d.title || "Claude", body: d.body || "New message" }).catch(() => {});
  }
  await refreshPages();
}

// Is the app on screen right now? Chrome on Android can report a backgrounded app as
// "visible", so the app writes a heartbeat every 2 s while it is really on screen
// (timers stop when it leaves the screen). No fresh heartbeat -> not on screen.
const BEAT = "/app-on-screen";
async function appOnScreen() {
  const r = await (await caches.open(STORE)).match(BEAT);
  const t = r ? Number(await r.text()) : 0;
  return Date.now() - t < 5000;
}

function show(d, extra = "", silent = false) {
  return self.registration.showNotification(d.title || "Claude", {
    body: (extra ? extra + "\n" : "") + (d.body || ""),
    tag: d.id,
    renotify: !silent,
    silent,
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
    n.close(); // the app shows it now
    e.waitUntil(openApp());
  }
});

async function answer(d, ans) {
  try {
    const r = await fetch(`${d.s}/${d.t}-reply`, { method: "POST", body: `${d.id} ${ans}` });
    if (!r.ok) throw new Error(r.status);
    await removeOpen(d.id);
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

// The app asks: "I'm going off screen, put the open questions in the notification bar (quietly)."
self.addEventListener("message", e => {
  if (e.data === "app-hidden") e.waitUntil(showOpenQuietly());
  if (e.data === "selftest") e.waitUntil(new Promise(r => setTimeout(r, 4000)).then(() =>
    self.registration.showNotification("Claude Phone test", {
      body: "If you see this, this phone can show Claude's notifications.",
      tag: "selftest", icon: "icon-192.png", badge: "badge.png", renotify: true,
    })).then(() => logLast("self test: notification shown"), err => logLast("self test error: " + err.message)));
});
async function showOpenQuietly() {
  for (const q of await readOpen()) {
    if (!(await self.registration.getNotifications({ tag: q.id })).length) await show(q, "", true);
  }
}
