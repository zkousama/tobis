import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
// @ts-expect-error: a plain .js Pages Function
import { clean, onRequestPost, onRequestGet } from "../functions/api/opens.js";

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("migrations/0003_opens.sql", "utf8"));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    run: () => db.prepare(sql).run(...(args as [])),
    all: () => ({ results: db.prepare(sql).all(...(args as [])) }),
  });
  return { prepare: (sql: string) => stmt(sql), db };
}
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const post = (env: object, body: unknown) => onRequestPost({ request: new Request("https://x/api/opens", { method: "POST", body: JSON.stringify(body) }), env });

test("the daily count adds 1 per tick, by day, language and installed, and keeps nothing else", async () => {
  const env = { DB: d1() };
  for (const x of [{ lang: "fr", inst: true }, { lang: "fr", inst: true }, { lang: "ar", inst: false }]) {
    const res = await post(env, { v: 1, d: day(0), ...x, ip: "1.2.3.4", id: "device-1", ll: [-9.6, 30.4] });
    assert.equal(res.status, 200);
  }
  const rows = env.DB.db.prepare("SELECT * FROM opens ORDER BY lang").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { day: day(0), lang: "ar", installed: 0, n: 1 },
    { day: day(0), lang: "fr", installed: 1, n: 2 },
  ]);
});

test("a tick that's off is refused, and only the owner reads the counts", async () => {
  assert.equal(clean({ v: 1, d: day(5), lang: "fr", inst: true }), null); // not today
  assert.equal(clean({ v: 1, d: day(0), lang: "de", inst: true }), null);
  assert.equal(clean({ v: 1, d: day(0), lang: "fr", inst: "yes" }), null);
  assert.equal(clean({ d: day(0), lang: "fr", inst: true }), null);
  const env = { DB: d1(), TIMES_KEY: "k".repeat(32) };
  assert.equal((await post(env, { v: 1, d: "2026-13-99", lang: "fr", inst: true })).status, 400);
  const get = (key?: string) => onRequestGet({ request: new Request("https://x/api/opens", { headers: key ? { authorization: `Bearer ${key}` } : {} }), env });
  assert.equal((await get()).status, 401);
  assert.equal((await get("wrong")).status, 401);
  assert.equal((await get("k".repeat(32))).status, 200);
});

test("a phone marked as ours never sends its daily tick, and counts again once unmarked", async () => {
  const store = new Map<string, string>();
  const sent: unknown[] = [];
  const realFetch = globalThis.fetch;
  Object.assign(globalThis, {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, String(v)), removeItem: (k: string) => store.delete(k) },
    matchMedia: () => ({ matches: false }),
  });
  Object.defineProperty(globalThis.navigator, "onLine", { get: () => true, configurable: true });
  globalThis.fetch = (async (_url: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body))), new Response('{"ok":true}'))) as typeof fetch;
  try {
    const { countOpen, toggleCounted, isCounted } = await import("../src/opens.ts");
    assert.equal(toggleCounted(), false);
    assert.equal(await countOpen(), false);
    assert.equal(sent.length, 0);
    assert.equal(toggleCounted(), true);
    assert.ok(isCounted());
    assert.equal(await countOpen(), true);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
