// Street photos around stops, from Mapillary's open imagery, to check by eye where a stop really is:
// which side of the road, how far along it, a shelter or a sign. Needs a free Mapillary client token
// in MAPILLARY_TOKEN (mapillary.com/dashboard/developers).
//
//   MAPILLARY_TOKEN=... node scripts/stop-photos.mjs --pairs [how many, default 40]
//     stops with a twin across the road, both sides on one sheet, busiest first
//   MAPILLARY_TOKEN=... node scripts/stop-photos.mjs --stop <ALSA id> [<ALSA id> ...]
//   MAPILLARY_TOKEN=... node scripts/stop-photos.mjs --at <lng,lat> <label>
//     a place with no stop yet: a stop a rider names that no map has
//
// Writes data/council/inbox/photos/index.html (not in git): for each stop, where the data puts it and
// the nearest photos, each with its date, which way the camera faced, and how far it is. The photos are
// Mapillary contributors' (CC BY-SA): they're looked at, never copied into the app.
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";

const DIR = "data/council/inbox/photos";
const API = "https://graph.mapillary.com";
const RADIUS = 40; // metres around a stop
const PER_STOP = 6;

const rad = (d) => (d * Math.PI) / 180;
export function metres(a, b) {
  const kx = Math.cos(rad((a[1] + b[1]) / 2));
  return Math.hypot((b[0] - a[0]) * kx * 111_320, (b[1] - a[1]) * 111_320);
}
/** The box around a point, as Mapillary's bbox (west,south,east,north). */
export function box(ll, r = RADIUS) {
  const dLat = r / 111_320, dLng = r / (111_320 * Math.cos(rad(ll[1])));
  return [ll[0] - dLng, ll[1] - dLat, ll[0] + dLng, ll[1] + dLat].map((x) => x.toFixed(6)).join(",");
}
/** Bearing from a to b, degrees from north. */
export function bearing(a, b) {
  const kx = Math.cos(rad((a[1] + b[1]) / 2));
  return ((Math.atan2((b[0] - a[0]) * kx, b[1] - a[1]) * 180) / Math.PI + 360) % 360;
}
const turn = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * The photos worth looking at for a stop: the closest, one per sequence (a drive takes a photo every
 * few metres), preferring cameras that face the stop; newest first among equals.
 */
export function pickPhotos(images, ll, n = PER_STOP) {
  const scored = images
    .filter((im) => im.geometry?.coordinates)
    .map((im) => {
      const at = im.geometry.coordinates;
      const d = metres(at, ll);
      const facing = im.compass_angle === undefined || d < 4 ? 0 : turn(im.compass_angle, bearing(at, ll));
      return { im, d, facing, score: d + (facing > 100 ? 25 : facing > 60 ? 10 : 0) - (im.captured_at ?? 0) / 1e12 };
    })
    .sort((a, b) => a.score - b.score);
  const seen = new Set();
  const out = [];
  for (const x of scored) {
    const seq = x.im.sequence ?? x.im.id;
    if (seen.has(seq)) continue;
    seen.add(seq);
    out.push(x);
    if (out.length === n) break;
  }
  return out;
}

async function images(ll, token) {
  const fields = "id,captured_at,compass_angle,geometry,thumb_1024_url,sequence,is_pano";
  const res = await fetch(`${API}/images?bbox=${box(ll)}&fields=${fields}&limit=200`, { headers: { Authorization: `OAuth ${token}` } });
  if (!res.ok) throw new Error(`Mapillary: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).data ?? [];
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => (deg === undefined ? "?" : DIRS[Math.round(deg / 45) % 8]);

async function main() {
  const token = process.env.MAPILLARY_TOKEN;
  if (!token) throw new Error("Set MAPILLARY_TOKEN (a free client token from mapillary.com/dashboard/developers).");
  const net = JSON.parse(readFileSync("public/data/agadir.json", "utf8"));
  const args = process.argv.slice(2);
  const byId = new Map(net.stops.map((s, i) => [String(s.id), i]));
  const targets = []; // { label, ll, hd?, stop? }
  const stopTarget = (i) => ({ label: `${net.stops[i].n.d} (ALSA ${net.stops[i].id})`, ll: net.stops[i].ll, hd: net.stops[i].hd, stop: i });
  if (args[0] === "--pairs") {
    const n = Number(args[1] ?? 40);
    const busy = new Map();
    for (const l of net.lines) for (const v of l.variants) for (const s of v.stops) busy.set(s, (busy.get(s) ?? 0) + 1);
    const pairs = net.stops.map((s, i) => [s, i]).filter(([s, i]) => s.tw !== undefined && i < s.tw);
    pairs.sort((a, b) => (busy.get(b[1]) ?? 0) + (busy.get(b[0].tw) ?? 0) - (busy.get(a[1]) ?? 0) - (busy.get(a[0].tw) ?? 0));
    for (const [s, i] of pairs.slice(0, n)) targets.push(stopTarget(i), stopTarget(s.tw));
  } else if (args[0] === "--stop") {
    for (const id of args.slice(1)) {
      const i = byId.get(id);
      if (i === undefined) throw new Error(`no stop ${id}`);
      targets.push(stopTarget(i));
    }
  } else if (args[0] === "--at") {
    const ll = args[1].split(",").map(Number);
    targets.push({ label: args.slice(2).join(" ") || args[1], ll });
  } else throw new Error("Use --pairs [n], --stop <id> ..., or --at <lng,lat> <label>.");

  await mkdir(DIR, { recursive: true });
  const sections = [];
  let found = 0;
  for (const tg of targets) {
    const picks = pickPhotos(await images(tg.ll, token), tg.ll);
    found += picks.length;
    const head = `<h2>${esc(tg.label)}</h2><p>${tg.ll[1].toFixed(5)}, ${tg.ll[0].toFixed(5)}${tg.hd !== undefined ? ` · buses leave heading ${compass(tg.hd)} (${tg.hd}°), so the stop should be on the ${compass((tg.hd + 90) % 360)} side of the road` : ""} · <a href="https://www.mapillary.com/app/?lat=${tg.ll[1]}&lng=${tg.ll[0]}&z=19">open in Mapillary</a></p>`;
    const cells = picks.map(({ im, d }) => {
      const date = im.captured_at ? new Date(im.captured_at).toISOString().slice(0, 10) : "?";
      return `<figure><a href="https://www.mapillary.com/app/?pKey=${im.id}"><img loading="lazy" src="${esc(im.thumb_1024_url)}" alt=""></a><figcaption>${date} · ${Math.round(d)} m away · facing ${compass(im.compass_angle)}${im.is_pano ? " · 360°" : ""}</figcaption></figure>`;
    });
    sections.push(`<section>${head}${cells.length ? `<div class="grid">${cells.join("")}</div>` : "<p><em>No photos within 40 m.</em></p>"}</section>`);
  }
  const html = `<!doctype html><meta charset="utf-8"><title>Stop photos</title><style>body{font:14px system-ui;margin:16px;background:#111;color:#ddd}a{color:#8ab4f8}section{margin-bottom:28px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:8px}img{width:100%;display:block}figure{margin:0}figcaption{font-size:12px;color:#aaa;padding:4px 0}</style><h1>Stop photos (Mapillary, CC BY-SA)</h1>${sections.join("")}`;
  await writeFile(`${DIR}/index.html`, html);
  console.log(`${targets.length} places, ${found} photos; open ${DIR}/index.html`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => (console.error(e.message), process.exit(1)));
