// Turns the raw OSM snapshot in data/raw/<city>/ into public/data/<city>.json,
// the compact network the app routes on.
// Usage: node scripts/build-data.mjs agadir
import { readFile, writeFile, mkdir, access, rm } from "node:fs/promises";
import fs from "node:fs";
import { RoadGraph } from "./roadgraph.mjs";
import { deliberate, report as councilReport } from "./council.mjs";
import { rideClock } from "../src/router.ts";
import { endName, fixName, nameKey } from "./names.mjs";

const city = process.argv[2] ?? "agadir";
const cfg = JSON.parse(await readFile(`cities/${city}.json`, "utf8"));
const load = async (n) => JSON.parse(await readFile(`data/raw/${city}/${n}.json`, "utf8"));
const routesRaw = await load("routes");
const stopsRaw = await load("stops");
const placesRaw = await load("places");
const graph = await access(`data/raw/${city}/roads.json`).then(
  async () => new RoadGraph(await load("roads")),
  () => null,
);
if (!graph) console.warn("no roads.json: line shapes come from relation way order only");

// Douglas-Peucker in metres; keeps both ends so stops stay exact.
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const kx = Math.cos(rad(pts[0][1])) * 111_320, ky = 110_540;
  const xy = pts.map(([x, y]) => [x * kx, y * ky]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, bestD = tol;
    const [ax, ay] = xy[a], [bx, by] = xy[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best > 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

// Follow the streets from stop to stop, preferring the ways the relation lists.
function traceStops(rel, stopLLs, mode = "drive") {
  const relWays = new Set(rel.members.filter((m) => m.type === "way").map((m) => m.ref));
  const weight = (e) => (relWays.has(e.way) ? 1 : 2.5);
  const coords = [stopLLs[0]];
  const along = [0];
  const legStats = [];
  const wayIds = []; // OSM ways the traced path runs on, in order (for OSM drafts)
  let straight = 0;
  for (let i = 0; i < stopLLs.length - 1; i++) {
    const a = stopLLs[i], b = stopLLs[i + 1];
    const crow = dist(a, b);
    const seeds = (p) => graph.near(p, 90, mode).slice(0, 8).map((x) => ({ i: x.i, cost: x.d * 2 }));
    const res = graph.path(seeds(a), seeds(b), mode, weight, crow * 5 + 2000);
    let leg;
    let onRel = 0;
    if (res && res.metres < crow * 4 + 1500) {
      leg = [...res.nodes.map((n) => graph.coord[n]), b];
      // How much of this stretch runs on ways the relation itself lists.
      for (let k = 1; k < res.nodes.length; k++) {
        const e = graph.adj[res.nodes[k - 1]].find((x) => x.to === res.nodes[k]);
        if (e && relWays.has(e.way)) onRel += e.len;
        if (e && wayIds.at(-1) !== e.way) wayIds.push(e.way);
      }
      onRel /= Math.max(1, res.metres);
    } else {
      leg = [b];
      straight++;
    }
    legStats.push({ crow, metres: res?.metres ?? crow, onRel, path: res ? res.nodes.map((n) => graph.coord[n]) : [a, b] });
    leg = simplify([coords.at(-1), ...leg], 3).slice(1);
    let m = 0;
    let last = coords.at(-1);
    for (const c of leg) {
      m += dist(last, c);
      coords.push(c);
      last = c;
    }
    along.push(along.at(-1) + m);
  }
  return { coords, along, straight, legStats, wayIds };
}

const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
export function dist(a, b) {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const round5 = (v) => Math.round(v * 1e5) / 1e5;

const nodes = new Map();
const ways = new Map();
const rels = [];
for (const el of routesRaw.elements) {
  if (el.type === "node") nodes.set(el.id, el);
  else if (el.type === "way") ways.set(el.id, el);
  else if (el.type === "relation") rels.push(el);
}
for (const el of stopsRaw.elements) if (!nodes.has(el.id)) nodes.set(el.id, el);

const isNetwork = (t) =>
  cfg.networks.some((n) => [t.network, t.operator].some((v) => v && v.toLowerCase().includes(n.toLowerCase().split(" ")[0])));

// ---- shapes: chain a relation's ways into one polyline ----
function wayCoords(w) {
  return w.geometry.map((g) => [g.lon, g.lat]);
}
function assembleShape(rel) {
  const members = rel.members.filter((m) => m.type === "way" && (m.role === "" || m.role === "forward" || m.role === "backward") && ways.has(m.ref));
  const out = []; // [lon,lat]
  const outNodes = [];
  let gaps = 0;
  for (let i = 0; i < members.length; i++) {
    const w = ways.get(members[i].ref);
    let ids = w.nodes.slice();
    let pts = wayCoords(w);
    const closed = ids[0] === ids.at(-1) && ids.length > 2;
    const next = members[i + 1] && ways.get(members[i + 1].ref);
    const nextIds = next ? new Set([next.nodes[0], next.nodes.at(-1), ...(next.nodes[0] === next.nodes.at(-1) ? next.nodes : [])]) : null;
    const tail = outNodes.at(-1);
    if (closed) {
      // Roundabout: enter at the node we arrived on, follow way direction to the exit.
      const loopIds = ids.slice(0, -1);
      const loopPts = pts.slice(0, -1);
      let start = tail !== undefined ? loopIds.indexOf(tail) : 0;
      if (start < 0) start = 0;
      const seqIds = [];
      const seqPts = [];
      for (let k = 0; k <= loopIds.length; k++) {
        const idx = (start + k) % loopIds.length;
        seqIds.push(loopIds[idx]);
        seqPts.push(loopPts[idx]);
        if (k > 0 && nextIds && nextIds.has(loopIds[idx])) break;
      }
      ids = seqIds;
      pts = seqPts;
    } else if (tail !== undefined) {
      if (ids.at(-1) === tail) {
        ids.reverse();
        pts.reverse();
      } else if (ids[0] !== tail) {
        // Not connected to what came before: orient by geometry and count the gap.
        gaps++;
        const end = out.at(-1);
        if (dist(end, pts.at(-1)) < dist(end, pts[0])) {
          ids.reverse();
          pts.reverse();
        }
      }
    } else if (next) {
      // First way: orient it so its end touches the next way.
      if (nextIds.has(ids[0]) && !nextIds.has(ids.at(-1))) {
        ids.reverse();
        pts.reverse();
      }
    }
    const skipFirst = tail !== undefined && ids[0] === tail;
    for (let k = skipFirst ? 1 : 0; k < ids.length; k++) {
      outNodes.push(ids[k]);
      out.push(pts[k]);
    }
  }
  return { coords: out, gaps };
}

// Cumulative distance along a polyline.
function cumulative(coords) {
  const c = [0];
  for (let i = 1; i < coords.length; i++) c.push(c[i - 1] + dist(coords[i - 1], coords[i]));
  return c;
}
// Project p onto the polyline from segment `from` onwards; returns {along, offset, seg}.
function project(coords, cum, p, from = 0) {
  let best = { along: 0, offset: Infinity, seg: from };
  const kx = Math.cos(rad(p[1]));
  for (let i = Math.max(0, from); i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const ax = (a[0] - p[0]) * kx, ay = a[1] - p[1];
    const bx = (b[0] - p[0]) * kx, by = b[1] - p[1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const off = dist(q, p);
    if (off < best.offset) best = { along: cum[i] + (cum[i + 1] - cum[i]) * t, offset: off, seg: i };
  }
  return best;
}

// ---- stops ----
const NUMERIC = /^[\d\s,;/-]*$/;
const stopIndex = new Map(); // osm node id -> index
const stops = [];
// Moroccan OSM names often carry all three scripts: "Tikiouine ⵜⵉⴽⵉⵡⵉⵏ تيكوين".
// Split them so each language shows its own script.
const SCRIPT = { arab: /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/, tfng: /[\u2d30-\u2d7f]/ };
function splitScripts(v) {
  const parts = { latn: [], arab: [], tfng: [] };
  let cur = null, buf = "";
  const flush = () => { if (buf.trim() && cur) parts[cur].push(buf.trim()); buf = ""; };
  for (const word of v.split(/\s+/)) {
    const sc = SCRIPT.arab.test(word) ? "arab" : SCRIPT.tfng.test(word) ? "tfng" : "latn";
    if (sc !== cur) {
      flush();
      cur = sc;
    }
    buf += " " + word;
  }
  flush();
  return { latn: parts.latn.join(" "), arab: parts.arab.join(" "), tfng: parts.tfng.join(" ") };
}
// "ANNA HOTEL AGADIR" reads better as "Anna Hotel Agadir".
const unshout = (v) => (v === v.toUpperCase() && /[A-Z]{4}/.test(v) && !/\.[A-Z]/.test(v) ? v.toLowerCase().replace(/(^|[\s(/'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : v);
function names(t = {}) {
  const n = {};
  for (const k of ["name", "name:fr", "name:ar", "name:en", "name:zgh"]) if (t[k] && !NUMERIC.test(t[k])) n[k === "name" ? "d" : k.slice(5)] = t[k].trim();
  if (n.d) n.d = unshout(n.d);
  if (n.d) {
    const sp = splitScripts(n.d);
    const scripts = [sp.latn, sp.arab, sp.tfng].filter(Boolean).length;
    if (scripts > 1) {
      if (sp.latn) n.d = sp.latn.replace(/[\s/|-]+$/, "");
      else if (sp.arab) n.d = sp.arab;
      if (sp.arab && !n.ar) n.ar = sp.arab;
      if (sp.tfng && !n.zgh) n.zgh = sp.tfng;
    } else if (sp.arab && !sp.latn && !n.ar) n.ar = n.d;
  }
  return n;
}
function addStop(id) {
  if (stopIndex.has(id)) return stopIndex.get(id);
  const n = nodes.get(id);
  if (!n || n.lat === undefined) return -1;
  const i = stops.length;
  stops.push({ id, ll: [round5(n.lon), round5(n.lat)], n: names(n.tags) });
  stopIndex.set(id, i);
  return i;
}

// ---- places (search + "near" labels) ----
const KIND = (t) =>
  t.place ? (["city", "town", "village", "hamlet", "isolated_dwelling"].includes(t.place) ? "town" : "area")
  : t.aeroway ? "airport"
  : t.amenity === "bus_station" ? "station"
  : ["university", "college", "school", "kindergarten", "language_school", "driving_school"].includes(t.amenity) || ["school", "university"].includes(t.building) ? "school"
  : ["hospital", "clinic", "doctors", "dentist", "pharmacy"].includes(t.amenity) || t.healthcare || t.building === "hospital" ? "health"
  : t.amenity === "place_of_worship" || t.building === "mosque" ? "worship"
  : ["townhall", "police", "post_office", "courthouse", "public_building", "fire_station"].includes(t.amenity) || t.office === "government" || t.building === "government" ? "gov"
  : ["cafe", "restaurant", "fast_food", "ice_cream", "bar"].includes(t.amenity) ? "food"
  : ["bank", "atm", "bureau_de_change"].includes(t.amenity) ? "bank"
  : t.shop || t.landuse === "retail" || t.landuse === "commercial" ? "shop"
  : t.tourism === "hotel" || t.tourism === "hostel" || t.tourism === "guest_house" || t.building === "hotel" ? "hotel"
  : t.leisure || t.tourism ? "leisure"
  : "poi";
// The specific kind of place, for the line under a search result ("Médecin", "Pharmacie").
const TYPE = (t) => t.healthcare ?? t.amenity ?? (t.shop ? `shop:${t.shop}` : undefined) ?? t.tourism ?? t.leisure ?? t.office ?? t.place ?? t.building ?? t.historic;
const normKeyEarly = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const places = [];
const seenPlace = new Set();
for (const el of placesRaw.elements) {
  const t = el.tags ?? {};
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (lat === undefined) continue;
  const n = names(t);
  if (!n.d) continue;
  const key = `${n.d.toLowerCase()}|${Math.round(lat * 200)}|${Math.round(lon * 200)}`;
  if (seenPlace.has(key)) continue;
  seenPlace.add(key);
  const type = TYPE(t);
  places.push({ ll: [round5(lon), round5(lat)], n, k: KIND(t), ...(type && type !== "yes" ? { t: type } : {}) });
}

// Overture places (Meta, Microsoft and others, CDLA-Permissive-2.0): far more
// shops, clinics and offices than OSM has here. Only name, kind and position
// are kept; phone numbers and emails in the source are dropped.
const OV_KIND = (c) =>
  /dental|doctor|clinic|hospital|pharmacy|health|medical|medicine|diagnostic|physical|perinatal|vision|eye_care|outpatient|mental/.test(c) ? "health"
  : /school|learning|education|college|university|tutoring|preschool|library/.test(c) ? "school"
  : /restaurant|cafe|coffee|eatery|fast_food|bar$|juice|food_service|lounge|bakery/.test(c) ? "food"
  : /hotel|lodging|resort|bed_and_breakfast|campground/.test(c) ? "hotel"
  : /financial|bank|credit_union/.test(c) ? "bank"
  : /government|community_and_government|civic/.test(c) ? "gov"
  : /worship|mosque/.test(c) ? "worship"
  : /store|shopping|mall|market/.test(c) ? "shop"
  : /sport|gym|fitness|park|beach|stadium|museum|historic|pool|arts|gallery|cultural|venue|club|recreation/.test(c) ? "leisure"
  : /airport/.test(c) ? "airport"
  : "poi";
{
  const file = `data/raw/${city}/overture/places.geojsonseq`;
  const text = await readFile(file, "utf8").catch(() => "");
  const osmKeys = places.map((p) => ({ k: normKeyEarly(p.n.d), ll: p.ll }));
  let added = 0, skipped = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const f = JSON.parse(line);
    const pr = f.properties ?? {};
    const cat = pr.basic_category ?? pr.taxonomy?.primary ?? "";
    const kind = OV_KIND(cat);
    if ((pr.confidence ?? 0) < (kind === "health" ? 0.35 : 0.5)) continue;
    const name = pr.names?.primary;
    if (!name || f.geometry?.type !== "Point") continue;
    const ll = [round5(f.geometry.coordinates[0]), round5(f.geometry.coordinates[1])];
    const k = normKeyEarly(name);
    if (osmKeys.some((o) => o.k === k && dist(o.ll, ll) < 200)) {
      skipped++;
      continue;
    }
    const n = names({ name });
    if (!n.d) continue;
    places.push({ ll, n, k: kind, ...(cat ? { t: cat } : {}), src: "ov" });
    added++;
  }
  if (text) console.log(`${added} Overture places (${skipped} already in OSM)`);
}

// Commune outlines, for taxi rules (a petit taxi stays in its commune).
const communes = [];
{
  const raw = await load("communes").catch(() => ({ elements: [] }));
  const key = (p) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;
  for (const rel of raw.elements) {
    const parts = rel.members.filter((m) => m.type === "way" && m.role !== "inner" && m.geometry?.length).map((m) => m.geometry.map((g) => [g.lon, g.lat]));
    const rings = [];
    while (parts.length) {
      let ring = parts.shift();
      for (let grew = true; grew && key(ring[0]) !== key(ring.at(-1)); ) {
        grew = false;
        for (let i = 0; i < parts.length; i++) {
          const w = parts[i];
          if (key(w[0]) === key(ring.at(-1))) ring = ring.concat(w.slice(1));
          else if (key(w.at(-1)) === key(ring.at(-1))) ring = ring.concat([...w].reverse().slice(1));
          else continue;
          parts.splice(i, 1);
          grew = true;
          break;
        }
      }
      if (ring.length >= 4) rings.push(simplify(ring, 40).map(([x, y]) => [round5(x), round5(y)]));
    }
    const n = names(rel.tags ?? {});
    if (rings.length && n.d) communes.push({ n, rings });
  }
  console.log(`${communes.length} commune outlines`);
}

// Street names, so "Avenue Hassan II" can be searched. One point per street per
// area: the street's middle node, with same-named streets far apart kept apart.
if (graph) {
  const STREETS = /^(primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|trunk)(_link)?$/;
  const byName = new Map();
  for (const w of (await load("roads")).elements) {
    const t = w.tags ?? {};
    if (!t.name || !STREETS.test(t.highway ?? "") || !w.geometry?.length) continue;
    const mid = w.geometry[Math.floor(w.geometry.length / 2)];
    const ll = [mid.lon, mid.lat];
    const list = byName.get(t.name) ?? [];
    const near = list.find((c) => dist(c.ll, ll) < 1500);
    if (near) near.n++;
    else list.push({ ll, n: 1, tags: t });
    byName.set(t.name, list);
  }
  let added = 0;
  for (const list of byName.values())
    for (const c of list) {
      const n = names(c.tags);
      if (!n.d) continue;
      places.push({ ll: [round5(c.ll[0]), round5(c.ll[1])], n, k: "street", t: c.tags.highway });
      added++;
    }
  console.log(`${added} street names`);
}

// ---- lines ----
const PALETTE = ["#d7263d", "#1b998b", "#2e86de", "#f46036", "#7b2cbf", "#2a9d8f", "#e9a400", "#c2185b", "#3949ab", "#00897b", "#6d4c41", "#5e8c31", "#ad1457", "#0277bd", "#ef6c00", "#455a64"];
const report = { gaps: [], noStops: [], farStops: [], untrusted: [], reordered: [], sides: [] };
// Sections whose street path drives past 2+ other stops of the same direction:
// the stop order is wrong there, so the router won't ride through them.
function findBreaks(seqIdx, legStats) {
  const breaks = [];
  const passes = [];
  legStats.forEach((l, k) => {
    const passed = new Set();
    for (const c of l.path)
      seqIdx.forEach((si, j) => {
        if (j >= k - 1 && j <= k + 2) return;
        if (dist(c, stops[si].ll) < 45) passed.add(si);
      });
    if (passed.size >= 2) {
      breaks.push(k);
      passes.push([...passed]);
    }
  });
  return { breaks, passes };
}

function trace(rel, seqIdx, mode) {
  if (!graph || seqIdx.length < 2) return null;
  const tr = traceStops(rel, seqIdx.map((i) => stops[i].ll), mode);
  const { breaks, passes } = findBreaks(seqIdx, tr.legStats);
  return { ...tr, seqIdx, breaks, passes, share: breaks.length / Math.max(1, seqIdx.length - 1) };
}

// Order stops along a reference path (the clean opposite direction, reversed).
function orderAlong(seqIdx, refCoords) {
  const cum = cumulative(refCoords);
  const placed = [];
  const off = [];
  for (const si of seqIdx) {
    const pr = project(refCoords, cum, stops[si].ll, 0);
    (pr.offset < 150 ? placed : off).push({ si, a: pr.along });
  }
  placed.sort((x, y) => x.a - y.a);
  const order = placed.map((x) => x.si);
  for (const { si } of off) insertCheapest(order, si);
  return order;
}
function insertCheapest(order, si) {
  let best = order.length, bestCost = Infinity;
  for (let k = 0; k <= order.length; k++) {
    const a = order[k - 1], b = order[k];
    const cost = (a !== undefined ? dist(stops[a].ll, stops[si].ll) : 0) + (b !== undefined ? dist(stops[si].ll, stops[b].ll) : 0) - (a !== undefined && b !== undefined ? dist(stops[a].ll, stops[b].ll) : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = k;
    }
  }
  order.splice(best, 0, si);
}
// Shortest open chain through all stops from one terminal to the other (2-opt).
function orderChain(seqIdx, first, last) {
  const rest = seqIdx.filter((s) => s !== first && s !== last);
  const order = [first];
  const left = new Set(rest);
  while (left.size) {
    const cur = order.at(-1);
    let nb = null, nd = Infinity;
    for (const s of left) {
      const d = dist(stops[cur].ll, stops[s].ll);
      if (d < nd) {
        nd = d;
        nb = s;
      }
    }
    order.push(nb);
    left.delete(nb);
  }
  order.push(last);
  const D = (a, b) => dist(stops[a].ll, stops[b].ll);
  for (let improved = true, rounds = 0; improved && rounds < 50; rounds++) {
    improved = false;
    for (let i = 1; i < order.length - 2; i++)
      for (let j = i + 1; j < order.length - 1; j++) {
        const delta = D(order[i - 1], order[j]) + D(order[i], order[j + 1]) - D(order[i - 1], order[i]) - D(order[j], order[j + 1]);
        if (delta < -1) {
          order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse());
          improved = true;
        }
      }
  }
  return order;
}
// Terminals of a direction: the stop nearest each end of the opposite direction,
// or else the two stops farthest apart, oriented by the relation's from/to names.
function terminals(seqIdx, opposite, tags) {
  const nearest = (p) => seqIdx.reduce((b, s) => (dist(stops[s].ll, p) < dist(stops[b].ll, p) ? s : b), seqIdx[0]);
  if (opposite) return [nearest(opposite.coords.at(-1)), nearest(opposite.coords[0])];
  let A = seqIdx[0], B = seqIdx[1], far = 0;
  for (const a of seqIdx) for (const b of seqIdx) { const d = dist(stops[a].ll, stops[b].ll); if (d > far) { far = d; A = a; B = b; } }
  const sim = (s, name) => { const n = (stops[s].n.d ?? "").toLowerCase(); return name && n && name.toLowerCase().split(/[^a-zà-ÿ]+/).filter((w) => w.length > 3 && n.includes(w)).length; };
  return sim(B, tags.from) > sim(A, tags.from) || sim(A, tags.to) > sim(B, tags.to) ? [B, A] : [A, B];
}

// Share of stops on the right-hand side of the street, in travel order.
// Morocco drives on the right, so a correctly oriented direction scores high.
function rightSide(tr) {
  let right = 0, n = 0;
  tr.legStats.forEach((l, k) => {
    const p = l.path;
    if (p.length < 2) return;
    const s = stops[tr.seqIdx[k]].ll;
    const kx = Math.cos(rad(s[1]));
    // Direction of the street where the bus leaves this stop.
    let j = 1;
    while (j < p.length - 1 && dist(p[0], p[j]) < 15) j++;
    const dx = (p[j][0] - p[0][0]) * kx, dy = p[j][1] - p[0][1];
    const ox = (s[0] - p[0][0]) * kx, oy = s[1] - p[0][1];
    if (dist(s, p[0]) < 3 || Math.hypot(dx, dy) === 0) return;
    const cross = dx * oy - dy * ox;
    n++;
    if (cross < 0) right++;
  });
  return { right, n, share: n ? right / n : 0.5 };
}

const SCRAMBLED = 0.15;
const entries = [];
const ALSA_DIR = `data/raw/${city}/alsa`;
const alsa = cfg.sources?.includes("alsa") ? JSON.parse(await readFile(`${ALSA_DIR}/lines.json`, "utf8")) : null;
const alsaDetails = alsa ? JSON.parse(await readFile(`${ALSA_DIR}/details.json`, "utf8").catch(() => "{}")) : {};
for (const rel of alsa ? [] : rels) {
  const t = rel.tags ?? {};
  if (!isNetwork(t)) continue;
  const isBrt = /amalway|bhns/i.test(`${t.network} ${t.operator} ${t.name} ${t.ref}`);
  const ref = isBrt ? "BHNS" : (t.ref ?? "?").trim();
  const stopMembers = rel.members.filter((m) => m.type === "node" && /^(platform|stop|bus_stop)(_entry_only|_exit_only)?$/.test(m.role));
  // Prefer platforms; fall back to stop positions where a line only has those.
  const platforms = stopMembers.filter((m) => m.role.startsWith("platform"));
  const use = platforms.length >= 2 ? platforms : stopMembers;
  const seqIdx = [];
  for (const m of use) {
    const si = addStop(m.ref);
    if (si >= 0 && !seqIdx.includes(si)) seqIdx.push(si);
  }
  entries.push({ rel, t, ref, isBrt, seqIdx, tr: trace(rel, seqIdx) });
  const last = entries.at(-1);
  if (last.tr) report.sides.push({ rel: rel.id, ref, clean: last.tr.share <= SCRAMBLED, ...rightSide(last.tr) });
}

// ---- ALSA: the operator's own lines, with stops in order ----
function cleanName(raw) {
  // "MosquÚe": ALSA's é read in the wrong character set (DOS's code page 850 puts Ú where é is).
  let n = String(raw ?? "").replace(/(\p{Ll})Ú(\p{Ll})/gu, "$1é$2").replace(/\s+V$/, "").replace(/\s+/g, " ").trim();
  // ALL-CAPS names read better in title case; keep abbreviations like "H.R.ATLAS".
  if (n === n.toUpperCase() && /[A-Z]{4}/.test(n) && !/\.[A-Z]/.test(n)) n = n.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  // "farah 2" → "Farah 2": a name starts with a capital.
  return n.replace(/^\p{Ll}/u, (x) => x.toUpperCase());
}
const alsaStopIndex = new Map();
function addAlsaStop(s) {
  if (alsaStopIndex.has(s.id)) return alsaStopIndex.get(s.id);
  if (!s.lat || !s.lon) return -1;
  // A typo in ALSA's data can put a stop far away ("Scania" on line 12 at longitude -0.17, in Algeria):
  // a stop outside the city is left out, not drawn to.
  const [w, so, e, n] = cfg.bbox;
  if (s.lon < w || s.lon > e || s.lat < so || s.lat > n) {
    report.outside = [...(report.outside ?? []), { id: s.id, name: s.name, ll: [s.lon, s.lat] }];
    console.log(`  stop ${s.id} "${cleanName(s.name)}" left out: at ${s.lon}, ${s.lat}, outside the city`);
    alsaStopIndex.set(s.id, -1);
    return -1;
  }
  const i = stops.length;
  stops.push({ id: s.id, src: "alsa", ll: [round5(s.lon), round5(s.lat)], n: { d: cfg.stopNames?.[String(s.id)] ?? cleanName(s.name) } });
  alsaStopIndex.set(s.id, i);
  return i;
}
// OSM ways the same line number uses, to steer street tracing onto the right roads.
function osmWaysFor(ref) {
  const members = [];
  for (const r of rels) if (isNetwork(r.tags ?? {}) && (r.tags.ref ?? "").trim() === ref) for (const m of r.members) if (m.type === "way") members.push(m);
  return members;
}
function parseFare(raw) {
  const t = raw?.tarifa;
  if (!Array.isArray(t)) return undefined;
  const flat = t.find((x) => "normal" in x);
  const num = (v) => (v && /^\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : undefined);
  if (flat) {
    const normal = num(flat.normal);
    return normal ? { kind: "flat", normal, card: num(flat.ikhlas), transfer: num(flat.transbordos) } : undefined;
  }
  const fr = t.find((x) => x.barrios_fr_FR)?.barrios_fr_FR?.split(",").map((x) => x.trim());
  const ar = t.find((x) => x.barrios_ar_SA)?.barrios_ar_SA?.split(",").map((x) => x.trim());
  const codes = (key) => Object.fromEntries((t.find((x) => x[key])?.[key] ?? "").split(",").filter(Boolean).map((c) => { const [a, b, p] = c.split("-"); return [`${Math.min(a, b)}-${Math.max(a, b)}`, Number(p)]; }));
  if (!fr?.length) return undefined;
  return { kind: "zones", zones: fr.map((f, i) => ({ fr: f, ar: ar?.[i] })), normal: codes("codigo"), card: codes("codigoIkhlas") };
}
// For zone fares: which zone each stop of a direction falls in (nearest zone town).
const normKey = (v) => String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// Loose comparison for place names spelled many ways (Imiouadar / Imi Ouadar, Tamaait / Tamait).
const skeleton = (v) => normKey(v).replace(/^(el|al|l|la|le)\s+/, "").replace(/\s+/g, "").replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1").replace(/q/g, "k");
function looseSim(a, b) {
  const tri = (v) => { const x = `  ${skeleton(v)} `; const o = new Set(); for (let i = 0; i < x.length - 2; i++) o.add(x.slice(i, i + 3)); return o; };
  const A = tri(a), B = tri(b);
  let n = 0;
  for (const t of A) if (B.has(t)) n++;
  return n / (A.size + B.size - n || 1);
}
// For zone fares: which zone each stop of a direction falls in (nearest zone town).
function zonesFor(seqIdx, fare, cityEnd) {
  const nearLine = (ll) => Math.min(...seqIdx.map((si) => dist(stops[si].ll, ll)));
  const anchors = fare.zones.map((z, zi) => {
    const key = normKey(z.fr);
    const exact = seqIdx.find((si) => normKey(stops[si].n.d).includes(key));
    if (exact !== undefined) return stops[exact].ll;
    // Closest spelling among this line's stops, then among places near the line.
    let best = null, bestS = 0.45;
    for (const si of seqIdx) { const sc = looseSim(z.fr, stops[si].n.d.replace(/\b(centre|terminus|entree|entrée|college|ecole)\b/gi, "")); if (sc > bestS) { bestS = sc; best = stops[si].ll; } }
    if (best) return best;
    for (const p of places) { if (p.k !== "town" && p.k !== "area") continue; const sc = looseSim(z.fr, p.n.d); if (sc > bestS && nearLine(p.ll) < 3000) { bestS = sc; best = p.ll; } }
    if (best) return best;
    // The first zone is the city end ("Place Salam", "Place Inezgane").
    return zi === 0 ? cityEnd : null;
  });
  if (anchors.some((a) => !a)) return undefined;
  return seqIdx.map((si) => anchors.reduce((best, a, i) => (dist(stops[si].ll, a) < dist(stops[si].ll, anchors[best]) ? i : best), 0));
}

// ALSA's published hours: [first, last, first, last, every N min] per day type. Most lines carry the
// same filler (6:25 to 10:30), so only hours that span a real day (8 hours or more) are kept.
function parseHours(raw) {
  const winter = raw?.horarios?.find((h) => h.invierno)?.invierno ?? (raw?.horarios?.[0] && Object.values(raw.horarios[0])[0]);
  const weekday = winter?.find?.((d) => d.lunesViernes)?.lunesViernes;
  const vals = (weekday ?? []).map((x) => Object.values(x)[0]);
  const mins = (t) => (/^\d{1,2}:\d{2}$/.test(t ?? "") ? Number(t.split(":")[0]) * 60 + Number(t.split(":")[1]) : undefined);
  const times = vals.slice(0, 4).map(mins).filter((m) => m !== undefined);
  if (times.length < 2) return undefined;
  const first = Math.min(...times), last = Math.max(...times);
  if (last - first < 8 * 60) return undefined;
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const every = Number(vals[4]);
  return { hours: { first: hhmm(first), last: hhmm(last) }, headway: every > 0 && every <= 120 ? every : undefined };
}

// ---- the data council (scripts/council.mjs): the feeds' claims and the hand-collected ones, weighed ----
const alsaDate = ((await readFile(`${ALSA_DIR}/fetched-at.txt`, "utf8").catch(() => "")) || "").trim().slice(0, 10);
const feedClaims = [];
if (alsa) {
  const src = { type: "operator-site", name: "alsa.ma", date: alsaDate, url: "https://www.alsa.ma/fr/agadir/lignes" };
  for (const l of alsa.lines) {
    const ref = l.id.replace(/^L-?/, "");
    feedClaims.push({ fact: `line:${ref}:runs`, value: true, source: src });
    const f = parseFare(alsaDetails[l.id]?.tarifa);
    if (f?.kind === "flat") feedClaims.push({ fact: `line:${ref}:fare`, value: f.normal, source: src });
    const p = parseHours(alsaDetails[l.id]?.horario);
    if (p?.hours) feedClaims.push({ fact: `line:${ref}:first`, value: p.hours.first, source: src }, { fact: `line:${ref}:last`, value: p.hours.last, source: src });
    if (p?.headway) feedClaims.push({ fact: `line:${ref}:headway`, value: p.headway, source: src });
  }
}
const handClaims = JSON.parse(await readFile("data/council/claims.json", "utf8").catch(() => '{"claims":[]}')).claims;
const decisions = deliberate([...feedClaims, ...handClaims]);
const decision = (fact) => decisions.find((d) => d.fact === fact);
/** The value the build should use: the council's, or the credible one when a rider's claim is only flagged. */
const accepted = (fact) => {
  const d = decision(fact);
  if (!d) return undefined;
  if (d.verdict === "apply" || d.verdict === "keep") return d.value;
  if (d.verdict === "flag") return d.dissent[0]?.value;
  return undefined;
};
/**
 * The fare to publish: the feed's, unless the council settled on another. A newer flat price drops the
 * feed's card prices (nobody republished them); a newer zone grid replaces the prices it names and keeps
 * the rest; a line the feed has no fare for takes the announced one.
 */
function fareWith(feedFare, fareNow) {
  if (fareNow === undefined) return feedFare;
  if (typeof fareNow === "number") {
    if (!feedFare) return { kind: "flat", normal: fareNow };
    if (feedFare.kind === "flat") return fareNow === feedFare.normal ? feedFare : { ...feedFare, normal: fareNow, card: undefined };
    return feedFare;
  }
  if (feedFare?.kind === "zones" && typeof fareNow === "object") {
    const changed = Object.keys(fareNow).filter((k) => fareNow[k] !== feedFare.normal[k]);
    if (!changed.length) return feedFare;
    // The old card prices belong to the old grid; nobody republished them.
    return { ...feedFare, normal: { ...feedFare.normal, ...fareNow }, card: {} };
  }
  return feedFare;
}
/** What a line's data rests on, and what riders report that isn't confirmed: shown in the app. */
function provenance(line) {
  const ref = line.ref;
  const names = new Set(line.variants.flatMap((v) => v.stops.map((si) => normKey(stops[si].n.d))));
  // An announced route change whose new end is already a stop on the line is already drawn.
  const drawn = (d) => d.by.some((c) => c.drawnIf && names.has(normKey(c.drawnIf)));
  const mine = decisions.filter((d) => d.fact.startsWith(`line:${ref}:`));
  const used = mine.filter((d) => d.verdict === "apply" || d.verdict === "keep" || d.verdict === "flag").flatMap((d) => (d.verdict === "flag" ? d.dissent : d.by));
  const seen = new Map();
  for (const c of used) if (c.source.type !== "rider" && !seen.has(c.source.name)) seen.set(c.source.name, { name: c.source.name, date: c.source.date, ...(c.source.url ? { url: c.source.url } : {}) });
  // Shown in the app: rider reports (unconfirmed), and route changes the operator announced, which the
  // drawn route can't reflect until its new stops are added by hand.
  const notices = mine
    .filter((d) => d.verdict === "flag" || (d.verdict === "apply" && d.fact.endsWith(":route") && !drawn(d)))
    .map((d) => {
      const lead = d.by.find((c) => c.source.type !== "rider") ?? d.by[0];
      return { what: d.fact.split(":")[2], confirmed: d.verdict === "apply", text: typeof d.value === "object" ? d.value : String(d.value), source: lead.source.name, date: lead.source.date, ...(lead.source.url ? { url: lead.source.url } : {}) };
    });
  // Drawn from an announcement, not the operator's data: said so, with the stops not placed yet.
  const a = announced.get(ref);
  if (a) notices.push({ what: "drawn", confirmed: true, text: "", ...(a.missing.length ? { missing: a.missing } : {}), source: a.source.name, date: a.source.date, ...(a.source.url ? { url: a.source.url } : {}) });
  return { sources: [...seen.values()], ...(notices.length ? { notices } : {}) };
}

if (alsa) {
  for (const l of alsa.lines) {
    const ref = l.id.replace(/^L-?/, "");
    // The council's verdict: a line the operator's site still lists may have been withdrawn.
    if (accepted(`line:${ref}:runs`) === false) {
      console.log(`  line ${ref} left out: ${decision(`line:${ref}:runs`).reason}`);
      continue;
    }
    const feedFare = parseFare(alsaDetails[l.id]?.tarifa);
    const fareNow = accepted(`line:${ref}:fare`);
    const fare = fareWith(feedFare, fareNow);
    const published = parseHours(alsaDetails[l.id]?.horario);
    // The council's hours when it settled them (an announcement can give a line's first and last bus).
    const first = accepted(`line:${ref}:first`), last = accepted(`line:${ref}:last`);
    const hours = first && last ? { first, last } : published?.hours;
    for (const dirKey of ["outgoing", "return"]) {
      const dir = l[dirKey];
      const seqIdx = [];
      for (const s of dir?.stops ?? []) {
        const si = addAlsaStop(s);
        if (si >= 0 && seqIdx.at(-1) !== si) seqIdx.push(si);
      }
      if (seqIdx.length < 2) {
        report.noStops.push({ rel: `${l.id}:${dirKey}`, ref, name: l.surname, stops: seqIdx.length });
        continue;
      }
      const rel = { id: `alsa:${l.id}:${dirKey}`, members: osmWaysFor(ref) };
      const tr = trace(rel, seqIdx);
      // ALSA gives the return the outbound's names (same header and end) for almost every line:
      // the return goes from the outbound's end back to its start.
      const copied = dirKey === "return" && dir.lineHeader === l.outgoing?.lineHeader && dir.lineEnd === l.outgoing?.lineEnd;
      const t = {
        from: cleanName(copied ? dir.lineEnd : dir.lineHeader),
        to: cleanName(copied ? dir.lineHeader : dir.lineEnd),
        name: cleanName(l.surname.replace(/^[^A-Z]*:\s*/, "")),
      };
      entries.push({ rel, t, ref, isBrt: false, seqIdx, tr, alsa: true, fare, colour: `#${String(l.color).replace("#", "")}`, ...(hours ? { hours } : {}), ...(published?.headway ? { headway: published.headway } : {}) });
      if (tr) report.sides.push({ rel: rel.id, ref, clean: tr.share <= SCRAMBLED, ...rightSide(tr) });
    }
  }
}

// ---- Trambus: stations mapped in OSM, put in the documented order ----
if (cfg.brt) {
  const loosen = (v) => normKey(v).replace(/\b(al|el|la|le|place|station|terminus)\b/g, " ").replace(/ou/g, "u").replace(/[aeiouy]/g, "").replace(/\s+/g, "");
  const tri = (v) => { const s = `  ${loosen(v)} `; const out = new Set(); for (let i = 0; i < s.length - 2; i++) out.add(s.slice(i, i + 3)); return out; };
  const sim = (a, b) => { const A = tri(a), B = tri(b); let n = 0; for (const x of A) if (B.has(x)) n++; return n / (A.size + B.size - n || 1); };
  const brtNodes = stopsRaw.elements.filter((e) => /amalway|bhns|trambus/i.test(JSON.stringify(e.tags ?? {})) && e.tags?.name);
  const groups = new Map();
  for (const e of brtNodes) {
    const k = normKey(e.tags.name);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  let stations = [];
  for (const name of cfg.brt.stations) {
    const osmName = cfg.brt.osmNames?.[name] ?? name;
    let best = groups.get(normKey(osmName)) ?? null;
    if (!best) {
      let bestS = 0.34;
      for (const [k, nodesOf] of groups) {
        const sc = sim(osmName, k);
        if (sc > bestS) {
          bestS = sc;
          best = nodesOf;
        }
      }
    }
    if (best) stations.push({ name, nodes: best });
    else report.brtUnmatched = [...(report.brtUnmatched ?? []), name];
  }
  // Order by where the stations actually are along the corridor; note any
  // place where that disagrees with the published list.
  {
    const ll = (st) => [st.nodes[0].lon, st.nodes[0].lat];
    const first = stations[0], last = stations.at(-1);
    const rest = stations.slice(1, -1);
    const order = [first];
    const left = new Set(rest);
    while (left.size) {
      const cur = order.at(-1);
      let nb = null, nd = Infinity;
      for (const st of left) { const d = dist(ll(cur), ll(st)); if (d < nd) { nd = d; nb = st; } }
      order.push(nb);
      left.delete(nb);
    }
    order.push(last);
    const swapped = order.map((st, i) => (st !== stations[i] ? st.name : null)).filter(Boolean);
    if (swapped.length) report.brtOrderDiffers = swapped;
    stations = order;
  }
  // Each station has a platform per direction: take the one on the right of travel.
  const pick = (k, forward) => {
    const st = stations[k];
    if (st.nodes.length === 1) return st.nodes[0];
    const prev = stations[Math.max(0, k - 1)].nodes[0], next = stations[Math.min(stations.length - 1, k + 1)].nodes[0];
    const [a, b] = forward ? [prev, next] : [next, prev];
    const dx = b.lon - a.lon, dy = b.lat - a.lat;
    const side = (n) => dx * (n.lat - a.lat) - dy * (n.lon - a.lon); // < 0: right of travel
    return [...st.nodes].sort((x, y) => side(x) - side(y))[0];
  };
  const busways = [...(graph?.ways ?? new Map()).entries()].filter(([, tg]) => tg.highway === "busway" || tg.busway || tg["bus:lanes"]).map(([id]) => ({ type: "way", ref: id }));
  for (const forward of [true, false]) {
    const order = stations.map((_, k) => k);
    if (!forward) order.reverse();
    const seqIdx = order.map((k) => {
      const n = pick(k, forward);
      nodes.set(n.id, { ...n, tags: { ...n.tags, name: stations[k].name } });
      return addStop(n.id);
    }).filter((i) => i >= 0);
    const rel = { id: `brt:${forward ? "a" : "b"}`, members: busways };
    // The Trambus has its own two-way lane down the middle of the avenues.
    const tr = trace(rel, seqIdx, "anyDrive");
    const ends = forward ? [stations[0].name, stations.at(-1).name] : [stations.at(-1).name, stations[0].name];
    entries.push({ rel, t: { from: ends[0], to: ends[1], name: cfg.brt.name }, ref: "BHNS", isBrt: true, seqIdx, tr, alsa: true, fare: { ...cfg.brt.fare, normal: accepted("line:BHNS:fare") ?? cfg.brt.fare.normal, firstCard: accepted("line:BHNS:card") ?? cfg.brt.fare.firstCard }, headway: accepted("line:BHNS:headway") ?? cfg.brt.headwayMin, ...(accepted("line:BHNS:runtime") ? { runtime: accepted("line:BHNS:runtime") } : {}), hours: { first: accepted("line:BHNS:first") ?? cfg.brt.firstBus, ...((accepted("line:BHNS:last") ?? cfg.brt.lastBus) ? { last: accepted("line:BHNS:last") ?? cfg.brt.lastBus } : {}) } });
    // For the OSM draft: platforms in order and the ways between them.
    report.brtDraft = [...(report.brtDraft ?? []), { from: ends[0], to: ends[1], platforms: seqIdx.map((si) => stops[si].id), ways: tr?.wayIds ?? [] }];
    if (tr) report.sides.push({ rel: rel.id, ref: "BHNS", clean: tr.share <= SCRAMBLED, ...rightSide(tr) });
  }
  report.brt = { stations: stations.length, of: cfg.brt.stations.length, busways: busways.length };
}

// ---- Grands taxis: shared taxis from their stands, from a list kept by hand ----
// data/taxis/<city>-grands-taxis.csv: stand, stand_lat, stand_lon, osm, to,
// price_dh, to_lat, to_lon, both_ways, notes. Rows without a price are skipped.
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}
let taxiStopId = 9e12;
function addPointStop(name, ll) {
  const near = stops.findIndex((s) => s.src === "taxi" && s.n.d === name && dist(s.ll, ll) < 30);
  if (near >= 0) return near;
  stops.push({ id: taxiStopId++, src: "taxi", ll: [round5(ll[0]), round5(ll[1])], n: names({ name }) });
  return stops.length - 1;
}
if (cfg.grandsTaxis) {
  const text = await readFile(cfg.grandsTaxis, "utf8").catch(() => "");
  const rows = text ? parseCsv(text).filter((r) => Number(r.price_dh) > 0) : [];
  report.grandsTaxis = { rows: rows.length, skipped: [] };
  rows.forEach((r, k) => {
    if (!r.stand_lat || !r.stand_lon) {
      report.grandsTaxis.skipped.push(`${r.stand} → ${r.to}: stand position missing`);
      return;
    }
    const from = [Number(r.stand_lon), Number(r.stand_lat)];
    let to = r.to_lat && r.to_lon ? [Number(r.to_lon), Number(r.to_lat)] : null;
    if (!to) {
      // The destination town or neighbourhood of that name nearest the stand.
      const key = normKey(r.to);
      const cand = places.filter((p) => (p.k === "town" || p.k === "area") && (normKey(p.n.d) === key || normKey(p.n.fr) === key));
      to = cand.sort((a, b) => dist(a.ll, from) - dist(b.ll, from))[0]?.ll ?? null;
    }
    if (!to || !r.to) {
      report.grandsTaxis.skipped.push(`${r.stand} → ${r.to}: destination not found`);
      return;
    }
    const a = addPointStop(r.stand, from), b = addPointStop(r.to, to);
    const fare = { kind: "flat", normal: Number(r.price_dh), perSeat: true };
    for (const dir of r.both_ways === "no" ? [[a, b]] : [[a, b], [b, a]]) {
      const rel = { id: `taxi:${k}:${dir[0]}`, members: [] };
      const tr = trace(rel, dir);
      entries.push({ rel, t: { from: stops[dir[0]].n.d, to: stops[dir[1]].n.d, name: `Grand taxi ${r.stand} – ${r.to}` }, ref: `GT${k}`, isBrt: false, taxi: true, seqIdx: dir, tr, alsa: true, fare, colour: "#5f6b76" });
    }
  });
}

// ---- Routes the operator announced that its site doesn't show yet (data/council/routes.json) ----
// Placed stops are existing stops, named by id and name, so a renamed or moved stop stops the build
// instead of drawing the line wrong. Stops nobody has mapped are kept by name, for the app to say so.
const announced = new Map(); // ref → { source, missing names }
{
  const file = JSON.parse(await readFile("data/council/routes.json", "utf8").catch(() => '{"routes":[]}'));
  const byId = new Map(stops.map((s, i) => [String(s.id), i]));
  // A route is stops (indexes) and waypoints ({ via: [lng, lat] }): a street the bus takes without a
  // stop we can place there, so the line is drawn the way it really goes.
  const isVia = (x) => typeof x === "object";
  const place = (list, where) => {
    const items = [], missing = [];
    for (const x of list) {
      if (x.via) items.push({ via: x.via });
      if (x.name) missing.push(x.name);
      if (x.via || x.name) continue;
      const i = byId.get(String(x.id));
      if (i === undefined) throw new Error(`routes.json ${where}: no stop ${x.id} (${x.stop})`);
      if (normKey(stops[i].n.d) !== normKey(x.stop)) throw new Error(`routes.json ${where}: stop ${x.id} is "${stops[i].n.d}" now, not "${x.stop}"`);
      items.push(i);
    }
    return { items, seq: items.filter((x) => !isVia(x)), missing };
  };
  // Traced through the waypoints too; what comes out is about the stops only.
  function traceVia(rel, items) {
    const seq = items.filter((x) => !isVia(x));
    if (!items.some(isVia)) return trace(rel, seq);
    if (!graph || seq.length < 2) return null;
    const tr = traceStops(rel, items.map((x) => (isVia(x) ? x.via : stops[x].ll)));
    const real = items.map((x, k) => (isVia(x) ? -1 : k)).filter((k) => k >= 0);
    const legStats = real.slice(1).map((k, j) => {
      const parts = tr.legStats.slice(real[j], k);
      const metres = parts.reduce((n, p) => n + p.metres, 0);
      return { crow: dist(stops[items[real[j]]].ll, stops[items[k]].ll), metres, onRel: parts.reduce((n, p) => n + p.onRel * p.metres, 0) / Math.max(1, metres), path: parts.flatMap((p) => p.path) };
    });
    const { breaks, passes } = findBreaks(seq, legStats);
    return { ...tr, along: real.map((k) => tr.along[k]), legStats, seqIdx: seq, breaks, passes, share: breaks.length / Math.max(1, seq.length - 1) };
  }
  const has = (e, id) => e.seqIdx.some((si) => String(stops[si].id) === String(id));
  for (const r of file.routes) {
    if (accepted(`line:${r.ref}:runs`) === false) continue;
    const missing = [];
    if (r.directions) {
      if (entries.some((e) => e.ref === r.ref)) {
        console.log(`  line ${r.ref}: the operator's data has it now, so the announced route is left aside`);
        continue;
      }
      r.directions.forEach((d, k) => {
        const { items, seq, missing: m } = place(d.stops, `${r.ref} direction ${k + 1}`);
        missing.push(...m);
        const rel = { id: `announced:${r.ref}:${k}`, members: osmWaysFor(r.ref) };
        entries.push({ rel, t: { from: d.from, to: d.to, name: r.name }, ref: r.ref, isBrt: false, seqIdx: seq, items, tr: traceVia(rel, items), alsa: true });
      });
    } else {
      // Ends the operator's data still names the old way ("→ Ait El Mouden" after the terminus moved).
      for (const e of entries) if (e.ref === r.ref && r.rename) e.t = { ...e.t, from: r.rename[e.t.from] ?? e.t.from, to: r.rename[e.t.to] ?? e.t.to };
      // A new end makes the operator's line name stale.
      if (r.name) for (const e of entries) if (e.ref === r.ref) e.t = { ...e.t, name: r.name };
      for (const [k, op] of (r.changes ?? []).entries()) {
        const where = `${r.ref} change ${k + 1}`;
        const key = op.after ?? op.before ?? op.between[0];
        const targets = entries.filter((e) => e.ref === r.ref && has(e, key) && (!op.between || has(e, op.between[1])));
        if (targets.length !== 1) throw new Error(`routes.json ${where}: ${targets.length} directions have stop ${key}`);
        const e = targets[0];
        const { items, seq, missing: m } = place(op.add ?? op.with, where);
        missing.push(...m);
        // Already in the operator's data: nothing to do.
        if (seq.every((si) => e.seqIdx.includes(si)) && !op.between && !items.some(isVia)) continue;
        const base = e.items ?? e.seqIdx;
        const at = (id) => base.findIndex((x) => !isVia(x) && String(stops[x].id) === String(id));
        let next;
        if (op.after) next = [...base.slice(0, at(op.after) + 1), ...items, ...base.slice(at(op.after) + 1)];
        else if (op.before) next = [...base.slice(0, at(op.before)), ...items, ...base.slice(at(op.before))];
        else next = [...base.slice(0, at(op.between[0]) + 1), ...items, ...base.slice(at(op.between[1]))];
        e.items = next;
        e.seqIdx = next.filter((x) => !isVia(x));
        e.tr = traceVia(e.rel, next);
        if (op.to) e.t = { ...e.t, to: op.to };
        if (op.from) e.t = { ...e.t, from: op.from };
      }
    }
    // Only a route drawn from the announcement says so in the app; renaming an end doesn't.
    if (!r.directions && !r.changes?.length) continue;
    const seen = new Set();
    announced.set(r.ref, { source: r.source, missing: missing.filter((n) => !seen.has(n.fr) && seen.add(n.fr)) });
  }
}

// Repair directions whose stop order is scrambled in OSM, and keep the repair
// only if it checks out better than what OSM has.
for (const e of entries) {
  if (e.alsa || !e.tr || e.tr.share <= SCRAMBLED) continue;
  const opposite = entries.find((o) => o !== e && o.ref === e.ref && o.tr && o.tr.share <= 0.1);
  const order = opposite ? orderAlong(e.seqIdx, [...opposite.tr.coords].reverse()) : orderChain(e.seqIdx, ...terminals(e.seqIdx, null, e.t));
  let fixed = trace(e.rel, order);
  // Stops belong on the right of the street; mostly-left means the chain runs backwards.
  let side = rightSide(fixed);
  let flipped = false;
  if (side.n >= 4 && side.share < 0.35) {
    const back = trace(e.rel, [...order].reverse());
    const backSide = rightSide(back);
    if (backSide.share > side.share) {
      fixed = back;
      side = backSide;
      flipped = true;
      order.reverse();
    }
  }
  report.reordered.push({ rel: e.rel.id, ref: e.ref, name: e.t.name, method: opposite ? "opposite" : "chain", flipped, right: Math.round(side.share * 100) / 100, before: Math.round(e.tr.share * 100) / 100, after: Math.round(fixed.share * 100) / 100, order: order.map((si) => stops[si].id) });
  if (fixed.share < e.tr.share) {
    e.tr = fixed;
    e.inferred = opposite ? "opposite" : "chain";
  }
}

const byRef = new Map();
for (const e of entries) {
  const { rel, t, ref, isBrt } = e;
  let coords, seq;
  let breaks = [];
  if (e.tr) {
    const tr = e.tr;
    breaks = tr.breaks;
    tr.breaks.forEach((k, i) =>
      report.untrusted.push({ rel: rel.id, ref, k, from: stops[tr.seqIdx[k]].n.d ?? null, to: stops[tr.seqIdx[k + 1]].n.d ?? null, passes: tr.passes[i].map((si) => stops[si].n.d ?? null).slice(0, 6) }),
    );
    if (tr.straight) report.gaps.push({ rel: rel.id, ref, straightLegs: tr.straight, of: tr.seqIdx.length - 1 });
    coords = tr.coords;
    seq = tr.seqIdx.map((si, k) => ({ s: si, a: Math.round(tr.along[k]) }));
  } else {
    const asm = assembleShape(rel);
    if (asm.gaps) report.gaps.push({ rel: rel.id, ref, wayGaps: asm.gaps });
    coords = asm.coords;
    const cum = cumulative(coords);
    let seg = 0;
    seq = e.seqIdx.map((si) => {
      const pr = coords.length > 1 ? project(coords, cum, stops[si].ll, seg) : { along: 0, offset: 0, seg: 0 };
      seg = pr.seg;
      return { s: si, a: Math.round(pr.along) };
    });
  }
  const cum = cumulative(coords);
  if (seq.length < 2) report.noStops.push({ rel: rel.id, ref, name: t.name, stops: seq.length });
  const variant = {
    rel: rel.id,
    from: t.from ?? "",
    to: t.to ?? "",
    shape: coords.map(([x, y]) => [round5(x), round5(y)]),
    stops: seq.map((x) => x.s),
    along: seq.map((x) => x.a),
    length: Math.round(cum.at(-1) ?? 0),
    ...(breaks.length ? { breaks } : {}),
    ...(e.inferred ? { inferred: e.inferred } : {}),
  };
  if (e.fare?.kind === "zones" && e.tr) {
    // City end of the line: the outgoing direction's first stop.
    const outgoing = entries.find((o) => o.ref === ref && o.alsa && String(o.rel.id).endsWith(":outgoing"));
    const z = zonesFor(e.tr.seqIdx, e.fare, stops[(outgoing ?? e).seqIdx[0]].ll);
    if (z) variant.zones = z;
    else report.zoneless = [...(report.zoneless ?? []), `${ref}:${t.to}`];
  }
  if (!byRef.has(ref)) byRef.set(ref, { ref, brt: isBrt, name: t.name, variants: [], ...(e.fare ? { fare: e.fare } : {}), ...(e.colour ? { colour: e.colour } : {}), ...(e.headway ? { headway: e.headway } : {}), ...(e.runtime ? { runtime: e.runtime } : {}), ...(e.hours ? { hours: e.hours } : {}), ...(e.taxi ? { taxi: true } : {}) });
  byRef.get(ref).variants.push(variant);
}

const order = (l) => (l.brt ? -1 : l.taxi ? 10_000 : parseInt(l.ref) || 999);
const lines = [...byRef.values()].sort((a, b) => order(a) - order(b));
// The Trambus in Amalway's orange (beta.amalway.ma); bus lines keep ALSA's colours.
lines.forEach((l, i) => (l.colour = l.brt ? "#ed6c36" : (l.colour ?? PALETTE[i % PALETTE.length])));
for (const l of lines) if (l.taxi) l.variants.forEach((v) => (v.inferred = undefined));
// Where each line's data comes from, and unconfirmed reports about it (the council's).
for (const l of lines) if (!l.taxi) Object.assign(l, provenance(l));
// Timetables the operator publishes outside its line data (the airport shuttle's page): departures from
// each end, by day type, attached to the direction that starts there.
for (const [ref, tt] of Object.entries(cfg.timetables ?? {})) {
  const l = lines.find((x) => x.ref === ref);
  if (!l) { console.log(`  timetable for line ${ref}: no such line`); continue; }
  const byEnd = new Map(Object.entries(tt.from).map(([end, days]) => [normKey(end), days]));
  l.timetable = l.variants.map((v) => byEnd.get(normKey(v.from)) ?? null);
  const missing = l.variants.filter((_, i) => !l.timetable[i]).map((v) => v.from);
  if (missing.length) console.log(`  timetable for line ${ref}: nothing from ${missing.join(", ")}`);
  if (!l.sources?.some((x) => x.url === tt.source.url)) l.sources = [...(l.sources ?? []), tt.source];
}
// One ticket for two lines (the council's network:transfer): which stops the change happens at.
const transfers = [];
{
  const t = accepted("network:transfer");
  if (t?.lines?.length === 2 && t.at && t.within) {
    const refIdx = new Set(lines.flatMap((l) => (t.lines.includes(l.ref) ? l.variants.flatMap((v) => v.stops) : [])));
    const at = [...refIdx].filter((si) => normKey(stops[si].n.d) === normKey(t.at));
    if (at.length) transfers.push({ lines: t.lines, at, within: t.within });
    else console.log(`  transfer ${t.lines.join(" ⇄ ")}: no stop named ${t.at} on those lines`);
  }
}
// Lines the operator announced that nobody has mapped yet: listed in the council's report.
const missing = decisions.filter((d) => /^line:[^:]+:runs$/.test(d.fact) && d.verdict === "apply" && d.value === true && !byRef.has(d.fact.split(":")[1]));
for (const d of missing) console.log(`  line ${d.fact.split(":")[1]} announced but not in the data: ${d.by[0].note ?? ""}`);

// ALSA often gives both directions of a stop one point, so the map can't say which side of the road
// to wait on. Morocco drives on the right and buses stop on the right: put each direction there, on
// OSM's stop on that side when one is mapped, else a few metres right of the road's centre line.
const sideOf = new Map(); // stop -> metres to the right of travel, for its "near" label
{
  const kx = Math.cos(rad(cfg.center[1]));
  const m = (a, b) => [(b[0] - a[0]) * kx * 111_320, (b[1] - a[1]) * 111_320]; // metres from a to b
  // Where the line runs past p: the nearest point of the shape, and the direction of travel there.
  const along = (shape, p) => {
    let best = { d: Infinity, i: 0, t: 0 };
    for (let i = 0; i < shape.length - 1; i++) {
      const [sx, sy] = m(shape[i], shape[i + 1]), [px, py] = m(shape[i], p);
      const len2 = sx * sx + sy * sy;
      const t = len2 ? Math.max(0, Math.min(1, (px * sx + py * sy) / len2)) : 0;
      const d = Math.hypot(px - sx * t, py - sy * t);
      if (d < best.d) best = { d, i, t };
    }
    if (best.d > 40) return null;
    const a = shape[best.i], b = shape[best.i + 1];
    const at = [a[0] + (b[0] - a[0]) * best.t, a[1] + (b[1] - a[1]) * best.t];
    // A heading over ~30 m, so a kink in the drawn street doesn't decide it.
    let j0 = best.i, j1 = best.i + 1;
    while (j0 > 0 && Math.hypot(...m(shape[j0], at)) < 15) j0--;
    while (j1 < shape.length - 1 && Math.hypot(...m(at, shape[j1])) < 15) j1++;
    const [hx, hy] = m(shape[j0], shape[j1]);
    const n = Math.hypot(hx, hy);
    return n ? { at, h: [hx / n, hy / n] } : null;
  };
  const seen = new Map(); // stop -> { at, h }, or null where the lines through it disagree
  for (const l of lines) {
    if (l.brt || l.taxi) continue;
    for (const v of l.variants)
      for (const si of v.stops) {
        if (stops[si].src !== "alsa") continue;
        const a = along(v.shape, stops[si].ll);
        if (!a) continue;
        const prev = seen.get(si);
        if (prev === undefined) seen.set(si, a);
        else if (prev && prev.h[0] * a.h[0] + prev.h[1] * a.h[1] < 0.5) seen.set(si, null);
      }
  }
  const osm = stopsRaw.elements.filter((e) => e.type === "node" && e.tags?.highway === "bus_stop").map((e) => ({ ll: [e.lon, e.lat], key: normKey(e.tags.name ?? "") }));
  const right = (a, p) => { const [ox, oy] = m(a.at, p); return -(a.h[0] * oy - a.h[1] * ox); }; // metres to the right of travel
  // At a terminus the bus turns around: no side to choose.
  const ends = new Set(lines.flatMap((l) => (l.brt || l.taxi ? [] : l.variants.flatMap((v) => [v.stops[0], v.stops.at(-1)]))));
  const moves = [];
  for (const [si, a] of seen) {
    if (!a || ends.has(si)) continue;
    const s = stops[si];
    const twin = [...seen].some(([sj, b]) => sj !== si && b && dist(stops[sj].ll, s.ll) < 12 && a.h[0] * b.h[0] + a.h[1] * b.h[1] < -0.5);
    if (!twin || right(a, s.ll) > 3) continue;
    const key = normKey(s.n.d ?? "");
    const named = (o) => key && o.key && (o.key.includes(key) || key.includes(o.key));
    const pick = osm.filter((o) => dist(o.ll, s.ll) < 35 && right(a, o.ll) > 3 && (named(o) || dist(o.ll, s.ll) < 20)).sort((x, y) => dist(x.ll, s.ll) - dist(y.ll, s.ll))[0];
    const ll = pick ? pick.ll : [a.at[0] + (a.h[1] * 7) / (kx * 111_320), a.at[1] - (a.h[0] * 7) / 111_320];
    moves.push([si, [round5(ll[0]), round5(ll[1])], pick ? "osm" : "offset"]);
  }
  for (const [si, ll] of moves) stops[si].ll = ll;
  // Every stop with one direction of travel: its heading, for the arrow on the map, and the stop across
  // the road (the other direction within 60 m), so the app can tell a rider on the wrong side to cross.
  for (const [si, a] of seen) {
    if (!a || ends.has(si)) continue;
    sideOf.set(si, (p) => right(a, p));
    stops[si].hd = Math.round(((Math.atan2(a.h[0], a.h[1]) * 180) / Math.PI + 360) % 360);
    let tw, twD = 60;
    for (const [sj, b] of seen) {
      if (sj === si || !b || ends.has(sj) || a.h[0] * b.h[0] + a.h[1] * b.h[1] > -0.5) continue;
      const d = dist(stops[sj].ll, stops[si].ll);
      if (d < twD && right(a, stops[sj].ll) < -3) [tw, twD] = [sj, d];
    }
    if (tw !== undefined) stops[si].tw = tw;
  }
  report.stopSides = { osm: moves.filter((x) => x[2] === "osm").length, offset: moves.filter((x) => x[2] === "offset").length };
  console.log(`  stop sides: ${report.stopSides.osm} moved onto OSM's stop on the right of travel, ${report.stopSides.offset} set off the centre line`);
}

// Each place's nearest other town, to tell apart places with the same name.
places.forEach((p, i) => {
  let best = -1, bestD = 20_000;
  places.forEach((q, j) => {
    if (j === i || (q.k !== "town" && !(p.k !== "area" && p.k !== "town" && q.k === "area")) || q.n.d === p.n.d) return;
    const d = dist(p.ll, q.ll);
    if (d < bestD) {
      bestD = d;
      best = j;
    }
  });
  if (best >= 0) p.in = best;
});

// Names that are only what the place is ("Kiosk", "Pharmacie"): no help telling one stop from another.
const GENERIC = /^(kiosk|kiosque|cafe|snack|pharmacie|pharmacy|mosquee|mosque|restaurant|boutique|epicerie|hanout|parking|atm|guichet|shop|fish restaurant area)$/;
const CLOSE_RANK = { health: 0, station: 0, food: 1, worship: 1, hotel: 1, bank: 2, school: 2, gov: 2, leisure: 2, shop: 3, poi: 4, airport: 0 };
// Overture's "school" covers driving schools and private institutes too: ranked as a shop there.
const closeRank = (p) => (p.src === "ov" && p.k === "school" ? CLOSE_RANK.shop : CLOSE_RANK[p.k]);
// "Near" label for each stop: the closest landmark within 350 m, or what tells it from the stop across
// the road; and its area.
for (const [si, s] of stops.entries()) {
  let near = null, nearD = 350, area = null, areaD = 2500;
  // In sight: the kinds of place people give directions by first (a pharmacy, a café, a mosque), OSM's
  // before Overture's (mapped by hand, more likely still there), then the nearest. Not Overture's
  // catch-all "poi" (offices, agencies), and not a place that only repeats the stop's own name.
  let close = null, closeScore = Infinity, closeD = 0, farAcross = null, farAcrossD = 350, majorAcross = null, majorAcrossD = 100;
  const own = normKey(s.n.d ?? "");
  // Where the other direction's stop is across the road, each is named after something on its own side.
  const across = (p, m) => s.tw !== undefined && sideOf.get(si)?.(p.ll) < -m;
  for (const p of places) {
    const d = dist(s.ll, p.ll);
    if (d <= 50 && p.k in CLOSE_RANK && !(p.src === "ov" && p.k === "poi") && !across(p, 2)) {
      const key = normKey(p.n.d ?? "");
      const score = d + closeRank(p) * 12 + (p.src === "ov" ? 15 : 0);
      if (key && !GENERIC.test(key) && !(own && (key.includes(own) || own.includes(key))) && score < closeScore) [close, closeScore, closeD] = [p, score, d];
    }
    // Landmarks people recognise: OSM places of a kind you'd give directions by.
    const bigShop = p.k === "shop" && /mall|supermarket|department_store|marketplace/.test(p.t ?? "");
    if (p.k === "street" || p.src === "ov" || p.k === "food" || p.k === "bank" || p.k === "poi" || (p.k === "shop" && !bigShop)) continue;
    if (p.k === "area" || p.k === "town") {
      if (d < areaD) {
        areaD = d;
        area = p;
      }
    } else if (across(p, 5)) {
      if (d < farAcrossD) [farAcross, farAcrossD] = [p, d];
      // A place everyone knows, just across: "across from Marjane" tells the sides apart best.
      const major = bigShop || /^(worship|station|school|gov|airport|leisure|hotel)$/.test(p.k) || (p.k === "health" && /hospital|clinic/.test(p.t ?? ""));
      if (major && d <= 100 && d < majorAcrossD) [majorAcross, majorAcrossD] = [p, d];
    } else if (d < nearD) {
      nearD = d;
      near = p;
    }
  }
  // Where the other direction's stop is across the road, the label has to tell the two apart: the usual
  // landmark if it's on this side and in sight, else one everyone knows just across ("across from
  // Marjane"), else whatever is in sight on this side (a café, a shop), else the usual landmark further
  // off, else the one across. Elsewhere the usual landmark stays; what's in sight is for a stop with none.
  let isAcross = false;
  if (s.tw !== undefined && !(near && nearD <= 80)) {
    if (majorAcross) [near, nearD, isAcross] = [majorAcross, majorAcrossD, true];
    else if (close) [near, nearD] = [close, closeD];
  } else if (!near && close) [near, nearD] = [close, closeD];
  if (!near && farAcross) [near, nearD, isAcross] = [farAcross, farAcrossD, true];
  if (near) s.near = places.indexOf(near);
  if (isAcross) s.na = 1;
  else if (near && nearD <= 50) s.nc = 1; // close enough to see from the stop
  if (area) s.area = places.indexOf(area);
}

// Names as riders read them (scripts/names.mjs): one spelling per place, accents, no ALSA markers.
// The operator's own spelling stays searchable (`alt`).
{
  const known = new Set(stops.map((st) => nameKey(st.n.d ?? "")));
  for (const st of stops) {
    const fixed = fixName(st.n.d, known);
    if (fixed && fixed !== st.n.d) st.n = { ...st.n, d: fixed, alt: st.n.d };
  }
  for (const l of lines) {
    if (l.taxi) continue;
    l.name = fixName(l.name, known);
    for (const v of l.variants) Object.assign(v, { from: endName(fixName(v.from, known)), to: endName(fixName(v.to, known)) });
    l.name = l.name.split(" – ").map((x) => endName(x)).join(" – ");
  }
  // Arabic script for the Darija screens, where a source gives it (scripts/arabic-names.ts); the
  // others stay in Latin script.
  const ar = fs.existsSync(`cities/${city}-names-ar.json`) ? JSON.parse(fs.readFileSync(`cities/${city}-names-ar.json`, "utf8")) : {};
  const arOf = (name) => ar[name];
  let given = 0;
  for (const st of stops) if (!st.n.ar && ar[st.n.d]) { st.n.ar = ar[st.n.d]; given++; }
  for (const l of lines) {
    if (l.taxi) continue;
    for (const v of l.variants) {
      const from = arOf(v.from), to = arOf(v.to);
      if (from || to) v.ar = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
    }
  }
  if (given) console.log(`${given} stop names in Arabic script`);
  // One Arabic form per place: the operator's spelling replaces the map's (scripts/arabic-names.ts).
  const placesAr = fs.existsSync(`cities/${city}-places-ar.json`) ? JSON.parse(fs.readFileSync(`cities/${city}-places-ar.json`, "utf8")) : {};
  for (const p of places) if (p.n.d && placesAr[p.n.d]) p.n.ar = placesAr[p.n.d];
  // An area named like a stop takes the stop's spelling, so the title and the line under it agree.
  const stopAr = new Map(stops.filter((st) => st.n.ar).map((st) => [st.n.d, st.n.ar]));
  for (const p of places) if (p.n.ar && stopAr.has(p.n.d) && stopAr.get(p.n.d) !== p.n.ar) p.n.ar = stopAr.get(p.n.d);
  // Two areas with one Latin name (OSM maps the same district twice) take one spelling: the one more
  // stops sit in, else the fuller one (with its hamza or article).
  const areaForms = new Map();
  for (const st of stops) {
    const p = st.area !== undefined ? places[st.area] : undefined;
    if (!p?.n.ar) continue;
    const m = areaForms.get(p.n.d) ?? areaForms.set(p.n.d, new Map()).get(p.n.d);
    m.set(p.n.ar, (m.get(p.n.ar) ?? 0) + 1);
  }
  for (const [latin, m] of areaForms) {
    if (m.size < 2) continue;
    const best = [...m].sort((x, y) => y[1] - x[1] || y[0].length - x[0].length)[0][0];
    for (const p of places) if (p.n.d === latin && p.n.ar) p.n.ar = best;
  }
  // A Latin name a rider sees as a stop or an area must have one Arabic form only.
  const forms = new Map();
  const note = (latin, ar) => { if (latin && ar) (forms.get(latin) ?? forms.set(latin, new Set()).get(latin)).add(ar); };
  for (const st of stops) note(st.n.d, st.n.ar);
  for (const st of stops) if (st.area !== undefined) note(places[st.area]?.n.d, places[st.area]?.n.ar);
  const clash = [...forms].filter(([, s]) => s.size > 1);
  if (clash.length) throw new Error(`names with 2 Arabic forms: ${clash.map(([l, s]) => `${l} = ${[...s].join(" / ")}`).join("; ")}`);
}

// Stops that no line uses can't be routed through; keep only used ones.
const out = {
  city: cfg.id,
  name: cfg.name,
  bbox: cfg.bbox,
  center: cfg.center,
  zoom: cfg.zoom,
  osmTimestamp: routesRaw.osm3s?.timestamp_osm_base,
  ...(cfg.petitTaxi ? { petitTaxi: { start: cfg.petitTaxi.start, perKm: cfg.petitTaxi.perKm, minFare: cfg.petitTaxi.minFare, night: cfg.petitTaxi.night, nightFrom: cfg.petitTaxi.nightFrom, nightTo: cfg.petitTaxi.nightTo } } : {}),
  communes,
  ...(cfg.airportTaxi ? { airportTaxi: { at: cfg.airportTaxi.at, radius: cfg.airportTaxi.radius, fares: cfg.airportTaxi.fares } } : {}),
  ...(alsa ? { alsaFetched: (await readFile(`${ALSA_DIR}/fetched-at.txt`, "utf8").catch(() => "")).trim() || undefined } : {}),
  stops,
  places,
  lines,
  ...(transfers.length ? { transfers } : {}),
};
await mkdir("public/data", { recursive: true });
const json = JSON.stringify(out);
await writeFile(`public/data/${city}.json`, json);
await mkdir(`data/reports`, { recursive: true });
await writeFile(`data/reports/${city}.json`, JSON.stringify(report, null, 2));
// Ride times riders shared (data/council/measured.json, from scripts/fetch-times.mjs), against the
// estimate: reported for now (data/reports/measured.md, not in git); the app keeps its estimates.
const measuredMd = await (async () => {
  const m = JSON.parse(await readFile("data/council/measured.json", "utf8").catch(() => "null"));
  if (!m?.items?.length) return "";
  const rows = [];
  for (const it of m.items.filter((x) => x.k === "hop")) {
    const line = lines.find((l) => l.ref === it.line);
    const v = line?.variants.find((x) => String(x.rel) === it.dir);
    const i = v ? v.stops.findIndex((si, k) => String(stops[si].id) === it.a && String(stops[v.stops[k + 1]]?.id) === it.b) : -1;
    if (i < 0) continue;
    const clock = rideClock(v.along, line.runtime);
    const est = Math.round(clock[i + 1] - clock[i]);
    rows.push({ line: it.line, from: stops[v.stops[i]].n.d, to: stops[v.stops[i + 1]].n.d, measured: it.median, est, rides: it.rides, off: it.median / est - 1 });
  }
  rows.sort((a, b) => Math.abs(b.off) - Math.abs(a.off));
  const waits = m.items.filter((x) => x.k === "wait");
  const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  return [
    "",
    "## Measured by riders",
    "",
    `From ${m.fetched}: ${rows.length} stop-to-stop times and ${waits.length} waits where at least ${m.minRides} rides on ${m.minDays} days agree. The app still uses its estimates.`,
    "",
    ...rows.slice(0, 20).map((r) => `- line ${r.line}, ${r.from} → ${r.to}: ${fmt(r.measured)} measured (${r.rides} rides), ${fmt(r.est)} estimated (${r.off >= 0 ? "+" : ""}${Math.round(r.off * 100)} %)`),
    "",
  ].join("\n");
})();
await writeFile(
  `data/reports/council.md`,
  councilReport(decisions) + (missing.length ? `\n## Announced lines missing from the data\n\n${missing.map((d) => `- ${d.fact.split(":")[1]}: ${d.by[0].note ?? ""} <${d.by[0].source.url ?? ""}>`).join("\n")}\n` : ""),
);
await writeFile(`data/reports/council.json`, JSON.stringify(decisions, null, 2));
// The riders' times are the project's own: their report stays on this machine (gitignored).
if (measuredMd) await writeFile(`data/reports/measured.md`, `# Measured by riders\n${measuredMd.replace(/^\n## Measured by riders\n/, "")}`);
else await rm(`data/reports/measured.md`, { force: true });
const tally = (v) => decisions.filter((d) => d.verdict === v).length;
console.log(`council: ${decisions.length} facts, ${tally("apply")} decided, ${tally("flag")} unconfirmed, ${tally("watch")} on watch`);
const variants = lines.reduce((n, l) => n + l.variants.length, 0);
const routable = lines.filter((l) => l.variants.some((v) => v.stops.length >= 2)).length;
console.log(`${lines.length} lines (${routable} with stops), ${variants} directions, ${stops.length} stops, ${places.length} places`);
console.log(`${report.reordered.filter((r) => r.after < r.before).length} of ${report.reordered.length} scrambled directions repaired`);
console.log(`${report.untrusted.length} untrusted sections (stop order wrong), in ${new Set(report.untrusted.map((u) => u.rel)).size} directions`);
console.log(`${(json.length / 1024).toFixed(0)} KiB; shape gaps in ${report.gaps.length} directions, ${report.noStops.length} directions without stops, ${report.farStops.length} stops >150 m off their path`);
