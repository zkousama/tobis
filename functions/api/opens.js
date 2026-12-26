// Cloudflare Pages Function: how many phones open Tobis, day by day.
//
//   POST /api/opens   { v: 1, d: "YYYY-MM-DD", lang: "fr" | "ar" | "en", inst: true | false }
//                     sent once a day by each phone that opens the app (a day opened offline comes
//                     later, with its own date); adds 1 to that day's count
//   GET  /api/opens   the counts per day; only with the key (Authorization: Bearer <TIMES_KEY>)
//
// Stored: counts per day, language and installed or not. Nothing about who sent it: no IP, no device
// id, no position, no row per phone. Same D1 database as the ride times (bound as DB), table from
// migrations/0003_opens.sql.
import { sameKey } from "./times.js";

const LANGS = ["fr", "ar", "en"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const json = (body, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": cache } });

/** A tick as sent by the app, or null when anything about it is off. */
export function clean(x, today = new Date()) {
  if (!x || typeof x !== "object" || x.v !== 1) return null;
  const { d, lang, inst } = x;
  if (typeof d !== "string" || !DAY.test(d) || !LANGS.includes(lang) || typeof inst !== "boolean") return null;
  // A day up to 30 days back (a phone that opened the app offline sends it later), never ahead of today
  // beyond a time zone.
  const age = (today.getTime() - new Date(`${d}T12:00:00Z`).getTime()) / 86_400_000;
  if (!(age >= -1 && age <= 31)) return null;
  return { day: d, lang, installed: inst ? 1 : 0 };
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "not set up" }, 503);
  const body = await request.text();
  if (body.length > 200) return json({ error: "too big" }, 413);
  let x;
  try {
    x = JSON.parse(body);
  } catch {
    return json({ error: "bad json" }, 400);
  }
  const r = clean(x);
  if (!r) return json({ error: "bad tick" }, 400);
  await env.DB.prepare("INSERT INTO opens (day, lang, installed, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, lang, installed) DO UPDATE SET n = n + 1")
    .bind(r.day, r.lang, r.installed)
    .run();
  return json({ ok: true });
}

export async function onRequestGet({ request, env }) {
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!env.TIMES_KEY || !sameKey(given, env.TIMES_KEY)) return json({ error: "needs the key" }, 401);
  if (!env.DB) return json({ error: "not set up" }, 503);
  const { results } = await env.DB.prepare("SELECT day, lang, installed, n FROM opens ORDER BY day DESC LIMIT 2000").all();
  return json({ items: results }, 200, "private, no-store");
}
