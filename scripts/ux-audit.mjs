// A tour of Tobis on a phone, screen by screen, in French (light), Darija (dark) and English: a
// screenshot of each screen and what can be counted about it, to compare one design change with the
// next. Lower scores are better; every number is explained in the report.
//
//   node scripts/ux-audit.mjs [site] [--cdp=http://127.0.0.1:9222] [--out=folder] [--langs=fr,ar,en]
//
// Measures, for what's on screen:
//   small   touch targets under 44 × 44 px (Apple's minimum; Android asks 48)
//   close   a small target less than 8 px from another (mis-taps)
//   tiny    text under 13 px
//   cut     text cut off by its box ("…")
//   words   words visible: how much reading the screen asks for
const args = process.argv.slice(2);
const opt = (k, d) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const SITE = args.find((a) => !a.startsWith("--")) ?? "http://127.0.0.1:4173/";
const CDP = opt("cdp", "http://127.0.0.1:9222");
const OUT = opt("out", "ux-audit");
const LANGS = opt("langs", "fr,ar,en").split(",");
const { writeFileSync, mkdirSync } = await import("node:fs");
mkdirSync(OUT, { recursive: true });

const TALBORJT = [-9.5981, 30.4202];
const DCHEIRA = [-9.53, 30.395];
const TRIP = `#from=${TALBORJT.join(",")},Talborjt&to=${DCHEIRA.join(",")},Dcheira`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const version = await (await fetch(`${CDP}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject, method });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  const p = m.id && pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}`));
  else p.resolve(m.result);
};
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));

// Measured in the page: what's on screen, and what's wrong with it.
const MEASURE = () => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) return null;
    // Under the sheet (the map behind it) doesn't count.
    const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
    const top = document.elementFromPoint(x, y);
    if (top && !el.contains(top) && !top.contains(el)) return null;
    return r;
  };
  const label = (el) => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || el.className || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
  const targets = [...document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=switch], [role=tab], [role=link], summary")]
    .filter((el) => !el.closest(".maplibregl-canvas-container") && !el.disabled)
    .map((el) => ({ el, r: vis(el) }))
    .filter((t) => t.r);
  // A link inside a sentence is read, then tapped: it's measured apart.
  // The map's credit links are legal text, 32px tall (above WCAG's 24): measured apart too.
  const inline = (el) => !!el.closest(".maplibregl-ctrl-attrib-inner") || el.tagName === "A" && el.parentElement && /^(P|SPAN|SMALL|LI)$/.test(el.parentElement.tagName) && el.parentElement.textContent.trim().length > el.textContent.trim().length + 10;
  // A field inside its label: the whole label is what the finger hits.
  const hit = (t) => { const l = t.el.closest("label"); return l && t.el.tagName === "INPUT" ? { el: l, r: l.getBoundingClientRect() } : t; };
  targets.forEach((t, i) => (targets[i] = hit(t)));
  const small = targets.filter((t) => !inline(t.el) && (t.r.width < 44 || t.r.height < 44)).map((t) => `${label(t.el)} (${Math.round(t.r.width)}×${Math.round(t.r.height)})`);
  const close = [];
  for (let i = 0; i < targets.length; i++)
    for (let j = i + 1; j < targets.length; j++) {
      const a = targets[i], b = targets[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // Two full-size targets side by side (list rows, a segmented control) are a normal pattern:
      // only a small target next to another invites the wrong tap.
      const big = (r) => r.width >= 44 && r.height >= 44;
      if (big(a.r) && big(b.r)) continue;
      const gx = Math.max(a.r.left, b.r.left) - Math.min(a.r.right, b.r.right), gy = Math.max(a.r.top, b.r.top) - Math.min(a.r.bottom, b.r.bottom);
      if (Math.max(gx, gy) < 8) close.push(`${label(a.el)} ↔ ${label(b.el)}`);
    }
  const tiny = new Set(), cut = new Set();
  let words = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    const text = n.textContent.trim();
    if (!text || !el || el.closest(".maplibregl-canvas-container, script, style")) continue;
    if (!vis(el)) continue;
    words += text.split(/\s+/).length;
    if (parseFloat(getComputedStyle(el).fontSize) < 13) tiny.add(`${text.slice(0, 30)} (${getComputedStyle(el).fontSize})`);
  }
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && vis(el)) cut.add(el.textContent.trim().slice(0, 40));
  }
  return { small, close: close.slice(0, 30), tiny: [...tiny], cut: [...cut], words, targets: targets.length };
};

// The "all lines" row, in each language (src/i18n.ts allLines).
const { readFileSync } = await import("node:fs");
const i18n = readFileSync(new URL("../src/i18n.ts", import.meta.url), "utf8");
const ALL_LINES = Object.fromEntries(["fr", "ar", "en"].map((l) => [l, new RegExp(`allLines: \\{[^}]*${l}: "([^"]+)"`).exec(i18n)?.[1]]));

const report = [];
for (const lang of LANGS) {
  const scheme = lang === "ar" ? "dark" : "light";
  const { browserContextId } = await send("Target.createBrowserContext", { disposeOnDetach: true });
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId: s } = await send("Target.attachToTarget", { targetId, flatten: true });
  for (const d of ["Page", "Runtime"]) await send(`${d}.enable`, {}, s);
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const R = Date, d = new R(); const shift = new R(d.getFullYear(), d.getMonth(), d.getDate(), 10, 0).getTime() - R.now(); class F extends R { constructor(...a) { a.length ? super(...a) : super(R.now() + shift); } static now() { return R.now() + shift; } } globalThis.Date = F; try { localStorage.setItem("lang", ${JSON.stringify(lang)}); } catch {} })();` }, s);
  await send("Browser.grantPermissions", { origin: new URL(SITE).origin, browserContextId, permissions: ["geolocation"] });
  await send("Emulation.setGeolocationOverride", { latitude: TALBORJT[1], longitude: TALBORJT[0], accuracy: 10 }, s);
  await send("Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 2, mobile: true }, s);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, s);
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }] }, s);

  const run = async (fn, ...a) => {
    const r = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true, userGesture: true }, s);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (what, fn, ms = 25000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await run(fn).catch(() => undefined);
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(200);
    }
  };
  let visit = 0;
  const open = async (url) => {
    // A different address each time: only the part after # changing wouldn't reload the page.
    url = url.replace("?ux", `?ux${++visit}`);
    await run(() => ((window.__old = true), true)).catch(() => {});
    await send("Page.navigate", { url }, s);
    await until("the app", () => !window.__old && document.querySelector(".sheet-body .planner, .sheet-body .view-head, .sheet-body .empty-state") && document.readyState === "complete");
    await run(() => document.fonts.ready.then(() => true));
  };
  const click = (sel, text) => run((sel, text) => {
    const el = [...document.querySelectorAll(sel)].find((e) => (!text || e.textContent.includes(text)) && e.getClientRects().length > 0);
    if (!el) throw new Error(`nothing to click: ${sel} ${text ?? ""}`);
    el.click();
    return true;
  }, sel, text);
  const capture = async (screen) => {
    // The first screen waits for the map's names to load too.
    await sleep(screen === "home" ? 3000 : 900);
    await run(() => (document.getAnimations().forEach((a) => a.finish()), true));
    const m = await run(MEASURE);
    const shot = await send("Page.captureScreenshot", { format: "png" }, s);
    const file = `${OUT}/${lang}-${screen}.png`;
    writeFileSync(file, Buffer.from(shot.data, "base64"));
    report.push({ lang, screen, ...m });
    console.log(`${lang} ${screen.padEnd(10)} small ${String(m.small.length).padStart(2)} · close ${String(m.close.length).padStart(2)} · tiny ${String(m.tiny.length).padStart(2)} · cut ${String(m.cut.length).padStart(2)} · words ${m.words}`);
  };
  const tours = [
    ["home", async () => open(SITE + "?ux")],
    ["search", async () => {
      await run(() => (document.querySelector(".sheet-body input")?.focus(), true));
      await until("search", () => document.querySelector(".sheet.view-search .sheet-body input"));
      await run(() => { const i = document.querySelector(".sheet.view-search .sheet-body input"); i.value = "dch"; i.dispatchEvent(new Event("input", { bubbles: true })); return true; });
    }],
    ["results", async () => { await open(SITE + "?ux" + TRIP); await until("options", () => document.querySelectorAll(".option").length); }],
    ["trip", async () => { await click(".option"); await until("trip", () => document.querySelector(".trip-start")); }],
    ["ride", async () => { await click(".trip-start .btn-primary"); await until("ride", () => document.querySelector(".ride")); }],
    ["lines", async () => { await open(SITE + "?ux"); await click(".sheet-body .row", ALL_LINES[lang]); await until("lines", () => document.querySelectorAll(".sheet-body .row").length > 30); }],
    ["line", async () => { await run(() => ([...document.querySelectorAll(".sheet-body .row")].find((r) => r.querySelector(".badge")).click(), true)); await until("line", () => document.querySelector(".line")); }],
    ["stop", async () => { await click(".line .row"); await until("stop", () => document.querySelector(".stop")); }],
    ["report", async () => { await click(".report-open"); await until("report", () => document.querySelector("dialog[open]")); }],
    ["settings", async () => { await open(SITE + "?ux"); await click(".map-btn"); await until("settings", () => document.querySelector(".setting-list")); }],
    ["help", async () => { await click(".cta"); await until("help", () => document.querySelector(".help, .sheet-body details, .sheet-body h3")); }],
  ];
  for (const [screen, go] of tours) {
    try {
      await go();
      await capture(screen);
    } catch (err) {
      console.log(`${lang} ${screen}: couldn't reach it (${err.message})`);
    }
  }
  await send("Target.closeTarget", { targetId });
}
ws.close();
const total = (k) => report.reduce((n, r) => n + (Array.isArray(r[k]) ? r[k].length : r[k]), 0);
const score = total("small") * 3 + total("close") * 2 + total("tiny") + total("cut") * 2;
writeFileSync(`${OUT}/report.json`, JSON.stringify({ score, totals: { small: total("small"), close: total("close"), tiny: total("tiny"), cut: total("cut"), words: total("words") }, screens: report }, null, 2));
console.log(`\nscore ${score} (small ×3, close ×2, tiny ×1, cut ×2; lower is better) · words ${total("words")} · ${OUT}/report.json`);
process.exit(0);
