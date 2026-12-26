import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
// @ts-expect-error: a plain .js Pages Function
import { clean, onRequestPost, onRequestGet } from "../functions/api/crashes.js";
import { browser, crashed, flush, what, where } from "../src/crashes.ts";

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("migrations/0004_crashes.sql", "utf8"));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    run: () => db.prepare(sql).run(...(args as [])),
    all: () => ({ results: db.prepare(sql).all(...(args as [])) }),
  });
  return { prepare: (sql: string) => stmt(sql), batch: async (all: { run(): unknown }[]) => all.map((x) => x.run()), db };
}
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const post = (env: object, body: unknown) => onRequestPost({ request: new Request("https://x/api/crashes", { method: "POST", body: JSON.stringify(body) }), env });
const crash = { d: day(0), av: "8e74f3f", b: "iOS 17", e: "TypeError: undefined is not an object (evaluating 'a.ll')", at: "index-BaaXZU8h.js:1:23456" };

test("what broke is said without what a rider typed, where they are or an address's details", () => {
  let json: unknown;
  try {
    JSON.parse('{"q": rue 20 Août');
  } catch (e) {
    json = e;
  }
  for (const [err, not] of [
    [json, /20|Ao/],
    [new TypeError("Failed to fetch dynamically imported module: https://tobis.pages.dev/assets/map-WSBre5qr.js?x=1#from=-9.59,30.42,Talborjt"), /https|30\.42|Talborjt/],
    [new RangeError("bad place -9.598100, 30.420200 حي السلام"), /9\.5|30\.4|[^\x20-\x7e]/],
    ["plain words", /\n/],
    [undefined, /\n/],
  ] as const) {
    const e = what(err);
    assert.doesNotMatch(e, not);
    // The server takes everything the app sends.
    assert.ok(clean({ ...crash, e }), `refused: ${e}`);
  }
  assert.equal(what(new TypeError("Cannot read properties of undefined (reading 'll')")), "TypeError: Cannot read properties of undefined (reading 'll')");
  assert.match(what(new TypeError("Failed to fetch dynamically imported module: https://tobis.pages.dev/assets/map-WSBre5qr.js")), /module: map-WSBre5qr\.js$/);
});

test("where it broke is a place in our own files, or nothing", () => {
  const err = new Error("x");
  err.stack = "Error: x\n    at o (chrome-extension://abc/inject.js:1:2)\n    at t (https://tobis.pages.dev/assets/index-BaaXZU8h.js:1:23456)";
  assert.equal(where(err), "index-BaaXZU8h.js:1:23456");
  err.stack = "Error: x\n    at o (chrome-extension://abc/inject.js:1:2)";
  assert.equal(where(err), undefined);
  assert.equal(where(undefined, "https://tobis.pages.dev/assets/map-WSBre5qr.js", 1, 9), "map-WSBre5qr.js:1:9");
  assert.equal(where(undefined, "https://tobis.pages.dev/", 1, 9), undefined);
});

test("the kind of browser, no finer", () => {
  for (const [ua, kind] of [
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", "iOS 17"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1", "iOS 16"],
    ["Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36", "Android Chrome 142"],
    ["Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36", "Android Samsung 28"],
    ["Mozilla/5.0 (Android 14; Mobile; rv:144.0) Gecko/144.0 Firefox/144.0", "Android Firefox 144"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "desktop Safari 18"],
    ["curl/8", "other"],
  ]) {
    assert.equal(browser(ua), kind);
    assert.ok(clean({ ...crash, b: kind }));
  }
});

test("a phone notes each crash once a day, keeps it with no signal, and stays quiet when it's one of ours", async () => {
  const store = new Map<string, string>();
  let online = false;
  let answer = new Response('{"kept":1}');
  const sent: { v: number; items: unknown[] }[] = [];
  const realFetch = globalThis.fetch;
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, String(v)), removeItem: (k: string) => store.delete(k) } });
  Object.defineProperty(globalThis.navigator, "onLine", { get: () => online, configurable: true });
  globalThis.fetch = (async (_u: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body))), answer.clone())) as typeof fetch;
  try {
    const at = "index-BaaXZU8h.js:1:2";
    await crashed(new TypeError("a"), at);
    await crashed(new TypeError("a"), at); // the same again, a loop say
    assert.equal(sent.length, 0);
    online = true;
    // The server's down, or the page is served in its place: kept.
    answer = new Response("<!doctype html>");
    assert.equal(await flush(), false);
    answer = new Response('{"kept":1,"dropped":0}');
    assert.equal(await flush(), true);
    assert.equal(sent.at(-1)!.items.length, 1);
    const n = sent.length;
    assert.equal(await flush(), false); // nothing left
    await crashed(new TypeError("Failed to fetch"), at); // no signal isn't a crash
    await crashed(new Error("elsewhere"), undefined); // not in our files
    assert.equal(sent.length, n);
    for (let i = 0; i < 9; i++) await crashed(new Error(`kind ${"abcdefghi"[i]}`), at);
    assert.equal(sent.length, n + 4, "5 a day at most, the first included");
    await crashed(new Error("next day"), at, Date.now() + 86_400_000);
    assert.equal(sent.length, n + 5);
    store.clear();
    store.set("notCounted", "1");
    await crashed(new Error("mine"), at);
    assert.equal(sent.length, n + 5);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("crashes are counted per day, version and browser, made-up ones are capped, and only the owner reads them", async () => {
  const env = { DB: d1(), TIMES_KEY: "k".repeat(32) };
  assert.deepEqual(await (await post(env, { v: 1, items: [crash, { ...crash, ip: "1.2.3.4", id: "x" }, { ...crash, e: 'said "rue 20"' }] })).json(), { kept: 2, dropped: 1 });
  assert.deepEqual(env.DB.db.prepare("SELECT * FROM crashes").all().map((r) => ({ ...r })), [{ day: day(0), version: "8e74f3f", browser: "iOS 17", what: crash.e, place: crash.at, n: 2 }]);
  for (const off of [{ d: day(40) }, { d: day(-3) }, { b: "Mozilla/5.0" }, { at: "https://x/y.js:1:1" }, { e: "" }, { e: "x".repeat(141) }, { e: "at 30.42" }, { e: "حي" }, { av: "v1" }]) assert.equal(clean({ ...crash, ...off }), null, JSON.stringify(off));
  assert.ok(clean({ ...crash, av: undefined, at: "start" }));
  assert.equal((await post(env, { v: 2, items: [] })).status, 400);
  assert.equal((await post(env, { v: 1, items: Array(21).fill(crash) })).status, 400);
  // 300 different ones fill the day; one already listed still counts.
  const id = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));
  for (let i = 0; i < 320; i += 20) await post(env, { v: 1, items: Array.from({ length: 20 }, (_, k) => ({ ...crash, e: `made up ${id(i + k)}` })) });
  await post(env, { v: 1, items: [crash] });
  const count = (sql: string) => Number(Object.values(env.DB.db.prepare(sql).get()!)[0]);
  assert.equal(count("SELECT COUNT(*) FROM crashes"), 300);
  assert.equal(count("SELECT n FROM crashes WHERE what LIKE 'TypeError%'"), 3);
  const get = (key?: string) => onRequestGet({ request: new Request("https://x/api/crashes", { headers: key ? { authorization: `Bearer ${key}` } : {} }), env });
  assert.equal((await get()).status, 401);
  assert.equal((await get("wrong")).status, 401);
  assert.equal((await (await get("k".repeat(32))).json()).items.length, 300);
});
