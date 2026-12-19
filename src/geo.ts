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
 * A walk that reaches the stop and goes on (the street graph's nearest corner is past it) ends at the stop:
 * on its street up to the first corner within `withinM` of it, then the last few steps to it. The rest of
 * the path stays exactly on its streets.
 */
export function endAtStop(path: LngLat[], withinM = 20): LngLat[] {
  if (path.length < 3) return path;
  const end = path[path.length - 1];
  const reach = path.findIndex((v, i) => i > 0 && i < path.length - 1 && dist(v, end) < withinM);
  return reach > 0 ? [...path.slice(0, reach + 1), end] : path;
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

/**
 * The last steps of a walk to a stop on a bus road (or, with atEnd false, the first steps from one): along
 * the road to level with the stop, then straight across to it, as a person crosses, instead of a diagonal
 * over the road. `line` is the bus line's shape and `alongM` the stop's place on it. The road's direction is
 * taken over 60 m of the line, so a spur the line makes into the stop isn't walked. Only when the walk's
 * corner is on that road and close to the stop; otherwise the path is left as it is.
 */
export function crossToStop(path: LngLat[], line: LngLat[], alongM: number, atEnd = true): LngLat[] {
  if (path.length < 2 || line.length < 2) return path;
  const p = atEnd ? path : [...path].reverse();
  const stop = p[p.length - 1], corner = p[p.length - 2];
  const s = projectNear(line, stop, alongM), k = projectNear(line, corner, alongM);
  if (s.offset > 30 || k.offset > 12 || Math.abs(k.along - s.along) > 80) return path;
  // The road's direction around the stop, and the point on it level with the stop, from the corner.
  const at = (m: number) => sliceLine(line, Math.max(0, m), Math.max(0, m) + 0.01)[0];
  const r0 = at(s.along - 30), r1 = at(s.along + 30);
  if (!r0 || !r1) return path;
  const kx = Math.cos(rad(corner[1]));
  const dx = (r1[0] - r0[0]) * kx, dy = r1[1] - r0[1], n2 = dx * dx + dy * dy;
  if (!n2) return path;
  const t = ((stop[0] - corner[0]) * kx * dx + (stop[1] - corner[1]) * dy) / n2;
  const level: LngLat = [corner[0] + (t * dx) / kx, corner[1] + t * dy];
  if (dist(corner, level) < 3 || dist(level, stop) < 3) return path;
  // Already coming along the road and past the stop: cross on the way, not after walking back.
  const before = p.length > 2 ? p[p.length - 3] : undefined;
  const back = before && dist(before, corner) > 3 && Math.abs(((bearing(corner, level) - bearing(before, corner) + 540) % 360) - 180) > 150;
  const out = back ? [...p.slice(0, -2), level, stop] : [...p.slice(0, -1), level, stop];
  return atEnd ? out : out.reverse();
}
