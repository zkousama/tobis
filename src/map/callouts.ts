// Route callouts: each trip's time and lines, tagged onto its route.
import type { Map as MLMap, Marker } from "maplibre-gl";
import type { LngLat } from "../geo.ts";

export class Callouts {
  private map: MLMap;
  private routes: () => GeoJSON.Feature[]; // the trips on screen
  private all: { mk: Marker; path: LngLat[]; on: boolean; f?: number; side?: "up" | "down" }[] = [];
  constructor(map: MLMap, routes: () => GeoJSON.Feature[]) {
    this.map = map;
    this.routes = routes;
  }
  add(mk: Marker, path: LngLat[], on: boolean) {
    this.all.push({ mk, path, on });
    this.soon();
  }
  clear() {
    this.all = [];
  }
  get any() {
    return this.all.length > 0;
  }

  /**
   * Put each callout where it overlaps nothing, in screen space once the map has stopped moving: the
   * chosen trip's first (always shown), then the others, each trying points along its route. One that
   * finds no room is hidden, as a maps app drops a label rather than pile it on another.
   */
  soon() {
    if (this.pending) return;
    this.pending = true;
    const run = () => {
      this.pending = false;
      this.layout();
    };
    if (this.map.isMoving()) {
      this.map.once("moveend", run);
      // If the map never reports it has stopped, place them anyway.
      setTimeout(() => this.pending && run(), 1500);
    } else requestAnimationFrame(run);
  }
  private pending = false;
  /** Place the callouts again: the panel changed size, so the free part of the map did too. */
  again() {
    if (this.all.length) this.soon();
  }
  layout() {
    // Keep clear of everything else on the map: stop labels, the start and end pins, the panel, the
    // buttons and the credit. A callout half hidden is one a finger can't tap.
    const obstacles = [
      ...this.map.getContainer().querySelectorAll(".stop-badge span, .pin, .maplibregl-ctrl, .me-dot"),
      ...document.querySelectorAll("#app > .sheet, #app > .topbar, #app > .fab"),
    ];
    const placed: DOMRect[] = obstacles.map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
    const box = this.map.getContainer().getBoundingClientRect();
    const order = [...this.all].sort((a, b) => Number(b.on) - Number(a.on));
    const gap = 8;
    // How much of `r` sits on things already placed (0 = clear).
    const overlap = (r: DOMRect) =>
      placed.reduce((n, p) => n + Math.max(0, Math.min(r.right + gap, p.right) - Math.max(r.left - gap, p.left)) * Math.max(0, Math.min(r.bottom + gap, p.bottom) - Math.max(r.top - gap, p.top)), 0);
    // The routes on screen: a tag may cover a little of one (its tail sits on its own), but prefers clear map.
    const m = this.map;
    const segs: number[][] = [];
    for (const f of this.routes())
      if (f.geometry.type === "LineString" && f.properties?.kind === "ride") {
        const pts = (f.geometry.coordinates as [number, number][]).map((p) => m.project(p));
        for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y]);
      }
    const onRoute = (r: DOMRect) => segs.some(([x1, y1, x2, y2]) => segRect(x1, y1, x2, y2, r.left - 4, r.top - 4, r.right + 4, r.bottom + 4));
    // Spots along the route, the middle first. At each, the tag stands above the route with its tail's tip
    // on the line (or hangs below it), as a maps app pins a route's time to the road itself.
    const spots = [0.5, ...Array.from({ length: 9 }, (_, i) => [0.5 - (i + 1) * 0.05, 0.5 + (i + 1) * 0.05]).flat()];
    const sides = ["up", "down"] as const;
    for (const c of order) {
      const el = c.mk.getElement();
      const at = (f: number) => c.path[Math.min(c.path.length - 1, Math.floor(c.path.length * f))];
      const put = (f: number, side: "up" | "down") => {
        c.mk.setLngLat(at(f));
        el.classList.toggle("tail-up", side === "down");
        el.style.translate = side === "down" ? `0 ${el.offsetHeight + 14}px` : "";
        return el.getBoundingClientRect();
      };
      const inside = (r: DOMRect) => r.left >= box.left + 8 && r.right <= box.right - 8 && r.top >= box.top && r.bottom <= box.bottom;
      // Covering a bit of a route is allowed (the tail sits on one); a clear patch of map is better, and so
      // is the middle of the route over its ends, where the start and end pins already are.
      const cost = (r: DOMRect, f: number) => overlap(r) + (onRoute(r) ? 40 : 0) + Math.abs(f - 0.5) * 200;
      // Where it already is, while that's still on screen and clear: a tag that stays put as the map moves.
      let best: { f: number; side: "up" | "down"; cost: number; clash: number } | undefined;
      if (c.f !== undefined && c.side) {
        const r = put(c.f, c.side);
        if (inside(r) && overlap(r) === 0) best = { f: c.f, side: c.side, cost: 0, clash: 0 };
      }
      if (!best)
        for (const f of spots)
          for (const side of sides) {
            const r = put(f, side);
            if (!inside(r)) continue;
            const k = cost(r, f);
            if (!best || k < best.cost) best = { f, side, cost: k, clash: overlap(r) };
          }
      // A clear spot always; the chosen trip's tag also on the least crowded spot when none is clear.
      // Off screen everywhere, it's hidden: half a label over a button helps nobody.
      const show = !!best && (best.clash === 0 || c.on);
      if (best) {
        put(best.f, best.side);
        c.f = best.f;
        c.side = best.side;
      }
      el.style.visibility = show ? "" : "hidden";
      if (show) placed.push(el.getBoundingClientRect());
      el.style.zIndex = c.on ? "2" : "1";
    }
  }
}

/** Does the segment cross the rectangle? (Liang–Barsky clipping.) */
function segRect(x1: number, y1: number, x2: number, y2: number, l: number, t: number, r: number, b: number) {
  let u0 = 0, u1 = 1;
  const dx = x2 - x1, dy = y2 - y1;
  for (const [p, q] of [[-dx, x1 - l], [dx, r - x1], [-dy, y1 - t], [dy, b - y1]] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const u = q / p;
    if (p < 0) {
      if (u > u1) return false;
      if (u > u0) u0 = u;
    } else {
      if (u < u0) return false;
      if (u < u1) u1 = u;
    }
  }
  return true;
}
