// Cloudflare Pages Function: what breaks in the app on riders' phones, counted.
//
//   POST /api/crashes   { v: 1, items: [ { d, av?, b, e, at } ] }   sent by a phone when something broke
//                       d the day, av the app's version, b the kind of browser ("iOS 17"), e the error's
//                       words, at where in the code; adds 1 to that crash's count for the day
//   GET  /api/crashes   the counts; only with the key (Authorization: Bearer <TIMES_KEY>)
//
// Stored: counts per day, version, kind of browser and crash. Nothing about who sent it: no IP, no device
// id, no position. Same D1 database as the ride times (bound as DB), table from migrations/0004_crashes.sql.
import { sameKey } from "./times.js";

const MAX_ITEMS = 20;
// Different crashes kept for a day. A flood of made-up ones stops here; real ones already listed still count.
const MAX_ROWS_A_DAY = 300;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^[0-9a-f]{7,12}$/;
const BROWSER = /^(iOS \d{1,2}|(Android|desktop) (Chrome|Samsung|Firefox|Safari) \d{1,3}|other)$/;
const PLACE = /^([\w.-]{1,60}\.js:\d{1,7}:\d{1,7}|start)$/;
const WHAT = /^[\x20-\x7e]{1,140}$/;

const json = (body, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": cache } });

/** A crash as sent by the app, or null when anything about it is off. */
export function clean(x, today = new Date()) {
  if (!x || typeof x !== "object") return null;
  const { d, av, b, e, at } = x;
  const ok = (v, re) => typeof v === "string" && re.test(v);
  if (!ok(d, DAY) || !ok(b, BROWSER) || !ok(e, WHAT) || !ok(at, PLACE)) return null;
  if (av !== undefined && !ok(av, VERSION)) return null;
  // The app takes these out before sending: quoted text, coordinates and long numbers.
  if (/"|\d\.\d|\d{3}/.test(e)) return null;
  const age = (today.getTime() - new Date(`${d}T12:00:00Z`).getTime()) / 86_400_000;
  if (!(age >= -1 && age <= 31)) return null;
  return { day: d, version: av ?? "", browser: b, what: e, place: at };
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "not set up" }, 503);
  const body = await request.text();
  if (body.length > 8_000) return json({ error: "too big" }, 413);
  let batch;
  try {
    batch = JSON.parse(body);
  } catch {
    return json({ error: "bad json" }, 400);
  }
  if (batch?.v !== 1 || !Array.isArray(batch.items) || batch.items.length > MAX_ITEMS) return json({ error: "bad batch" }, 400);
  const rows = batch.items.map((x) => clean(x)).filter(Boolean);
  if (rows.length) {
    const add = env.DB.prepare(
      `INSERT INTO crashes (day, version, browser, what, place, n) SELECT ?1, ?2, ?3, ?4, ?5, 1
       WHERE (SELECT COUNT(*) FROM crashes WHERE day = ?1) < ${MAX_ROWS_A_DAY}
          OR EXISTS (SELECT 1 FROM crashes WHERE day = ?1 AND version = ?2 AND browser = ?3 AND what = ?4 AND place = ?5)
       ON CONFLICT (day, version, browser, what, place) DO UPDATE SET n = n + 1`,
    );
    await env.DB.batch(rows.map((r) => add.bind(r.day, r.version, r.browser, r.what, r.place)));
  }
  return json({ kept: rows.length, dropped: batch.items.length - rows.length });
}

export async function onRequestGet({ request, env }) {
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!env.TIMES_KEY || !sameKey(given, env.TIMES_KEY)) return json({ error: "needs the key" }, 401);
  if (!env.DB) return json({ error: "not set up" }, 503);
  const { results } = await env.DB.prepare("SELECT day, version, browser, what, place, n FROM crashes ORDER BY day DESC LIMIT 5000").all();
  return json({ items: results }, 200, "private, no-store");
}
