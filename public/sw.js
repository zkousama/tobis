// Offline cache. The build stamps VERSION below and writes precache.json.
const VERSION = "__VERSION__";
const CACHE = `agadir-bus-${VERSION}`;
const channel = new BroadcastChannel("offline");
let progress = { done: 0, total: 1 };

const scopeUrl = (p) => new URL(p, self.registration.scope).href;

// Browsers refuse a redirected response for a page load ("a response served by
// the service worker has redirections"). Store and serve a clean copy instead.
async function clean(res) {
  if (!res.redirected) return res;
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

const listUrl = scopeUrl("precache.json");
/** This version's files, as saved with them. */
const savedList = async (cache) => (await cache.match(listUrl))?.json().catch(() => null);

/** Files already on the phone from older versions, by address and fingerprint, and whether it had the whole map. */
async function onPhone(list) {
  const kept = new Map();
  let wholeMap = false;
  for (const name of await caches.keys()) {
    if (!name.startsWith("agadir-bus-") || name === CACHE) continue;
    const old = await caches.open(name);
    const prev = await savedList(old);
    if (!prev?.hashes) continue;
    const have = new Set((await old.keys()).map((r) => r.url));
    // Never the page itself: it is tiny, and its saved copy carries the old headers (the security policy).
    prev.files.forEach((f, i) => f !== "./" && have.has(scopeUrl(f)) && kept.set(`${scopeUrl(f)} ${prev.hashes[i]}`, () => old.match(scopeUrl(f))));
    if (prev.later && prev.later.every((f) => have.has(scopeUrl(f)))) wholeMap = true;
    // Older versions kept the map and the streets in one file each: cut from that, not downloaded again.
    for (const w of list.was ?? []) {
      const i = prev.files.indexOf(w.file);
      if (i < 0 || !have.has(scopeUrl(w.file))) continue;
      if (w.cut) wholeMap = true;
      if (prev.hashes[i] !== w.hash) continue;
      let blob;
      w.into.forEach((f, k) =>
        kept.set(`${scopeUrl(f)} ${list.hashes[list.files.indexOf(f)]}`, async () => {
          const whole = await (blob ??= old.match(scopeUrl(w.file)).then((r) => r.blob()));
          return new Response(w.cut ? whole.slice(k * w.cut, (k + 1) * w.cut) : whole, { headers: { "content-type": "application/octet-stream" } });
        }),
      );
    }
  }
  return { kept, wholeMap };
}

/** Saves files that aren't yet, from the phone where it has them, else downloaded. */
async function save(cache, files, kept, map) {
  progress = { done: 0, total: files.length };
  const have = new Set((await cache.keys()).map((r) => r.url));
  // Small files first so the app is usable while the bigger ones download.
  const queue = [...files].sort((a, b) => a.size - b.size);
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const { f, u, hash } = queue[next++];
      if (!have.has(u)) {
        const copy = await kept?.get(`${u} ${hash}`)?.();
        if (copy) await cache.put(u, copy);
        else
          for (let attempt = 0; ; attempt++) {
            try {
              const res = await fetch(u, { cache: "no-cache" });
              if (!res.ok) throw new Error(`${res.status}`);
              // A host can answer a missing file with the page itself.
              if (f !== "./" && /text\/html/.test(res.headers.get("content-type") ?? "")) throw new Error(`no ${f}`);
              await cache.put(u, await clean(res));
              break;
            } catch (err) {
              if (attempt >= 3) throw err;
              await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
            }
          }
      }
      progress.done++;
      channel.postMessage({ type: "progress", ...progress, map });
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}
const filesOf = (list, pick) => list.files.map((f, i) => ({ f, u: scopeUrl(f), size: list.sizes[i], hash: list.hashes?.[i] })).filter(pick);

async function precache() {
  const list = await (await fetch(scopeUrl(`precache.json?v=${VERSION}`), { cache: "no-store" })).json();
  const cache = await caches.open(CACHE);
  await cache.put(listUrl, new Response(JSON.stringify(list), { headers: { "content-type": "application/json" } }));
  const { kept, wholeMap } = await onPhone(list);
  const later = new Set(list.later);
  // The map's street detail waits for the rider's word, unless this phone already keeps it; the parts it has
  // looked at come along.
  await save(cache, filesOf(list, ({ f, u, hash }) => !later.has(f) || wholeMap || kept.has(`${u} ${hash}`)), kept);
}

let savingMap;
/** The rest of the map, once the rider asked for it or the phone is on Wi-Fi. What came down stays if it stops. */
function saveMap() {
  savingMap ??= (async () => {
    const cache = await caches.open(CACHE);
    const list = await savedList(cache);
    const later = new Set(list?.later);
    if (later.size) await save(cache, filesOf(list, ({ f }) => later.has(f)), undefined, "saving");
  })()
    .catch(() => {})
    .finally(() => {
      savingMap = undefined;
      return tellStatus();
    });
  return savingMap;
}

/** What this phone has: the files the app needs, and whether the whole map is there. */
async function tellStatus() {
  if (savingMap) return channel.postMessage({ type: "progress", ...progress, map: "saving" });
  const cache = await caches.open(CACHE);
  const list = await savedList(cache);
  if (!list) return;
  const have = new Set((await cache.keys()).map((r) => r.url));
  const later = new Set(list.later);
  const needed = filesOf(list, ({ f }) => !later.has(f));
  const map = [...later].every((f) => have.has(scopeUrl(f))) ? "yes" : "no";
  channel.postMessage({ type: "progress", done: needed.filter(({ u }) => have.has(u)).length, total: needed.length, map });
}

// A new version waits until the page says it's a good moment (at launch, or
// when the rider taps "reload"), so an open page never loses its files mid-trip.
self.addEventListener("install", (e) => {
  e.waitUntil(precache());
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("agadir-bus-") && k !== CACHE) await caches.delete(k);
      await self.clients.claim();
      await tellStatus();
    })(),
  );
});

self.addEventListener("message", (e) => {
  if (e.data?.type === "skipWaiting") self.skipWaiting();
  if (e.data?.type === "status") e.waitUntil(tellStatus());
  if (e.data?.type === "saveMap") e.waitUntil(saveMap());
});

const MAP_DIR = scopeUrl("basemap/");

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const key = url.origin + url.pathname;
      if (req.mode === "navigate") {
        // App shell first: opens instantly with no signal. Updates arrive with a new worker.
        const shell = await cache.match(scopeUrl("./"));
        if (shell) return clean(shell);
        return fetch(req);
      }
      const hit = await cache.match(key, { ignoreSearch: true });
      if (hit) return clean(hit);
      const res = await fetch(req);
      // A part of the map that was looked at is there next time, signal or not.
      if (key.startsWith(MAP_DIR) && res.status === 200 && !/text\/html/.test(res.headers.get("content-type") ?? "")) e.waitUntil(cache.put(key, res.clone()).catch(() => {}));
      return res;
    })(),
  );
});
