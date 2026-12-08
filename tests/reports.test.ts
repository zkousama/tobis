import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { flush, queued, report } from "../src/reports.ts";
// @ts-expect-error: a plain .js Pages Function
import { clean, onRequestPost, onRequestGet } from "../functions/api/reports.js";

/** Cloudflare D1, enough for the function, on Node's SQLite; the same database as the ride times. */
function d1() {
  const db = new DatabaseSync(":memory:");
  for (const m of ["0001_times.sql", "0002_reports.sql"]) db.exec(readFileSync(`migrations/${m}`, "utf8"));
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    run: () => db.prepare(sql).run(...(args as [])),
    all: () => ({ results: db.prepare(sql).all(...(args as [])) }),
  });
  return { prepare: (sql: string) => stmt(sql), batch: async (s: { run: () => unknown }[]) => s.map((x) => x.run()), db };
}

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const post = (env: object, body: string) => onRequestPost({ request: new Request("https://x/api/reports", { method: "POST", body }), env });

test("the endpoint keeps clean reports, drops malformed or oversized ones, and stores nothing about the sender", async () => {
  const env = { DB: d1() };
  const line = { k: "missed", l: "32", d: day(0), av: "0123abc" };
  const stop = { k: "moved", s: "70410", t: "  Il est  devant\nla pharmacie  ", d: day(3) };
  const extras = { k: "other", l: "BHNS", t: "x", d: day(1), ip: "1.2.3.4", ll: [-9.6, 30.4], id: "device-1" };
  const longest = { k: "route", l: "8B", t: "é".repeat(500), d: day(0) };
  const bad = [
    { ...line, k: "late" }, // not one of the four
    { k: "route", d: day(0) }, // neither a line nor a stop
    { ...line, l: "32; DROP TABLE reports" },
    { ...stop, s: "../../etc" },
    { ...stop, t: "x".repeat(501) }, // longer than the 500 characters the app allows
    { ...stop, t: 42 },
    { ...stop, t: "a\u0000b" },
    { ...line, d: day(-3) }, // in the future
    { ...line, d: day(40) }, // older than a month
    { ...line, d: "10/11/2026" },
    { ...line, av: "<script>" },
    "missed",
    null,
  ];
  const res = await post(env, JSON.stringify({ v: 1, items: [line, stop, extras, longest, ...bad] }));
  assert.deepEqual(await res.json(), { kept: 4, dropped: bad.length });
  const rows = env.DB.db.prepare("SELECT * FROM reports ORDER BY id").all();
  // The extra fields never reach the table: it has no column for them.
  assert.deepEqual(Object.keys(rows[0]).sort(), ["day", "id", "kind", "line", "stop", "text", "version"]);
  assert.deepEqual({ ...rows[0] }, { id: 1, kind: "missed", line: "32", stop: null, text: null, day: day(0), version: "0123abc" });
  assert.deepEqual({ ...rows[1] }, { id: 2, kind: "moved", line: null, stop: "70410", text: "Il est devant la pharmacie", day: day(3), version: null });
  assert.equal(rows[2].line, "BHNS");
  assert.equal(String(rows[3].text).length, 500);
  assert.equal(clean({ ...line, d: day(30) })?.kind, "missed"); // a month in a phone's queue is still fine
});

test("a batch that's too big, too long or not JSON is refused", async () => {
  const env = { DB: d1() };
  const one = { k: "missed", l: "32", d: day(0) };
  assert.equal((await post(env, JSON.stringify({ v: 1, items: Array(21).fill(one) }))).status, 400);
  assert.equal((await post(env, JSON.stringify({ v: 1, items: [{ ...one, t: "x".repeat(40_000) }] }))).status, 413);
  assert.equal((await post(env, "not json")).status, 400);
  assert.equal((await post(env, JSON.stringify({ v: 2, items: [one] }))).status, 400);
  assert.equal(env.DB.db.prepare("SELECT count(*) AS n FROM reports").get()!.n, 0);
});

test("only the owner reads the reports: no key, a wrong key, or no key set on the site get nothing", async () => {
  const env = { DB: d1(), TIMES_KEY: "k3y-for-tests" };
  await post(env, JSON.stringify({ v: 1, items: [{ k: "missed", l: "32", d: day(1) }, { k: "moved", s: "70410", t: "devant la pharmacie", d: day(0) }] }));
  const get = (key?: string, e: object = env) => onRequestGet({ request: new Request("https://x/api/reports", key !== undefined ? { headers: { authorization: `Bearer ${key}` } } : {}), env: e });
  assert.equal((await get()).status, 401);
  assert.equal((await get("k3y-for-test")).status, 401);
  assert.equal((await get("", { DB: env.DB })).status, 401);
  const res = await get("k3y-for-tests");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control")!, /private/);
  const { items } = await res.json();
  assert.deepEqual(items.map((r: { kind: string }) => r.kind), ["moved", "missed"]); // newest first
  assert.equal(items[0].text, "devant la pharmacie");
});

test("without a database the endpoint says so, and the phone keeps its reports", async () => {
  const res = await post({}, JSON.stringify({ v: 1, items: [] }));
  assert.equal(res.status, 503);
});

test("a report made offline waits on the phone, and reaches the table once there's a connection", async () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, String(v)), removeItem: (k: string) => store.delete(k) },
  });
  let online = false;
  Object.defineProperty(globalThis.navigator, "onLine", { get: () => online, configurable: true });
  let server: (req: Request) => Promise<Response> = async () => new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => server(new Request(`https://x${url}`, init))) as typeof fetch;
  try {
    assert.equal(await report({ k: "missed", l: "32", t: "  40 min\nà attendre ", av: "0123abc" }), 0);
    assert.deepEqual(queued().map((r) => ({ ...r, d: undefined })), [{ k: "missed", l: "32", t: "40 min à attendre", av: "0123abc", d: undefined }]);
    online = true;
    // The site's page answering instead of the endpoint, or the endpoint not set up: still kept.
    assert.equal(await flush(), 0);
    server = (req) => onRequestPost({ request: req, env: {} });
    assert.equal(await flush(), 0);
    assert.equal(queued().length, 1);
    const env = { DB: d1() };
    server = (req) => onRequestPost({ request: req, env });
    assert.equal(await flush(), 1);
    assert.equal(queued().length, 0);
    const row = env.DB.db.prepare("SELECT kind, line, stop, text, version FROM reports").get();
    assert.deepEqual({ ...row }, { kind: "missed", line: "32", stop: null, text: "40 min à attendre", version: "0123abc" });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a rider just on the bus says where the stop was: here, across the road, or somewhere else", async () => {
  const env = { DB: d1() };
  const items = ["here", "across", "moved"].map((k) => ({ k, s: "70925", l: "3", d: day(0), av: "0123abc" }));
  const res = await post(env, JSON.stringify({ v: 1, items }));
  assert.equal((await res.json()).kept, 3);
  const rows = env.DB.db.prepare("SELECT kind, stop, line FROM reports ORDER BY id").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { kind: "here", stop: "70925", line: "3" },
    { kind: "across", stop: "70925", line: "3" },
    { kind: "moved", stop: "70925", line: "3" },
  ]);
  assert.equal(clean({ k: "elsewhere", s: "70925", d: day(0) }), null); // only the kinds the app sends
});
