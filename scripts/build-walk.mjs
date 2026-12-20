// Packs the walkable street network into public/data/<city>-walk.bin for
// offline walking directions on the phone.
//
// Format (little-endian): "WLK1", u32 nodes, u32 edges,
// i32[2n] delta-encoded micro-degree lon/lat, u32[n+1] edge offsets,
// u32[e] edge targets, u16[e] edge lengths in decimetres, then a bit per edge (u8[ceil(e/8)], edge k in
// byte k>>3, bit k&7) set for sidewalks.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { RoadGraph } from "./roadgraph.mjs";

const city = process.argv[2] ?? "agadir";
const raw = JSON.parse(await readFile(`data/raw/${city}/roads.json`, "utf8"));
const g = new RoadGraph(raw);
// Sidewalks mapped as their own ways jog at every corner and aren't on the offline map, so a walk along
// one looks like it crosses blank ground. They're marked: the app takes the street beside them, and a
// sidewalk only where it's the way through.
const sidewalk = new Set(raw.elements.filter((w) => w.type === "way" && w.tags?.footway === "sidewalk").map((w) => w.id));
// A square mapped as an area: its outline is the edge of a filled shape on the map, not a path, and a walk
// around it loops over nothing. So the outline is left out and the square is crossed instead: straight
// between each pair of points where a street or path meets it, as people cross a square.
const square = new Set(raw.elements.filter((w) => w.type === "way" && w.tags?.area === "yes").map((w) => w.id));

// Keep nodes with a walkable edge; collapse chains of degree-2 nodes within 2 m of
// straight, so the file stays small and a drawn walk stays inside its street (a
// street is drawn about 5 m wide close in; at 4 m the dots cut across bends).
const n0 = g.coord.length;
const walkAdj = Array.from({ length: n0 }, (_, i) => {
  const seen = new Map(); // neighbour -> { len, side }
  for (const e of g.adj[i]) {
    if (!e.walk || e.to === i || square.has(e.way)) continue;
    const side = sidewalk.has(e.way), cost = (l) => l.len * (l.side ? 1.3 : 1);
    const was = seen.get(e.to);
    if (!was || cost(was) > cost({ len: e.len, side })) seen.set(e.to, { len: e.len, side });
  }
  return seen;
});
for (const w of raw.elements) {
  if (w.type !== "way" || !square.has(w.id)) continue;
  const entries = [...new Set(w.nodes.map((id) => g.index.get(id)).filter((i) => i !== undefined && g.adj[i].some((e) => e.walk && !square.has(e.way))))];
  for (const a of entries)
    for (const b of entries) {
      if (a >= b) continue;
      const [ax, ay] = g.coord[a], [bx, by] = g.coord[b];
      const len = Math.hypot((bx - ax) * 111_320 * Math.cos((ay * Math.PI) / 180), (by - ay) * 110_540);
      const was = walkAdj[a].get(b);
      if (was && was.len <= len) continue;
      walkAdj[a].set(b, { len, side: false });
      walkAdj[b].set(a, { len, side: false });
    }
}

const kx = Math.cos((30.4 * Math.PI) / 180) * 111_320, ky = 110_540;
function offLine(a, b, p) {
  const ax = g.coord[a][0] * kx, ay = g.coord[a][1] * ky;
  const bx = g.coord[b][0] * kx - ax, by = g.coord[b][1] * ky - ay;
  const px = g.coord[p][0] * kx - ax, py = g.coord[p][1] * ky - ay;
  const len2 = bx * bx + by * by;
  const t = len2 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
  return Math.hypot(px - t * bx, py - t * by);
}
// The street points each merged edge stands for, so every merge is checked against all of them: checking
// only the point being removed lets the error add up along a gentle curve.
const via = new Map(); // "a,b" (a < b) -> original nodes between a and b
const key = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
let removed = 0;
for (let i = 0; i < n0; i++) {
  const nb = walkAdj[i];
  if (nb.size !== 2) continue;
  const [[a, la], [b, lb]] = [...nb.entries()];
  if (a === b || walkAdj[a].has(b) || la.side !== lb.side) continue;
  const pts = [i, ...(via.get(key(a, i)) ?? []), ...(via.get(key(i, b)) ?? [])];
  if (pts.some((q) => offLine(a, b, q) > 2)) continue;
  // Bypass i with one edge a-b of the combined length.
  walkAdj[a].delete(i);
  walkAdj[b].delete(i);
  walkAdj[a].set(b, { len: la.len + lb.len, side: la.side });
  walkAdj[b].set(a, { len: la.len + lb.len, side: la.side });
  via.delete(key(a, i));
  via.delete(key(i, b));
  via.set(key(a, b), pts);
  nb.clear();
  removed++;
}

const keep = [];
const newIndex = new Int32Array(n0).fill(-1);
for (let i = 0; i < n0; i++) {
  if (!walkAdj[i].size) continue;
  newIndex[i] = keep.length;
  keep.push(i);
}
const n = keep.length;
let e = 0;
for (const i of keep) e += walkAdj[i].size;

const buf = Buffer.alloc(12 + n * 8 + (n + 1) * 4 + e * 4 + e * 2 + Math.ceil(e / 8));
buf.write("WLK1", 0, "ascii");
buf.writeUInt32LE(n, 4);
buf.writeUInt32LE(e, 8);
let p = 12;
let px = 0, py = 0;
for (const i of keep) {
  const x = Math.round(g.coord[i][0] * 1e6), y = Math.round(g.coord[i][1] * 1e6);
  buf.writeInt32LE(x - px, p);
  buf.writeInt32LE(y - py, p + 4);
  px = x;
  py = y;
  p += 8;
}
const offAt = p;
const toAt = offAt + (n + 1) * 4;
const lenAt = toAt + e * 4;
const sideAt = lenAt + e * 2;
let k = 0;
keep.forEach((i, ni) => {
  buf.writeUInt32LE(k, offAt + ni * 4);
  for (const [to, { len, side }] of walkAdj[i]) {
    buf.writeUInt32LE(newIndex[to], toAt + k * 4);
    buf.writeUInt16LE(Math.min(65535, Math.round(len * 10)), lenAt + k * 2);
    if (side) buf[sideAt + (k >> 3)] |= 1 << (k & 7);
    k++;
  }
});
buf.writeUInt32LE(k, offAt + n * 4);

await mkdir("public/data", { recursive: true });
await writeFile(`public/data/${city}-walk.bin`, buf);
console.log(`walk graph: ${n} nodes (${removed} straight-chain nodes folded), ${e} edges, ${(buf.length / 1048576).toFixed(1)} MiB`);
