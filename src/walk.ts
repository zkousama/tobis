// Walking distances and paths along streets, computed on the phone from a
// compact street graph (see scripts/build-walk.mjs for the file format).
import { dist, type LngLat } from "./geo.ts";
import type { WalkFn } from "./router.ts";
import { DETOUR } from "./router.ts";

export interface WalkGraph {
  n: number;
  lon: Float64Array;
  lat: Float64Array;
  off: Uint32Array; // CSR offsets, n + 1
  to: Uint32Array;
  len: Uint16Array; // decimetres
  side?: Uint8Array; // a bit per edge: a sidewalk mapped on its own
}

const isSide = (g: WalkGraph, e: number) => !!g.side && (g.side[e >> 3] & (1 << (e & 7))) !== 0;
// Sidewalks cost a little more to choose, so a walk keeps to the street the map draws beside them.
const SIDE_COST = 1.3;

export function parseWalkGraph(buf: ArrayBuffer): WalkGraph {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "WLK1") throw new Error("not a walk graph");
  const n = dv.getUint32(4, true);
  const e = dv.getUint32(8, true);
  let p = 12;
  const coords = new Int32Array(buf, p, n * 2);
  p += n * 8;
  const off = new Uint32Array(buf, p, n + 1);
  p += (n + 1) * 4;
  const to = new Uint32Array(buf, p, e);
  p += e * 4;
  const len = new Uint16Array(buf, p, e);
  p += e * 2;
  // Sidewalk edges, a bit each (older files don't have them).
  const side = buf.byteLength >= p + Math.ceil(e / 8) ? new Uint8Array(buf, p, Math.ceil(e / 8)) : undefined;
  // Coordinates are delta-encoded micro-degrees.
  const lon = new Float64Array(n);
  const lat = new Float64Array(n);
  let x = 0, y = 0;
  for (let i = 0; i < n; i++) {
    x += coords[2 * i];
    y += coords[2 * i + 1];
    lon[i] = x / 1e6;
    lat[i] = y / 1e6;
  }
  return { n, lon, lat, off, to, len, side };
}

class Heap {
  k: number[] = [];
  v: number[] = [];
  push(key: number, val: number) {
    const { k, v } = this;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): [number, number] {
    const { k, v } = this;
    const tk = k[0], tv = v[0];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return [tk, tv];
  }
  get size() {
    return this.k.length;
  }
}

/** Where a point joins the street graph: the nearest spot on the nearest street (edge u-v, a fraction t
 *  of the way from u), not the nearest corner, which can be behind the walker along the street. */
interface Snap {
  u: number;
  v: number;
  t: number;
  len: number; // the edge, in metres
  point: LngLat;
  d: number; // metres from the point to the street
}

interface Tree {
  key: string;
  root: LngLat;
  snap: Snap;
  d: Map<number, number>; // node -> metres from the root
  prev: Map<number, number>;
}

export class Walker {
  private g: WalkGraph;
  private cell = 0.0015;
  private grid = new Map<number, number[]>();
  private egrid = new Map<number, number[]>(); // cell -> edges (CSR index, u < v) passing through it
  private efrom: Uint32Array; // CSR index -> its source node
  private trees: Tree[] = [];
  readonly reach: number;

  constructor(g: WalkGraph, reach = 3000) {
    this.g = g;
    this.reach = reach;
    for (let i = 0; i < g.n; i++) {
      if (g.off[i + 1] === g.off[i]) continue;
      const k = this.cellKey(g.lon[i], g.lat[i]);
      let c = this.grid.get(k);
      if (!c) this.grid.set(k, (c = []));
      c.push(i);
    }
    // Every street piece, in each cell it passes through, so the nearest street is found even far from
    // its ends (a long straight street has no corner near its middle).
    this.efrom = new Uint32Array(g.to.length);
    for (let u = 0; u < g.n; u++) for (let e = g.off[u]; e < g.off[u + 1]; e++) this.efrom[e] = u;
    for (let e = 0; e < g.to.length; e++) {
      const u = this.efrom[e], v = g.to[e];
      if (u >= v) continue;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(g.lon[v] - g.lon[u]), Math.abs(g.lat[v] - g.lat[u])) / (this.cell / 2)));
      let last = NaN;
      for (let k = 0; k <= steps; k++) {
        const key = this.cellKey(g.lon[u] + ((g.lon[v] - g.lon[u]) * k) / steps, g.lat[u] + ((g.lat[v] - g.lat[u]) * k) / steps);
        if (key === last) continue;
        last = key;
        let c = this.egrid.get(key);
        if (!c) this.egrid.set(key, (c = []));
        if (c[c.length - 1] !== e) c.push(e);
      }
    }
  }
  private cellKey(lon: number, lat: number) {
    return Math.floor(lon / this.cell) * 100000 + Math.floor(lat / this.cell);
  }
  /** The nearest spot on the nearest street within maxM, or null. */
  snap(p: LngLat, maxM = 250): Snap | null {
    const g = this.g;
    const cx = Math.floor(p[0] / this.cell), cy = Math.floor(p[1] / this.cell);
    const kx = Math.cos((p[1] * Math.PI) / 180);
    let best = null as Snap | null, side = null as Snap | null;
    const seen = new Set<number>();
    for (let r = 0; r <= 2; r++) {
      for (let x = cx - r; x <= cx + r; x++)
        for (let y = cy - r; y <= cy + r; y++) {
          if (r && Math.abs(x - cx) < r && Math.abs(y - cy) < r) continue;
          for (const e of this.egrid.get(x * 100000 + y) ?? []) {
            if (seen.has(e)) continue;
            seen.add(e);
            const u = this.efrom[e], v = g.to[e];
            const ax = (g.lon[u] - p[0]) * kx, ay = g.lat[u] - p[1];
            const dx = (g.lon[v] - g.lon[u]) * kx, dy = g.lat[v] - g.lat[u];
            const l2 = dx * dx + dy * dy;
            const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
            const q: LngLat = [g.lon[u] + (g.lon[v] - g.lon[u]) * t, g.lat[u] + (g.lat[v] - g.lat[u]) * t];
            const d = dist(p, q);
            const snap = { u, v, t, len: g.len[e] / 10, point: q, d };
            // A walk joins a sidewalk only when no street is near: the map doesn't draw sidewalks.
            if (isSide(g, e)) {
              if (!side || d < side.d) side = snap;
            } else if (!best || d < best.d) best = snap;
          }
        }
      // Anything in a farther ring is at least r cells away.
      if (best && best.d < this.cell * 96_000 * r) break;
    }
    if (side && (!best || best.d > side.d + 25)) best = side;
    return best && best.d <= maxM ? best : null;
  }
  private tree(root: LngLat, reach = this.reach): Tree | null {
    const key = `${reach}:${root[0].toFixed(6)},${root[1].toFixed(6)}`;
    const hit = this.trees.find((t) => t.key === key);
    if (hit) return hit;
    const s = this.snap(root);
    if (!s) return null;
    // From the spot on the street, both ways along it.
    const d = new Map<number, number>([[s.u, s.t * s.len], [s.v, (1 - s.t) * s.len]]);
    const prev = new Map<number, number>([[s.u, -1], [s.v, -1]]);
    const heap = new Heap();
    heap.push(s.t * s.len, s.u);
    heap.push((1 - s.t) * s.len, s.v);
    const g = this.g;
    while (heap.size) {
      const [c, u] = heap.pop();
      if (c > (d.get(u) ?? Infinity) || c > reach) continue;
      for (let e = g.off[u]; e < g.off[u + 1]; e++) {
        const v = g.to[e];
        const nc = c + (g.len[e] / 10) * (isSide(g, e) ? SIDE_COST : 1);
        if (nc < (d.get(v) ?? Infinity)) {
          d.set(v, nc);
          prev.set(v, u);
          heap.push(nc, v);
        }
      }
    }
    const t: Tree = { key, root, snap: s, d, prev };
    this.trees.unshift(t);
    this.trees.length = Math.min(this.trees.length, 6);
    return t;
  }

  /** Street walking distance and path from a to b, or a straight-line estimate. */
  walk: WalkFn = (a, b, reach = this.reach) => {
    const crow = dist(a, b);
    if (crow < 60) return { metres: crow };
    // Reuse a search rooted at either end (searches are undirected).
    const keyA = `${reach}:${a[0].toFixed(6)},${a[1].toFixed(6)}`;
    const keyB = `${reach}:${b[0].toFixed(6)},${b[1].toFixed(6)}`;
    const haveB = this.trees.some((t) => t.key === keyB);
    const haveA = this.trees.some((t) => t.key === keyA);
    const fromB = haveB && !haveA;
    const tr = this.tree(fromB ? b : a, reach);
    const other = fromB ? a : b;
    const end = tr ? this.snap(other) : null;
    if (!tr || !end) return { metres: crow * DETOUR };
    const rs = tr.snap;
    // Both on the same street piece: along it, no corner between.
    const same = (rs.u === end.u && rs.v === end.v) ? Math.abs(rs.t - end.t) * rs.len : Infinity;
    // Else in by whichever end of the other's street piece is nearer.
    const viaU = (tr.d.get(end.u) ?? Infinity) + end.t * end.len;
    const viaV = (tr.d.get(end.v) ?? Infinity) + (1 - end.t) * end.len;
    const along = Math.min(same, viaU, viaV);
    if (along === Infinity) return { metres: crow * DETOUR };
    // A path much longer than the straight line means the graph is missing a link.
    if (rs.d + along + end.d > crow * 3 + 300) return { metres: crow * DETOUR };
    const nodes: number[] = [];
    if (along !== same) for (let u = viaU <= viaV ? end.u : end.v; u !== -1 && u !== undefined; u = tr.prev.get(u)!) nodes.push(u);
    // From the root's spot on its street, through the corners, to the other's spot on its street.
    const inner: LngLat[] = [rs.point, ...nodes.reverse().map((i): LngLat => [this.g.lon[i], this.g.lat[i]]), end.point];
    // Metres along the path itself: the graph's lengths carry a small cost on sidewalks, to choose by.
    let metres = rs.d + end.d;
    for (let i = 1; i < inner.length; i++) metres += dist(inner[i - 1], inner[i]);
    const path: LngLat[] = fromB ? [a, ...inner.reverse(), b] : [a, ...inner, b];
    return { metres, path };
  };
}

export async function loadWalkGraph(url: string): Promise<WalkFn> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`walk graph: HTTP ${res.status}`);
  const w = new Walker(parseWalkGraph(await unzipped(await res.arrayBuffer())));
  return w.walk;
}
/** The file as built, whether it came compressed (the built app), already opened by the browser, or as it was
 *  kept by an older version. */
export async function unzipped(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const b = new Uint8Array(buf);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  // iPhones before iOS 16.4 can't do it themselves.
  if (typeof DecompressionStream === "undefined") return (await import("fflate")).gunzipSync(b).buffer as ArrayBuffer;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
