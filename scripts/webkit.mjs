// Safari's engine (Playwright WebKit) as an iPhone, on the screens that show line badges and icons:
// fails when an icon or badge renders at the wrong size, the way iOS Safari once stretched the Trambus badge.
//   node scripts/webkit.mjs <site> [screenshot dir]
// Needs playwright-core and its WebKit (`playwright-core install webkit`); PLAYWRIGHT_CORE may point at the package.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [SITE = "http://127.0.0.1:4175/", OUT] = process.argv.slice(2);
const pkg = process.env.PLAYWRIGHT_CORE ? pathToFileURL(process.env.PLAYWRIGHT_CORE + "/index.mjs").href : "playwright-core";
const { webkit, devices } = await import(pkg);
if (OUT) mkdirSync(OUT, { recursive: true });

const QORTOBA = { latitude: 30.39705, longitude: -9.54485 };
const BRT = "#from=-9.6058,30.4214,Wilaya&to=-9.5641,30.4120,Al%20Fidiya";
// 10:00 every day, so the Trambus runs whatever time the check starts.
const CLOCK = `(() => { const R = Date, d = new R(); const shift = new R(d.getFullYear(), d.getMonth(), d.getDate(), 10, 0).getTime() - R.now(); class F extends R { constructor(...a) { a.length ? super(...a) : super(R.now() + shift); } static now() { return R.now() + shift; } } globalThis.Date = F; })();`;

// Every visible icon and badge: icons square (the Trambus one 4:3), badges no wider than a line name needs,
// the Trambus badge as tall as a bus badge of the same size.
const MEASURE = () => {
  const seen = (e) => e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0;
  const bad = [];
  const name = (e) => (e.closest(".badge, .map-line, .brt-tile, .row, button")?.textContent ?? "").trim().slice(0, 20);
  for (const e of document.querySelectorAll("span.icon")) {
    if (!seen(e)) continue;
    const { width: w, height: h } = e.getBoundingClientRect();
    const want = e.classList.contains("icon-trambus") ? (h * 4) / 3 : h;
    if (Math.abs(w - want) > 1.5 || h > 40) bad.push(`icon ${e.className} "${name(e)}" is ${w.toFixed(1)}×${h.toFixed(1)}`);
  }
  const height = {};
  for (const e of document.querySelectorAll(".badge")) {
    if (!seen(e)) continue;
    const { width: w, height: h } = e.getBoundingClientRect();
    if (w > 120) bad.push(`badge "${name(e)}" is ${w.toFixed(0)} px wide`);
    const size = e.classList.contains("badge-sm") ? "sm" : e.classList.contains("badge-lg") ? "lg" : "md";
    (height[size] ??= new Set()).add(Math.round(h));
  }
  for (const [size, hs] of Object.entries(height)) if (Math.max(...hs) - Math.min(...hs) > 1) bad.push(`${size} badges differ in height: ${[...hs].join(", ")} px`);
  for (const e of document.querySelectorAll(".map-line")) {
    if (seen(e) && e.getBoundingClientRect().width > 90) bad.push(`map line tag "${name(e)}" is ${e.getBoundingClientRect().width.toFixed(0)} px wide`);
  }
  // A chip holding only a line tag (where you get on): the tag in its middle.
  for (const body of document.querySelectorAll(".map-chip-body")) {
    const tags = body.querySelectorAll(".map-line");
    if (!seen(body) || tags.length !== 1 || body.textContent.trim() !== tags[0].textContent.trim()) continue;
    const b = body.getBoundingClientRect(), t = tags[0].getBoundingClientRect();
    if (Math.abs(t.left - b.left - (b.right - t.right)) > 1.5) bad.push(`line tag "${name(tags[0])}" sits off-centre in its chip: ${(t.left - b.left).toFixed(1)} px left, ${(b.right - t.right).toFixed(1)} px right`);
  }
  const counted = document.querySelectorAll("span.icon, .badge, .map-line").length;
  return { bad, counted, trambus: [...document.querySelectorAll(".icon-trambus")].filter(seen).length };
};

let failed = 0;
for (const lang of ["en", "ar"]) {
  // A fresh profile each time: WebKit's own contexts share service workers, which a first visit never has.
  const dir = mkdtempSync(join(tmpdir(), "webkit-"));
  const context = await webkit.launchPersistentContext(dir, { ...devices["iPhone 15"], geolocation: QORTOBA, permissions: ["geolocation"], reducedMotion: "reduce" });
  await context.addInitScript(CLOCK);
  await context.addInitScript(`try { localStorage.setItem("lang", ${JSON.stringify(lang)}); } catch {}`);
  const page = context.pages()[0] ?? (await context.newPage());
  let visit = 0; // a new address each time: the same one again only changes the hash, which a fresh visit never does
  const ready = () => page.waitForSelector(".sheet-body .planner, .sheet-body .view-head, .sheet-body .option", { timeout: 30000 });
  const lines = async () => {
    await page.goto(SITE);
    await ready();
    await page.locator(".sheet-body .row").filter({ hasText: /\b(lines|lignes)\b|الخطوط/i }).first().click();
    await page.waitForFunction(() => document.querySelectorAll(".sheet-body .row").length > 30);
  };
  const brt = async () => {
    await page.goto(`${SITE}?webkit${++visit}${BRT}`);
    await page.waitForSelector(".option .badge-brt", { timeout: 30000 });
  };
  const screens = {
    lines,
    trambus: async () => {
      await lines();
      await page.evaluate(() => document.querySelector(".sheet-body .brt-tile").closest("button, .row").click());
      await page.waitForSelector(".line");
    },
    results: brt,
    trip: async () => {
      await brt();
      await page.evaluate(() => [...document.querySelectorAll("button.option")].find((o) => o.querySelector(".badge-brt")).click());
      await page.waitForSelector(".trip-start");
    },
  };
  for (const [screen, go] of Object.entries(screens)) {
    const label = `${screen} (${lang})`;
    try {
      await go();
      await page.waitForTimeout(1200);
      const { bad, counted, trambus } = await page.evaluate(MEASURE);
      if (!trambus) bad.push("no Trambus icon on screen");
      if (OUT) await page.screenshot({ path: `${OUT}/${screen}-${lang}.png` });
      console.log(`${bad.length ? "FAIL" : "ok  "} ${label}: ${counted} icons and badges, ${trambus} Trambus`);
      for (const b of bad) console.log(`       ${b}`);
      failed += bad.length ? 1 : 0;
    } catch (e) {
      console.log(`FAIL ${label}: ${e.message.split("\n")[0]}`);
      if (OUT) await page.screenshot({ path: `${OUT}/${screen}-${lang}-failed.png` }).catch(() => {});
      failed++;
    }
  }
  await context.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
