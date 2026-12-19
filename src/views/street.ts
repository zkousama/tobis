// Where to wait, drawn: the street at the stop as a plain diagram, not a map. The road runs the way the
// bus goes, your stop on its right kerb (buses here stop on the right of their way), the stop across
// the road for the other direction, the places you'll see on each side, and your walk to the stop.
// Only the distance along the road is to scale; the road and pavements are drawn the same everywhere.
import type { RideLeg } from "../router.ts";
import { dist, onFarSide, type LngLat } from "../geo.ts";
import { t } from "../i18n.ts";
import { h, icon, lineBadge } from "../ui/dom.ts";
import { badgeFill } from "../ui/colour.ts";
import { net, nm, state, vTo, towardTo } from "../app/state.ts";
import { variantOf } from "./common.ts";

const SVG = "http://www.w3.org/2000/svg";

/** What the drawing needs, in metres from the stop: `ahead` along the way the bus goes, `right` across it. */
interface Spot {
  ahead: number;
  right: number;
}
export interface Street {
  colour: string; // the line's
  ref: string; // "3", or "BHNS" for the Trambus
  to: string; // where the bus goes: "Vallée des Oiseaux"
  twin?: Spot & { to?: string };
  start?: Spot & { text: string; cross: boolean };
  places: (Spot & { text: string })[];
}

function local(stop: { ll: LngLat; hd: number }, p: LngLat): Spot {
  const kx = Math.cos((stop.ll[1] * Math.PI) / 180);
  const ox = (p[0] - stop.ll[0]) * kx * 111_320, oy = (p[1] - stop.ll[1]) * 111_320;
  const hx = Math.sin((stop.hd * Math.PI) / 180), hy = Math.cos((stop.hd * Math.PI) / 180);
  return { ahead: hx * ox + hy * oy, right: hy * ox - hx * oy };
}

/** The street at the stop a ride leaves from, or nothing when the data doesn't say which way the bus goes. */
export function streetAt(stopIdx: number, leg: RideLeg): Street | undefined {
  const s = net.stops[stopIdx];
  if (s.hd === undefined) return undefined;
  const at = { ll: s.ll, hd: s.hd };
  const line = net.lines[leg.line];
  const v = variantOf(leg);
  const twin = s.tw !== undefined ? net.stops[s.tw] : undefined;
  const away = twin ? line.variants.find((x) => x !== v && x.stops.includes(s.tw!)) : undefined;
  const from = state.from && dist(state.from.ll, s.ll) < 220 ? state.from : undefined;
  // The places within sight, nearest first; one where you start is the start's own label.
  const places = net.places
    .map((p) => ({ p, d: dist(p.ll, s.ll) }))
    .filter(({ p, d }) => d < 110 && p.k !== "town" && p.k !== "area" && p.k !== "street" && !(from && dist(p.ll, from.ll) < 15))
    .sort((a, b) => a.d - b.d)
    .slice(0, 8)
    .map(({ p }) => ({ ...local(at, p.ll), text: nm(p.n) }))
    .filter((p) => Math.abs(p.right) > 4 && p.text);
  return {
    colour: line.colour,
    ref: line.brt ? "BHNS" : line.ref,
    to: vTo(v),
    twin: twin ? { ...local(at, twin.ll), to: away ? vTo(away) : undefined } : undefined,
    start: from ? { ...local(at, from.ll), text: from.kind === "me" ? t("myLocation") : nm(from.label), cross: onFarSide(from.ll, s, dist(from.ll, s.ll), 0) } : undefined,
    places,
  };
}

type Shape = "tall" | "wide";
// Sizes of each drawing, in its own units: the road's half width, the pavement, the metres-to-units scale
// along the road, and where the stop sits along it.
const DIM = {
  tall: { W: 360, H: 480, road: 38, walk: 12, scale: 1.05, at: 250, places: 2 },
  wide: { W: 340, H: 168, road: 24, walk: 8, scale: 0.85, at: 200, places: 0 },
};

/**
 * The drawing. `tall`: the bus goes up the screen (the full view); `wide`: it goes to the right (in the trip's
 * step). Lines and shapes are SVG; every word is HTML laid over it, so names wrap and Arabic shapes properly.
 */
export function streetView(st: Street, shape: Shape, aspect?: number) {
  const D = { ...DIM[shape] };
  // Full screen: as tall as the space it has, the stop a little below the middle.
  if (aspect && shape === "tall") {
    D.H = Math.round(Math.max(380, Math.min(900, D.W * aspect)));
    D.at = Math.round(D.H * 0.56);
  }
  const tall = shape === "tall";
  // Along (metres ahead of the stop) and across (units right of the road's middle) to the drawing.
  const along = (a: number) => (tall ? D.at - a * D.scale : D.at + a * D.scale);
  const pt = (a: number, v: number): [number, number] => (tall ? [D.W / 2 + v, along(a)] : [along(a), D.H / 2 + v]);
  const clampA = (a: number) => {
    const lo = tall ? (D.at - (D.H - 24)) / D.scale : -(D.at - 24) / D.scale;
    const hi = tall ? (D.at - 24) / D.scale : (D.W - 24 - D.at) / D.scale;
    return Math.max(lo, Math.min(hi, a));
  };
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${D.W} ${D.H}`);
  svg.setAttribute("aria-hidden", "true");
  const add = (tag: string, attrs: Record<string, string | number>) => {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
    return el;
  };
  const band = (v1: number, v2: number, cls: string) => {
    const [x1, y1] = pt(tall ? 0 : -1e4, v1), [x2, y2] = pt(tall ? 0 : 1e4, v2);
    if (tall) add("rect", { x: Math.min(x1, x2), y: 0, width: Math.abs(x2 - x1), height: D.H, class: cls });
    else add("rect", { x: 0, y: Math.min(y1, y2), width: D.W, height: Math.abs(y2 - y1), class: cls });
  };
  const R = D.road, P = D.walk;
  band(-R - P - 400, R + P + 400, "st-ground");
  band(-R - P, -R, "st-pave");
  band(R, R + P, "st-pave");
  band(-R, R, "st-road");
  const line = (pts: [number, number][], cls: string) => add("polyline", { points: pts.map((p) => p.join(",")).join(" "), class: cls });
  const toA = tall ? (D.at - 0) / D.scale : (D.W - D.at) / D.scale; // the far end, ahead
  const fromA = tall ? -(D.H - D.at) / D.scale : -D.at / D.scale; // the near end, behind
  line([pt(fromA, 0), pt(toA, 0)], "st-centre");
  // The 2 lanes: yours in the line's colour, the way the bus goes; the other way grey.
  const c = badgeFill(st.colour).bg;
  const lane = R / 2;
  // The bus coming up your lane, short of the stop: where it is along the road, so no lane arrow sits on it.
  const busA = -(tall ? 74 : 62) / D.scale, busLen = (tall ? 46 : 34) / D.scale;
  const clearOfBus = (lo: number, hi: number) => hi < busA - busLen / 2 - 6 / D.scale || lo > busA + busLen / 2 + 6 / D.scale;
  // Where the walk crosses the road (its numbered disc sits on the centre line, over both lanes).
  const crossA = -(tall ? 30 : 26) / D.scale;
  const clearOfCross = (lo: number, hi: number) => !st.start?.cross || hi < crossA - (tall ? 20 : 16) / D.scale || lo > crossA + (tall ? 20 : 16) / D.scale;
  const arrows = (v: number, dir: 1 | -1, cls: string) => {
    const step = (tall ? 120 : 110) / D.scale;
    for (let a = fromA + step * 0.6; a < toA - step * 0.3; a += step) {
      const tip = a + (dir * 9) / D.scale, back = a - (dir * 3) / D.scale, w = tall ? 7 : 5;
      const lo = Math.min(tip, back), hi = Math.max(tip, back);
      if ((v === lane && !clearOfBus(lo, hi)) || !clearOfCross(lo, hi)) continue;
      const el = line([pt(back, v - w), pt(tip, v), pt(back, v + w)], cls);
      if (cls === "st-arrow-on") el.setAttribute("style", `stroke:${c}`);
    }
  };
  arrows(lane, 1, "st-arrow-on");
  arrows(-lane, -1, "st-arrow-off");
  {
    const a = busA, len = busLen, wd = tall ? 20 : 15;
    const [x1, y1] = pt(a - len / 2, lane - wd / 2), [x2, y2] = pt(a + len / 2, lane + wd / 2);
    const bus = add("rect", { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), rx: 5, class: "st-bus" });
    bus.setAttribute("style", `fill:${c}`);
    // The windscreen, at the front.
    const [w1x, w1y] = pt(a + len / 2 - 2 / D.scale, lane - wd / 2 + 3), [w2x, w2y] = pt(a + len / 2 - (tall ? 10 : 8) / D.scale, lane + wd / 2 - 3);
    add("rect", { x: Math.min(w1x, w2x), y: Math.min(w1y, w2y), width: Math.abs(w2x - w1x), height: Math.abs(w2y - w1y), rx: 2, class: "st-glass" });
  }
  // The shelters: yours dark on the right kerb, the other direction's outlined across the road.
  const shelter = (a: number, v: number, cls: string) => {
    const len = (tall ? 44 : 30) / D.scale, wd = tall ? 10 : 7;
    const [x1, y1] = pt(a - len / 2, v - wd / 2), [x2, y2] = pt(a + len / 2, v + wd / 2);
    return add("rect", { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), rx: 3, class: cls });
  };
  const twinA = st.twin ? clampA(st.twin.ahead) : undefined;
  if (twinA !== undefined) shelter(twinA, -R - P / 2, "st-shelter-off");
  const mine = shelter(0, R + P / 2, "st-shelter-on");
  mine.setAttribute("style", `stroke:${c}`);
  // Your walk from where you start: along your side, across the road just behind the stop if the stop
  // is on the other side, then to the stop.
  const labels: HTMLElement[] = [];
  const startA = st.start ? clampA(st.start.ahead) : undefined;
  let crossAt: [number, number] | undefined;
  if (st.start && startA !== undefined) {
    const side = st.start.cross ? -1 : 1;
    const sv = side * (R + P + (tall ? 30 : 22));
    const kerb = side * (R + P * 0.5);
    const pts: [number, number][] = [pt(startA, sv), pt(startA, kerb)];
    if (st.start.cross) {
      pts.push(pt(crossA, kerb), pt(crossA, R + P * 0.5));
      crossAt = pt(crossA, 0);
    }
    pts.push(pt(0, R + P * 0.5));
    line(pts, "st-walk");
    const [sx, sy] = pt(startA, sv);
    add("circle", { cx: sx, cy: sy, r: tall ? 7 : 5.5, class: "st-start" });
    labels.push(tag("st-label st-label-start", sx, tall ? sy + 12 : sy - 9, D, tall ? "start" : "above", st.start.text));
  }
  if (crossAt) {
    add("circle", { cx: crossAt[0], cy: crossAt[1], r: tall ? 12 : 9, class: "st-num" });
    const n = add("text", { x: crossAt[0], y: crossAt[1], class: "st-num-t", "text-anchor": "middle", "dominant-baseline": "central" });
    n.textContent = "1";
  }
  // What's written on the drawing: where to wait (the one strong label), the other direction (quiet), and
  // the places on each side at their distance along the road.
  const [mx, my] = pt(0, R + P + 4);
  const here = h("div", { class: "st-label st-here" }, crossAt ? h("b", { class: "st-step" }, "2") : null, lineBadge(st.ref, st.colour, "sm"), h("span", null, t("waitHere")));
  labels.push(place(here, mx, my, D, tall ? "right-up" : "below-right"));
  // Small, the other direction's name gives way to where you start when the 2 are side by side.
  if (st.twin && twinA !== undefined && (tall || startA === undefined || Math.abs(startA - twinA) * D.scale > 90)) {
    const [tx, ty] = pt(twinA, -R - P - 4);
    labels.push(place(h("div", { class: "st-label st-other" }, t("otherDirection")), tx, ty, D, tall ? "left" : "above-left"));
  }
  const taken: number[][] = [[0, 1], [twinA ?? 1e9, -1], ...(startA !== undefined ? [[startA, st.start!.cross ? -1 : 1]] : [])];
  const gap = (tall ? 44 : 40) / D.scale;
  for (const side of [1, -1]) {
    let n = 0;
    for (const p of st.places) {
      if (n >= D.places || Math.sign(p.right) !== side || Math.abs(p.ahead) > (tall ? 190 : 140)) continue;
      const a = clampA(p.ahead);
      if (taken.some(([ta, ts]) => ts === side && Math.abs(ta - a) < gap)) continue;
      taken.push([a, side]);
      n++;
      const [px, py] = pt(a, side * (R + P + (tall ? 18 : 12)));
      add("rect", { x: px - 4, y: py - 4, width: 8, height: 8, rx: 2, class: "st-place" });
      labels.push(place(h("div", { class: "st-label st-place-t" }, p.text), px, py, D, side > 0 ? (tall ? "right" : "below") : tall ? "left" : "above"));
    }
  }
  return h("div", { class: `street street-${shape}`, dir: "ltr", style: `aspect-ratio:${D.W}/${D.H}` }, svg, ...labels);
}

type Where = "right" | "left" | "right-up" | "below" | "above" | "below-right" | "above-left" | "start";
/** A word on the drawing at (x, y) in its units, placed beside the point by `where`. */
function place(el: HTMLElement, x: number, y: number, D: { W: number; H: number }, where: Where) {
  el.dataset.where = where;
  el.style.setProperty("--x", `${(x / D.W) * 100}%`);
  el.style.setProperty("--y", `${(y / D.H) * 100}%`);
  return el;
}
function tag(cls: string, x: number, y: number, D: { W: number; H: number }, where: Where, text: string) {
  return place(h("div", { class: cls }, text), x, y, D, where);
}

/** The full view: the drawing, then the steps, then Start trip; Back closes it. */
export function openStreet(st: Street, onGo: () => void) {
  closeStreet();
  const twinNote = st.twin?.to ? h("li", { class: "st-li st-li-quiet" }, h("span", { class: "st-li-n st-li-dot" }), h("span", null, `${cap(t("acrossRoad"))}\u00a0`, lineBadge(st.ref, st.colour, "sm"), " ", towardTo(st.twin.to))) : null;
  const cross = st.start?.cross;
  const view = h(
    "div",
    { class: "street-view", role: "dialog", "aria-modal": "true", "aria-label": t("seeStop") },
    h("button", { class: "street-back", onclick: () => closeStreet() }, icon.back(), t("backToTrip")),
    h("div", { class: "street-stage" }),
    h(
      "div",
      { class: "street-panel" },
      h(
        "ol",
        { class: "st-steps" },
        cross ? h("li", { class: "st-li" }, h("b", { class: "st-li-n" }, "1"), h("span", null, t("rideCross"))) : null,
        h("li", { class: "st-li" }, h("b", { class: "st-li-n" }, cross ? "2" : icon.stop()), h("span", null, `${t("waitHere")} `, lineBadge(st.ref, st.colour, "sm"), " ", towardTo(st.to))),
        twinNote,
      ),
      h("button", { class: "btn btn-primary", onclick: () => (closeStreet(), onGo()) }, icon.arrow(), t("startTrip")),
    ),
  );
  document.getElementById("app")?.append(view);
  document.body.classList.add("in-street");
  const stage = view.querySelector<HTMLElement>(".street-stage")!;
  const top = parseFloat(getComputedStyle(stage).paddingTop) || 0;
  stage.append(streetView(st, "tall", (stage.clientHeight - top) / Math.max(1, stage.clientWidth)));
  view.querySelector<HTMLElement>(".street-back")?.focus();
  addEventListener("keydown", onKey);
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") closeStreet();
}
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
export function closeStreet() {
  document.querySelector(".street-view")?.remove();
  document.body.classList.remove("in-street");
  removeEventListener("keydown", onKey);
}
