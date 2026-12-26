import maplibregl, { type GeoJSONSource, type Map as MLMap, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { PMTiles, Protocol } from "pmtiles";
import { PieceSource } from "./tilesource.ts";
import { isDark, onThemeChange } from "./theme.ts";
import { badgeFill, visible } from "./ui/colour.ts";
import { STOP_GLYPH, towardEl } from "./ui/dom.ts";
import { Callouts } from "./map/callouts.ts";
import { Keepout } from "./map/keepout.ts";
import { addLayers, empty, type FC } from "./map/layers.ts";
import { baseLayers } from "./map/look.ts";
import { badge, boardPin, chip, pin } from "./map/marks.ts";
import { tripLines, walkLine } from "./map/triplines.ts";
// The package only exports its source entry, so point at the built file directly.
import rtlPluginUrl from "../node_modules/@mapbox/mapbox-gl-rtl-text/dist/mapbox-gl-rtl-text.js?url";
import type { LngLat } from "./geo.ts";
import { crossToStop, dist, endAtStop, projectNear, sliceLine } from "./geo.ts";
import { nameOf, type Network } from "./network.ts";
import type { Journey, RideLeg } from "./router.ts";

const base = new URL(import.meta.env.BASE_URL, location.href).href;

const abs = (p: string) => new URL(p, base).href;

/** The built app's map, in pieces (vite.config.ts); none on the dev server, which serves the one file. */
declare const __MAP__: { dir: string; piece: number; size: number } | null;

let protocol: Protocol | undefined;

export interface MapHandlers {
  onStop(stop: number): void;
  onLine(line: number): void;
  onPoint(ll: LngLat): void;
}

// Reduce Motion on: the map jumps instead of flying.
const calm = matchMedia("(prefers-reduced-motion: reduce)");
export const motion = (ms: number) => (calm.matches ? 0 : ms);

export class BusMap {
  readonly map: MLMap;
  private net: Network;
  private markers: maplibregl.Marker[] = [];
  private meMarker?: maplibregl.Marker;
  private callouts: Callouts;
  private keepout: Keepout;
  private dark: boolean;
  private lang: string;
  ready: Promise<void>;

  constructor(el: HTMLElement, net: Network, lang: string, handlers: MapHandlers) {
    this.net = net;
    this.lang = lang;
    this.dark = isDark();
    if (!protocol) {
      protocol = new Protocol();
      maplibregl.addProtocol("pmtiles", protocol.tile);
      if (maplibregl.getRTLTextPluginStatus() === "unavailable") maplibregl.setRTLTextPlugin(abs(rtlPluginUrl.replace(/^\//, "")), true);
    }
    const file = abs(`basemap/${net.city}.pmtiles`);
    protocol.add(new PMTiles(__MAP__ ? new PieceSource(file, abs(__MAP__.dir), __MAP__.piece, __MAP__.size) : file));
    const [w, s, e, n] = net.bbox;
    this.map = new maplibregl.Map({
      container: el,
      style: this.style(),
      center: net.center,
      zoom: net.zoom,
      minZoom: 9,
      maxZoom: 19.5,
      // The offline map covers this box only: panning stops at its edge.
      maxBounds: [
        [w, s],
        [e, n],
      ],
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.keepout = new Keepout(this.map);
    this.callouts = new Callouts(this.map, () => [...(this.lastTrip?.features ?? []), ...(this.lastAlt?.features ?? [])]);
    // MapLibre names every marker "Map marker", a button, unless it has a name of its own. To a screen
    // reader that says nothing, and it hides a chip's own text ("3 12"): a mark now reads what it shows,
    // only real buttons stay buttons, and a mark with nothing to read stays silent.
    new MutationObserver((changes) => {
      for (const c of changes)
        for (const el of c.addedNodes) {
          if (!(el instanceof HTMLElement) || el.getAttribute("aria-label") !== "Map marker") continue;
          el.removeAttribute("aria-label");
          if (el.tagName === "BUTTON") continue;
          el.removeAttribute("role");
          if (!el.textContent?.trim()) el.setAttribute("aria-hidden", "true");
        }
    }).observe(this.map.getCanvasContainer(), { childList: true });
    this.map.on("error", (e) => {
      const { error, tile } = e as { error?: Error & { notHere?: boolean }; tile?: { tileID: { canonical: { x: number; y: number; z: number } } } };
      if (!error?.notHere || !tile) return console.error("map:", error ?? e);
      // These streets aren't on the phone: the wider view stands in (the map looks for it once told to update),
      // and they're drawn when there's signal.
      this.missing.push(tile.tileID.canonical);
      this.map._update();
      this.retry ??= window.setTimeout(this.drawMissing, 20_000);
    });
    addEventListener("online", this.drawMissing);
    this.ready = new Promise((res, rej) =>
      this.map.once("load", () => {
        try {
          this.addOverlays(handlers);
          this.drawKept();
          this.refit();
          // A pan or zoom by the rider (not by us) ends the automatic framing.
          for (const ev of ["dragstart", "zoomstart", "rotatestart"] as const) this.map.on(ev, (e) => e.originalEvent && (this.riderMoved = true));
          this.map.on("resize", () => this.refit());
          this.map.on("moveend", () => this.callouts.any && this.callouts.layout());
          this.map.on("moveend", () => this.yieldStart());
          this.foldCredit();
          // A stop label near the edge slides back inside the map; its pointer stays on the stop.
          this.map.on("move", () => this.keepLabelsInside());
          this.map.on("idle", () => this.keepLabelsInside());
          // Marks the map as drawn and still (tests and screenshots wait for it), once the space our
          // controls and markers take is reserved and the labels have been placed around it.
          this.map.on("idle", () => {
            if (!this.keepout.update()) document.body.dataset.settled = "1";
          });
          this.map.on("movestart", () => delete document.body.dataset.settled);
          res();
        } catch (err) {
          rej(err);
        }
      }),
    );
    onThemeChange((dark) => {
      if (dark === this.dark) return;
      this.dark = dark;
      this.restyle();
    });
  }

  private missing: { x: number; y: number; z: number }[] = []; // tiles that couldn't be had
  private retry?: number;
  private drawMissing = () => {
    clearTimeout(this.retry);
    this.retry = undefined;
    if (!navigator.onLine || !this.missing.length) return;
    this.map.refreshTiles("protomaps", this.missing.splice(0));
  };

  private style(): maplibregl.StyleSpecification {
    return {
      version: 8,
      // Built by hand: URL() would escape the {fontstack}/{range} placeholders.
      glyphs: `${base}basemap/fonts/{fontstack}/{range}.pbf`,
      sprite: abs(`basemap/sprites/${this.dark ? "dark" : "light"}`),
      sources: {
        protomaps: {
          type: "vector",
          url: `pmtiles://${abs(`basemap/${this.net.city}.pmtiles`)}`,
          attribution: '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a> · <a href="https://protomaps.com">Protomaps</a>',
        },
      },
      layers: baseLayers(this.lang, this.dark),
    };
  }

  /** On Ride: "Wait here" on the stop to walk to and, when it's close, "Other direction" on the one across the road. */
  private waitMk?: maplibregl.Marker;
  private twinMk?: maplibregl.Marker;
  private waitKey = "";
  private waitPlace?: () => void;
  setWaitTag(c?: { ll: LngLat; text: string; colour: string; badge: string; to: string; twin?: { ll: LngLat; text: string; badge?: string; to?: string } }) {
    const key = c ? `${c.ll}|${c.badge}|${c.to}|${c.twin?.ll ?? ""}` : "";
    if (key === this.waitKey) return;
    this.waitKey = key;
    this.waitMk?.remove();
    this.twinMk?.remove();
    if (this.waitPlace) this.map.off("moveend", this.waitPlace);
    this.waitPlace = undefined;
    document.body.classList.toggle("has-wait-tag", !!c);
    if (!c) return;
    this.waitMk = new maplibregl.Marker({ element: chip("strong", c.text, { badges: [{ ref: c.badge, colour: c.colour }], sub: towardEl(c.to) }), anchor: "bottom", offset: [0, -16] }).setLngLat(c.ll).addTo(this.map);
    this.twinMk = c.twin ? new maplibregl.Marker({ element: chip("quiet", c.twin.text, { sub: c.twin.to ? towardEl(c.twin.to) : undefined }), anchor: "bottom", offset: [0, -10] }).setLngLat(c.twin.ll).addTo(this.map) : undefined;
    // The 2 stops are a road apart: the one higher on the screen keeps its label above, the other's hangs below.
    const here = this.waitMk, twin = this.twinMk;
    this.waitPlace = () => {
      if (!twin) return;
      const a = this.map.project(here.getLngLat()), b = this.map.project(twin.getLngLat());
      here.getElement().classList.toggle("below", a.y > b.y);
      twin.getElement().classList.toggle("below", b.y >= a.y);
    };
    this.map.on("moveend", this.waitPlace);
    requestAnimationFrame(() => this.waitPlace?.());
  }

  /** On the way (Ride), shop and place names step back: only streets, stops and the route. */
  setGuidance(on: boolean) {
    this.guiding = on;
    if (this.map.getLayer("pois")) this.map.setLayoutProperty("pois", "visibility", on ? "none" : "visible");
  }
  private guiding = false;

  setLang(lang: string) {
    this.lang = lang;
    this.restyle();
  }

  private handlers?: MapHandlers;
  private lastTrip?: FC;
  private tripRides: RideLeg[] = []; // the trip's rides, for crossing to their stops on Ride
  private lastAlt?: FC;
  private lastFocus?: FC;
  private restyle() {
    // New base style for the language or theme; then draw our layers again in the new colours.
    this.map.setStyle(this.style(), { diff: false });
    this.map.once("style.load", () => {
      if (this.guiding) this.setGuidance(true);
      if (!this.handlers) return;
      this.addOverlays(this.handlers, false);
      this.drawKept();
    });
  }
  /** Draw the trip or line asked for before the layers existed. */
  private drawKept() {
    if (this.lastTrip) (this.map.getSource("trip") as GeoJSONSource | undefined)?.setData(this.lastTrip);
    if (this.lastAlt) (this.map.getSource("trip-alt") as GeoJSONSource | undefined)?.setData(this.lastAlt);
    if (this.lastFocus) (this.map.getSource("focus") as GeoJSONSource | undefined)?.setData(this.lastFocus);
  }

  private addOverlays(h: MapHandlers, bind = true) {
    this.handlers = h;
    const m = this.map;
    addLayers(m, this.net, this.lang, this.dark, this.meWalk);
    this.keepout.addLayers();

    if (!bind) return;
    const pick = (e: MapMouseEvent) => {
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - 10, e.point.y - 10],
        [e.point.x + 10, e.point.y + 10],
      ];
      const stop = m.queryRenderedFeatures(box, { layers: ["bus-stops", "focus-stops", "trip-stops"] })[0];
      if (stop?.properties?.stop !== undefined) return h.onStop(Number(stop.properties.stop));
      const line = m.queryRenderedFeatures(box, { layers: ["bus-lines"] })[0];
      if (line && m.getLayoutProperty("bus-lines", "visibility") !== "none" && m.getZoom() >= 12) return h.onLine(Number(line.properties.line));
      h.onPoint([e.lngLat.lng, e.lngLat.lat]);
    };
    m.on("click", pick);
    for (const id of ["bus-stops", "focus-stops", "trip-stops"]) {
      m.on("mouseenter", id, () => (m.getCanvas().style.cursor = "pointer"));
      m.on("mouseleave", id, () => (m.getCanvas().style.cursor = ""));
    }
  }

  /**
   * A route callout, as a maps app labels each trip on the map: its time and lines, halfway along its
   * first ride. The chosen trip's is filled; tapping another chooses that trip. Cleared with the trip.
   */
  callout(j: Journey, title: string, sub: string, on: boolean, pick: () => void) {
    const path: LngLat[] = [];
    for (const l of j.legs) {
      if (l.kind !== "ride") continue;
      const v = this.net.lines[l.line].variants[l.variant];
      path.push(...(sliceLine(v.shape, v.along[l.board], v.along[l.alight]) as LngLat[]));
    }
    if (!path.length) return;
    const badges = j.legs.flatMap((l) => (l.kind === "ride" ? [{ ref: this.net.lines[l.line].brt ? "Trambus" : this.net.lines[l.line].ref, colour: this.net.lines[l.line].colour }] : []));
    const el = chip(on ? "strong" : "plain", title, { badges, tag: "button" }) as HTMLButtonElement;
    el.type = "button";
    el.classList.add("route-callout");
    if (on) el.classList.add("on");
    // Invisible until placed: never seen stacked where it was first put, on a slow phone or anywhere.
    el.style.visibility = "hidden";
    el.setAttribute("aria-label", `${title}, ${sub}`);
    el.setAttribute("aria-pressed", on ? "true" : "false");
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      pick();
    });
    // The tail's tip, not the tag's foot, on the spot.
    const mk = this.marker(path[Math.floor(path.length / 2)], el, "bottom").setOffset([0, -7]);
    this.callouts.add(mk, path, on);
  }

  /** Place the callouts again: the panel changed size, so the free part of the map did too. */
  relayoutCallouts() {
    this.callouts.again();
  }
  private clearMarkers() {
    this.markers.forEach((mk) => this.gone(mk));
    this.markers = [];
    this.callouts.clear();
  }

  /**
   * A mark fades in when it's new on the map. The views redraw their marks often (every minute on Home,
   * at each step from results to the ride), so one that was there a moment ago comes back without a fade.
   */
  private recent = new Map<string, number>();
  private enter(el: HTMLElement, ll: LngLat) {
    const key = `${el.className}|${ll[0].toFixed(5)},${ll[1].toFixed(5)}|${el.textContent}`;
    el.dataset.mark = key;
    if (Date.now() - (this.recent.get(key) ?? 0) > 1500) el.classList.add("enter");
    el.addEventListener("animationend", () => el.classList.remove("enter"), { once: true });
  }
  /** Remember what's leaving, for `enter`. */
  private gone(mk?: maplibregl.Marker) {
    const key = mk?.getElement().dataset.mark;
    if (key) this.recent.set(key, Date.now());
    mk?.remove();
    if (this.recent.size > 300) for (const [k, t] of this.recent) if (Date.now() - t > 1500) this.recent.delete(k);
  }

  private marker(ll: LngLat, el: HTMLElement, anchor: maplibregl.PositionAnchor = "bottom") {
    this.enter(el, ll);
    const mk = new maplibregl.Marker({ element: el, anchor }).setLngLat(ll).addTo(this.map);
    this.markers.push(mk);
    return mk;
  }

  /** Show the network faintly (home), or hide it while a trip or line is shown. */
  showNetwork(on: boolean) {
    for (const id of ["bus-lines", "bus-stops", "bus-stop-labels"]) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }

  setPins(origin?: LngLat, dest?: LngLat, labels?: { origin: string; dest: string }) {
    this.clearMarkers();
    // Start and destination at the same spot: the destination's pin alone (one marker per place).
    if (origin && dest && dist(origin, dest) < 20) dest = undefined;
    this.startLl = origin;
    this.startMk = origin ? this.marker(origin, pin("origin", labels?.origin), "center") : undefined;
    this.boardLl = undefined;
    if (dest) this.marker(dest, pin("dest", labels?.dest));
    this.syncMe();
  }
  // One marker per place: the start's pin stands for the rider too when they're standing there, and it
  // steps aside for the boarding stop's pin when the two would touch on screen (the From field still names it).
  private startLl?: LngLat;
  private startMk?: maplibregl.Marker;
  private boardLl?: LngLat;
  private meLl?: LngLat;
  private syncMe() {
    const el = this.meMarker?.getElement();
    if (!el) return;
    const at = this.startLl;
    el.style.display = at && this.meLl && dist(this.meLl, at) < 40 ? "none" : "";
  }
  private yieldStart() {
    const el = this.startMk?.getElement();
    if (!el) return;
    // Where the start and the boarding stop touch on screen, the start's ring steps to the stop's edge (away
    // from it, on the start's own side): both marks show, as in the From field and on the stop.
    el.style.translate = "";
    el.style.visibility = "";
    if (this.startLl && this.boardLl) {
      const a = this.map.project(this.startLl), b = this.map.project(this.boardLl);
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < 30) {
        const ux = d > 0.5 ? (a.x - b.x) / d : -0.7, uy = d > 0.5 ? (a.y - b.y) / d : -0.7;
        el.style.translate = `${b.x + ux * 30 - a.x}px ${b.y + uy * 30 - a.y}px`;
      }
    }
  }

  showTrip(j: Journey | null, origin?: LngLat, dest?: LngLat, labels?: { board: string; alight: string; origin: string; dest: string }, alts: Journey[] = []) {
    this.lastAlt = { type: "FeatureCollection", features: alts.flatMap((a) => tripLines(this.net, a)) };
    (this.map.getSource("trip-alt") as GeoJSONSource | undefined)?.setData(this.lastAlt);
    // Before the map has loaded (or while a new style loads) the layers don't exist yet:
    // what to draw is kept in lastTrip and drawn once they do.
    const src = this.map.getSource("trip") as GeoJSONSource | undefined;
    this.setPins(origin, dest, labels);
    if (!j) {
      this.lastTrip = undefined;
      this.tripRides = [];
      return src?.setData(empty());
    }
    const features: GeoJSON.Feature[] = [];
    const bounds = new maplibregl.LngLatBounds();
    for (const [li, leg] of j.legs.entries()) {
      if (leg.kind === "walk") {
        const coords = walkLine(this.net, j, li);
        coords.forEach((c) => bounds.extend(c));
        features.push({ type: "Feature", properties: { kind: "walk" }, geometry: { type: "LineString", coordinates: coords } });
        continue;
      }
      const line = this.net.lines[leg.line];
      const v = line.variants[leg.variant];
      // The coloured line starts where the stop meets its line and ends where the stop you get off at does;
      // a stop on the kerb gets a short stub to it, never a step backwards along the road.
      const onLl = this.net.stops[v.stops[leg.board]].ll;
      const offLl = this.net.stops[v.stops[leg.alight]].ll;
      const p = projectNear(v.shape, onLl, v.along[leg.board]);
      const q = projectNear(v.shape, offLl, v.along[leg.alight]);
      const seg = q.along > p.along ? sliceLine(v.shape, p.along, q.along) : sliceLine(v.shape, v.along[leg.board], v.along[leg.alight]);
      if (seg.length && p.offset > 3) seg.unshift(onLl);
      if (seg.length && q.offset > 3) seg.push(offLl);
      seg.forEach((c) => bounds.extend(c));
      // One colour per line: the badge's fill, with the darker tone as its edge for contrast on the map.
      const colour = visible(line.colour, this.dark ? "#111417" : "#ffffff");
      features.push({ type: "Feature", properties: { kind: "ride", colour, fill: badgeFill(line.colour).bg }, geometry: { type: "LineString", coordinates: seg } });
      for (let i = leg.board; i <= leg.alight; i++)
        features.push({ type: "Feature", properties: { kind: "stop", colour, stop: v.stops[i], end: i === leg.board || i === leg.alight }, geometry: { type: "Point", coordinates: this.net.stops[v.stops[i]].ll } });
      // Where to wait: the boarding stop pin, the same on the trip, the close-up, Ride and the stop page.
      const on = this.net.stops[v.stops[leg.board]];
      this.boardLl ??= on.ll;
      this.marker(on.ll, boardPin(line.colour), "center");
      this.marker(on.ll, badge(line.brt ? "Trambus" : line.ref, line.colour, "board"), "bottom").setOffset([0, -18]);
      const off = this.net.stops[v.stops[leg.alight]];
      // Where to get off is named, unless it's near the destination: the destination's own name says it.
      const dest = j.legs.at(-1)!.kind === "walk" ? (j.legs.at(-1) as { to: LngLat }).to : off.ll;
      if (dist(off.ll, dest) > 400) this.marker(off.ll, badge(nameOf(off.n, this.lang) || (labels?.alight ?? ""), colour, "alight"), "bottom");
    }
    this.lastTrip = { type: "FeatureCollection", features };
    this.tripRides = j.legs.filter((l): l is RideLeg => l.kind === "ride");
    src?.setData(this.lastTrip);
    // Frame the other trips too, so their stops are on screen.
    for (const f of this.lastAlt?.features ?? []) if (f.geometry.type === "LineString") f.geometry.coordinates.forEach((c) => bounds.extend(c as [number, number]));
    if (!bounds.isEmpty()) this.fit(bounds);
    this.yieldStart();
    requestAnimationFrame(() => this.declutter());
  }

  showLine(li: number, vi: number) {
    const line = this.net.lines[li];
    const v = line.variants[vi];
    const src = this.map.getSource("focus") as GeoJSONSource | undefined; // see showTrip
    const colour = visible(line.colour, this.dark ? "#111417" : "#ffffff");
    const features: GeoJSON.Feature[] = [
      { type: "Feature", properties: { colour }, geometry: { type: "LineString", coordinates: v.shape } },
      ...v.stops.map((s, i) => {
        const end = i === 0 || i === v.stops.length - 1;
        return { type: "Feature" as const, properties: { colour, stop: s, end, name: end ? nameOf(this.net.stops[s].n, this.lang) : "" }, geometry: { type: "Point" as const, coordinates: this.net.stops[s].ll } };
      }),
    ];
    this.lastFocus = { type: "FeatureCollection", features };
    src?.setData(this.lastFocus);
    const b = new maplibregl.LngLatBounds();
    v.shape.forEach((c) => b.extend(c));
    if (!b.isEmpty()) this.fit(b);
  }

  /** The stop page: every line it lists, in its colour, with no stops or end names; the network's lines step back. */
  showStopLines(lines: { li: number; vi: number }[]) {
    const features: GeoJSON.Feature[] = lines.map(({ li, vi }) => {
      const line = this.net.lines[li];
      return { type: "Feature", properties: { colour: visible(line.colour, this.dark ? "#111417" : "#ffffff") }, geometry: { type: "LineString", coordinates: line.variants[vi].shape } };
    });
    this.lastFocus = { type: "FeatureCollection", features };
    (this.map.getSource("focus") as GeoJSONSource | undefined)?.setData(this.lastFocus);
    // Only this stop's lines and its own pin: the other stops' rings, unnamed, would only crowd it.
    for (const id of ["bus-lines", "bus-stops", "bus-stop-labels"]) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", features.length ? "none" : "visible");
  }
  /** The stop page's stop: the same pin as where you get on, centred. */
  private focusMk?: maplibregl.Marker;
  private focusName?: maplibregl.Marker;
  focusStop(ll?: LngLat, colour = "#1f56a8", name?: string) {
    this.gone(this.focusMk);
    this.gone(this.focusName);
    const at = (el: HTMLElement, l: LngLat) => (this.enter(el, l), el);
    this.focusMk = ll ? new maplibregl.Marker({ element: at(boardPin(colour), ll), anchor: "center" }).setLngLat(ll).addTo(this.map) : undefined;
    // The stop named on its map, in the trip's stop label style.
    this.focusName = ll && name ? new maplibregl.Marker({ element: at(badge(name, colour, "alight"), ll), anchor: "bottom", offset: [0, -16] }).setLngLat(ll).addTo(this.map) : undefined;
  }
  clearFocus() {
    this.focusStop();
    this.lastFocus = undefined;
    (this.map.getSource("focus") as GeoJSONSource | undefined)?.setData(empty());
  }
  clearTrip() {
    this.lastTrip = undefined;
    this.tripRides = [];
    this.lastAlt = undefined;
    (this.map.getSource("trip-alt") as GeoJSONSource | undefined)?.setData(empty());
    this.framed = undefined;
    (this.map.getSource("trip") as GeoJSONSource | undefined)?.setData(empty());
    this.clearMarkers();
  }

  /**
   * Zoomed out, marks crowd: the get-off name gives way to the destination and the boarding stop, and a
   * stop's 2 kerb marks show as one while they touch. Run with every frame of a move, like the labels.
   */
  private declutter() {
    const c = this.map.getContainer();
    const hit = (a: DOMRect, b: DOMRect) => a.left < b.right + 4 && b.left < a.right + 4 && a.top < b.bottom + 4 && b.top < a.bottom + 4;
    const keep = [...c.querySelectorAll(".pin-dest, .pin-label, .board-pin, .stop-badge-board > .map-chip-body")].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
    for (const s of c.querySelectorAll<HTMLElement>(".stop-badge-alight")) {
      const body = s.querySelector(".map-chip-body")?.getBoundingClientRect();
      s.classList.toggle("crowded", !!body && keep.some((k) => hit(body, k)));
    }
    for (const marks of this.nearPairs) {
      const [a, ...rest] = marks.map((m) => m.getElement());
      const r = a.getBoundingClientRect();
      for (const b of rest) b.classList.toggle("crowded", hit(r, b.getBoundingClientRect()));
    }
  }
  private keepLabelsInside() {
    this.declutter();
    const box = this.map.getContainer().getBoundingClientRect();
    for (const s of this.map.getContainer().querySelectorAll<HTMLElement>(".stop-badge > .map-chip-body")) {
      s.style.translate = "";
      const r = s.getBoundingClientRect();
      const dx = r.right > box.right - 6 ? box.right - 6 - r.right : r.left < box.left + 6 ? box.left + 6 - r.left : 0;
      s.style.translate = dx ? `${dx}px 0` : "";
      s.style.setProperty("--ax", `${-dx}px`);
    }
  }

  /**
   * The credit shows in full at launch, then fades away after 5 s or at the first touch anywhere, leaving no
   * button on a small screen (the OSMF attribution guidelines allow this). It stays in Settings.
   */
  private foldCredit() {
    const el = this.map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact");
    if (!el) return;
    let done = false;
    const fold = () => {
      if (done) return;
      done = true;
      el.classList.add("credit-gone");
    };
    setTimeout(fold, 5000);
    this.map.once("movestart", fold);
    // Any touch, on the map or the panel, means the rider is busy: it goes then too.
    document.addEventListener("pointerdown", fold, { once: true, capture: true });
  }

  flyTo(ll: LngLat, zoom = 16) {
    this.framed = undefined; // somewhere else now: the old frame mustn't pull the map back
    this.map.flyTo({ center: ll, zoom, padding: this.padding(), duration: motion(600) });
  }

  // The trip or line to keep in frame: re-fitted once the map has loaded and when the screen size
  // settles (an iPhone's does, just after opening), until the rider pans or zooms themselves.
  private framed?: maplibregl.LngLatBounds;
  private riderMoved = false;
  fit(b: maplibregl.LngLatBounds) {
    this.framed = b;
    this.riderMoved = false;
    this.clearPadding();
    this.map.fitBounds(b, { padding: this.padding(), maxZoom: 16.5, duration: motion(600) });
  }
  /** A camera move's padding stays on the map and adds to the next frame's: start each frame from none. */
  private clearPadding() {
    this.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
  }
  private refit() {
    if (!this.framed || this.riderMoved) return;
    this.clearPadding();
    this.map.fitBounds(this.framed, { padding: this.padding(), maxZoom: 16.5, duration: 0 });
  }

  /** Keep the rider in view (ride mode); `zoom` brings the map closer, never further, e.g. near the stop. */
  follow(ll: LngLat, zoom?: number, extraTop = 0) {
    const closer = zoom !== undefined && this.map.getZoom() < zoom - 0.5 ? { zoom } : {};
    if (zoom !== undefined) this.framed = undefined; // and the trip's frame no longer pulls it back out
    const p = this.padding();
    this.map.easeTo({ center: ll, padding: { ...p, top: p.top + extraTop }, duration: motion(500), ...closer });
  }
  zoom() {
    return this.map.getZoom();
  }
  private meWalk?: FC;
  /** Street walking, once loaded: Ride's walk to the stop follows the pavements, as the planned walk does. */
  walkFn?: (a: LngLat, b: LngLat) => { metres: number; path?: LngLat[] };
  private meWalkAt?: { a: LngLat; b: LngLat };
  setMeWalk(a?: LngLat, b?: LngLat) {
    // Recomputed only when the rider has moved more than 10 m (or the stop changed).
    if (a && b && this.meWalkAt && this.meWalkAt.b === b && dist(this.meWalkAt.a, a) < 10) return;
    this.meWalkAt = a && b ? { a, b } : undefined;
    let coords: LngLat[] = a && b ? [a, b] : [];
    if (a && b && this.walkFn && dist(a, b) > 25) {
      const p = this.walkFn(a, b).path;
      if (p && p.length > 1) coords = p;
    }
    coords = endAtStop(coords);
    // To a stop on the bus's road: along it to level with the stop, then across, as on the trip.
    const ride = b && this.tripRides.find((l) => dist(this.net.stops[this.net.lines[l.line].variants[l.variant].stops[l.board]].ll, b) < 1);
    if (ride) {
      const v = this.net.lines[ride.line].variants[ride.variant];
      coords = crossToStop(coords, v.shape, v.along[ride.board]);
    }
    this.meWalk = coords.length ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } }] } : empty();
    (this.map.getSource("me-walk") as GeoJSONSource | undefined)?.setData(this.meWalk);
  }
  /** Home's nearby stops: a stop mark on each direction's kerb, and one tag naming the lines that stop
   *  there (a tap opens the stop), so the map answers "what can I take here" before any reading. */
  private nearMks: maplibregl.Marker[] = [];
  private nearPairs: maplibregl.Marker[][] = [];
  setNearStops(items: { stops: LngLat[]; lines: { ref: string; colour: string }[]; more: number; open: () => void }[]) {
    this.nearMks.forEach((m) => this.gone(m));
    this.nearPairs = [];
    // Their plain network dots go: one would show beside a kerb mark that steps aside.
    const ids = items.flatMap((it) => it.stops.map((ll) => this.net.stops.findIndex((x) => x.ll[0] === ll[0] && x.ll[1] === ll[1])).filter((i) => i >= 0));
    if (this.map.getLayer("bus-stops")) this.map.setFilter("bus-stops", ids.length ? ["!", ["in", ["get", "stop"], ["literal", ids]]] : null);
    this.nearMks = items.flatMap((it) => {
      const marks = it.stops.map((ll) => {
        const el = document.createElement("div");
        el.className = "near-stop";
        el.innerHTML = STOP_GLYPH;
        this.enter(el, ll);
        return new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat(ll).addTo(this.map);
      });
      this.nearPairs.push(marks);
      if (!it.lines.length) return marks;
      const tag = chip("plain", "", { badges: it.lines, tag: "button" });
      tag.classList.add("near-tag");
      if (it.more) {
        const m = document.createElement("span");
        m.className = "map-chip-more";
        m.textContent = `+${it.more}`;
        tag.querySelector(".map-chip-top")?.append(m);
      }
      tag.addEventListener("click", (e) => {
        e.stopPropagation();
        it.open();
      });
      // Above the stops, at their middle: both directions share one tag.
      const at: LngLat = [it.stops.reduce((a, p) => a + p[0], 0) / it.stops.length, Math.max(...it.stops.map((p) => p[1]))];
      this.enter(tag, at);
      return [...marks, new maplibregl.Marker({ element: tag, anchor: "bottom", offset: [0, -14] }).setLngLat(at).addTo(this.map)];
    });
    requestAnimationFrame(() => this.declutter());
  }
  private centred = false;
  /** Home: the rider in the middle of the map above the sheet, at street level; once per visit. */
  centreOnce(ll: LngLat) {
    if (this.centred || this.riderMoved) return;
    this.centred = true;
    // An offset, not padding: padding given to a camera move stays on the map and would shrink every
    // later frame (the trip, a stop).
    const p = this.padding();
    this.map.easeTo({ center: ll, zoom: 16, offset: [0, (p.top - (p.bottom - 68)) / 2], duration: motion(400) });
  }

  /** Keep content clear of the panel: bottom sheet on phones, side panel on wide screens. */
  padding() {
    const wide = innerWidth >= 900;
    const sheet = document.querySelector<HTMLElement>(".sheet");
    const top = document.querySelector<HTMLElement>(".topbar");
    const sheetH = sheet && !wide ? Math.min(sheet.getBoundingClientRect().height, innerHeight * 0.6) : 0;
    return {
      top: (top && !wide ? top.getBoundingClientRect().bottom : 0) + 60,
      // Above the panel and the buttons on the map's bottom edge (locate, credit), so a trip's ends
      // never land under them.
      bottom: sheetH + (wide ? 40 : 84),
      left: wide ? 470 : 50,
      right: wide ? 150 : 70,
    };
  }

  setMe(ll: LngLat | null, accuracy = 0) {
    if (!ll) return this.meMarker?.remove();
    if (!this.meMarker) {
      const el = document.createElement("div");
      el.className = "me-dot";
      this.meMarker = new maplibregl.Marker({ element: el, anchor: "center" });
    }
    this.meMarker.getElement().style.setProperty("--acc", `${Math.min(accuracy, 200)}px`);
    this.meMarker.setLngLat(ll).addTo(this.map);
    this.meLl = ll;
    this.syncMe();
  }
}
