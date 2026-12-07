export type LngLat = [number, number];

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function dist(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Compass bearing from a to b, degrees clockwise from north. */
export function bearing(a: LngLat, b: LngLat): number {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Nearest point on a polyline: distance along it, and how far p is from it. */
export function projectOnLine(line: LngLat[], p: LngLat, fromSeg = 0, toSeg = line.length - 1) {
  let best = { along: 0, offset: Infinity, seg: fromSeg, point: line[fromSeg] ?? p };
  const kx = Math.cos(rad(p[1]));
  let cum = 0;
  for (let i = 0; i < Math.min(toSeg, line.length - 1); i++) {
    const a = line[i];
    const b = line[i + 1];
    const segLen = dist(a, b);
    if (i >= fromSeg) {
      const ax = (a[0] - p[0]) * kx, ay = a[1] - p[1];
      const dx = (b[0] - a[0]) * kx, dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const q: LngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const off = dist(q, p);
      if (off < best.offset) best = { along: cum + segLen * t, offset: off, seg: i, point: q };
    }
    cum += segLen;
  }
  return best;
}

/**
 * A walk drawn beside a bus line, not on it: each inner vertex (the ends stay put) closer than minM to any of
 * the lines moves out to minM, on the side it's already on. The walk graph has no pavement along some roads,
 * so the route is the same; only its drawing steps aside.
 */
export function clearOf(path: LngLat[], lines: LngLat[][], minM = 14): LngLat[] {
  if (!lines.length || path.length < 2) return path;
  // A walk that reaches the stop and goes on (the street graph's nearest corner is past it) ends at the stop.
  const end = path[path.length - 1];
  const reach = path.findIndex((v, i) => i > 0 && i < path.length - 1 && dist(v, end) < 20);
  if (reach > 0) path = [...path.slice(0, reach), end];
  // One side for the whole walk: the side its start is on.
  const sideOf = (v: LngLat, line: LngLat[]) => {
    const p = projectOnLine(line, v);
    const a = line[p.seg], b = line[Math.min(p.seg + 1, line.length - 1)];
    return Math.sign((b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0])) || 1;
  };
  const sides = lines.map((l) => (l.length > 1 ? sideOf(path[0], l) : 1));
  return path.map((v, i) => {
    if (i === 0 || i === path.length - 1) return v; // the ends stay: the start, the stop
    let out = v;
    if (dist(v, end) < 25) return v; // the last steps go straight to the stop
    for (const [li, line] of lines.entries()) {
      if (line.length < 2) continue;
      const p = projectOnLine(line, out);
      if (p.offset >= minM && sideOf(out, line) === sides[li]) continue;
      const kx = Math.cos(rad(out[1]));
      // Out to the walk's own side of the line.
      const a = line[p.seg], b = line[Math.min(p.seg + 1, line.length - 1)];
      let ux = -(b[1] - a[1]) * sides[li], uy = (b[0] - a[0]) * kx * sides[li];
      let n = Math.hypot(ux, uy);
      if (n < 1e-12) {
        ux = (out[0] - p.point[0]) * kx;
        uy = out[1] - p.point[1];
        n = Math.hypot(ux, uy) || 1;
      }
      const deg = minM / 111_320; // metres to degrees of latitude
      out = [p.point[0] + ((ux / n) * deg) / kx, p.point[1] + (uy / n) * deg];
    }
    return out;
  });
}

/** The part of a polyline between two distances along it. */
export function sliceLine(line: LngLat[], fromM: number, toM: number): LngLat[] {
  const out: LngLat[] = [];
  let cum = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const len = dist(a, b);
    const s = cum, e = cum + len;
    if (e >= fromM && s <= toM) {
      const lerp = (m: number): LngLat => {
        const t = len ? (m - s) / len : 0;
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      };
      if (!out.length) out.push(fromM > s ? lerp(fromM) : a);
      out.push(toM < e ? lerp(toM) : b);
    }
    cum = e;
    if (cum > toM) break;
  }
  return out;
}

/** Fixed-size grid over lon/lat for quick "what's near here" lookups. */
export class Grid<T> {
  private cells = new Map<string, { p: LngLat; v: T }[]>();
  private readonly step: number;
  constructor(cellMetres = 300) {
    this.step = cellMetres / 111_320;
  }
  private key(x: number, y: number) {
    return `${x}:${y}`;
  }
  add(p: LngLat, v: T) {
    const k = this.key(Math.floor(p[0] / this.step), Math.floor(p[1] / this.step));
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, (c = []));
    c.push({ p, v });
  }
  /** Items within `radius` metres of p, nearest first. */
  near(p: LngLat, radius: number): { v: T; d: number }[] {
    const r = Math.ceil(radius / 111_320 / this.step / Math.cos(rad(p[1]))) + 1;
    const cx = Math.floor(p[0] / this.step), cy = Math.floor(p[1] / this.step);
    const out: { v: T; d: number }[] = [];
    for (let x = cx - r; x <= cx + r; x++)
      for (let y = cy - r; y <= cy + r; y++)
        for (const it of this.cells.get(this.key(x, y)) ?? []) {
          const d = dist(p, it.p);
          if (d <= radius) out.push({ v: it.v, d });
        }
    return out.sort((a, b) => a.d - b.d);
  }
}

/** Whether p is inside a polygon given as rings (even-odd rule). */
export function inPolygon(p: LngLat, rings: LngLat[][]): boolean {
  let inside = false;
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/**
 * Whether `from` is across the road from a stop: buses stop on the right of travel (`hd`, degrees from
 * north), so someone on the left of it must cross. Only for a short walk, where the stop's street is
 * the one between them, and only beside the stop, not far up or down the road.
 */
export function onFarSide(from: LngLat, stop: { ll: LngLat; hd?: number }, walkMetres: number, margin = 5) {
  if (stop.hd === undefined || walkMetres > 300) return false;
  const kx = Math.cos((stop.ll[1] * Math.PI) / 180);
  const ox = (from[0] - stop.ll[0]) * kx * 111_320, oy = (from[1] - stop.ll[1]) * 111_320;
  const hx = Math.sin((stop.hd * Math.PI) / 180), hy = Math.cos((stop.hd * Math.PI) / 180);
  const right = hy * ox - hx * oy; // metres to the right of travel
  const ahead = hx * ox + hy * oy;
  return right < -margin && Math.abs(ahead) < 120;
}

/** Where a stop falls on its line, looked for only near where the data says it is (within win metres
 *  along), so a route passing the same street twice never snaps to the wrong pass. */
export function projectNear(line: LngLat[], p: LngLat, alongM: number, win = 200) {
  let cum = 0, from = 0, to = line.length - 1;
  for (let i = 0; i < line.length - 1; i++) {
    const next = cum + dist(line[i], line[i + 1]);
    if (next < alongM - win) from = i + 1;
    if (cum > alongM + win) { to = i; break; }
    cum = next;
  }
  return projectOnLine(line, p, Math.min(from, line.length - 2), Math.max(to, from + 1));
}
