// Cloudflare Pages Function: what riders report from a line or a stop ("Signaler une erreur").
//
//   POST /api/reports   { v: 1, items: [ { k: "missed" | "moved" | "route" | "other" | "here" | "across", l?, s?, t?, d, av? } ] }
//   ("here" and "across": a rider who just boarded says the stop was where the map showed it, or across the road)
//   GET  /api/reports   every report, newest first; only with the key (Authorization: Bearer <TIMES_KEY>)
//
// Stored: what's wrong, the line's ref or the stop's id, the rider's sentence, the day and the app's
// version. Nothing about who sent it: no IP, no device id, no position. Kept in the same D1 database as
// the ride times (bound as DB), table from migrations/0002_reports.sql.
import { sameKey } from "./times.js";

const MAX_ITEMS = 20;
const MAX_TEXT = 500;
const KINDS = ["missed", "moved", "route", "other", "here", "across"];

const json = (body, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": cache } });

const LINE = /^[A-Z0-9]{1,6}$/;
const ID = /^[A-Za-z0-9:_-]{1,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^[0-9a-f]{7,12}$/;

/** A report as sent by the app, or null when anything about it is off. */
export function clean(x, today = new Date()) {
  if (!x || typeof x !== "object") return null;
  const { k, l, s, t, d, av } = x;
  if (!KINDS.includes(k)) return null;
  if (l !== undefined && (typeof l !== "string" || !LINE.test(l))) return null;
  if (s !== undefined && (typeof s !== "string" || !ID.test(s))) return null;
  if (l === undefined && s === undefined) return null; // always about a line or a stop
  if (t !== undefined && (typeof t !== "string" || t.length > MAX_TEXT)) return null;
  const text = (t ?? "").replace(/\s+/g, " ").trim();
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  if (av !== undefined && (typeof av !== "string" || !VERSION.test(av))) return null;
  if (typeof d !== "string" || !DAY.test(d)) return null;
  // Not in the future, and not older than a month (a phone kept offline that long).
  const age = (today.getTime() - new Date(`${d}T12:00:00Z`).getTime()) / 86_400_000;
  if (!(age >= -1 && age <= 31)) return null;
  return { kind: k, line: l ?? null, stop: s ?? null, text: text || null, day: d, version: av ?? null };
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json({ error: "not set up" }, 503);
  const body = await request.text();
  if (body.length > 32_000) return json({ error: "too big" }, 413);
  let batch;
  try {
    batch = JSON.parse(body);
  } catch {
    return json({ error: "bad json" }, 400);
  }
  if (batch?.v !== 1 || !Array.isArray(batch.items) || batch.items.length > MAX_ITEMS) return json({ error: "bad batch" }, 400);
  const rows = batch.items.map((x) => clean(x)).filter(Boolean);
  if (rows.length) {
    const ins = env.DB.prepare("INSERT INTO reports (kind, line, stop, text, day, version) VALUES (?, ?, ?, ?, ?, ?)");
    await env.DB.batch(rows.map((r) => ins.bind(r.kind, r.line, r.stop, r.text, r.day, r.version)));
  }
  // Reports that didn't pass are dropped, not refused: the app can't fix them by sending again.
  return json({ kept: rows.length, dropped: batch.items.length - rows.length });
}

export async function onRequestGet({ request, env }) {
  // Riders' words are read by the project's owner only. No key set, no reading.
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!env.TIMES_KEY || !sameKey(given, env.TIMES_KEY)) return json({ error: "needs the key" }, 401);
  if (!env.DB) return json({ error: "not set up" }, 503);
  const { results } = await env.DB.prepare("SELECT id, kind, line, stop, text, day, version FROM reports ORDER BY id DESC LIMIT 5000").all();
  return json({ items: results }, 200, "private, no-store");
}
