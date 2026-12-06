import maplibregl, { type GeoJSONSource, type Map as MLMap, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { PMTiles, Protocol } from "pmtiles";
import { RangeOrWholeSource } from "./tilesource.ts";
import { isDark, onThemeChange } from "./theme.ts";
import { badgeColours, visible } from "./ui/colour.ts";
import { layers, namedFlavor } from "@protomaps/basemaps";
// The package only exports its source entry, so point at the built file directly.
import rtlPluginUrl from "../node_modules/@mapbox/mapbox-gl-rtl-text/dist/mapbox-gl-rtl-text.js?url";
import type { LngLat } from "./geo.ts";
import { bearing, dist, sliceLine } from "./geo.ts";
import type { Network } from "./network.ts";
import type { Journey } from "./router.ts";

const base = new URL(import.meta.env.BASE_URL, location.href).href;

// Map colours: Protomaps' neutral base with bluer water; lines in their own colours.
const INK = {
  light: { paper: "#ffffff", ink: "#15191d", net: "#5b6570", casing: "#ffffff", stop: "#ffffff", walk: "#3c444c" },
  dark: { paper: "#111417", ink: "#eceff1", net: "#9aa4ad", casing: "#111417", stop: "#181c20", walk: "#c9d0d6" },
};
function baseFlavor(dark: boolean) {
  const f = namedFlavor(dark ? "dark" : "light");
  return { ...f, water: dark ? "#0f2433" : "#b9d3e6", ocean_label: dark ? "#7fa9c8" : "#3b6f96" };
}
const abs = (p: string) => new URL(p, base).href;

let protocol: Protocol | undefined;
type FC = GeoJSON.FeatureCollection;
const empty = (): FC => ({ type: "FeatureCollection", features: [] });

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
    protocol.add(new PMTiles(new RangeOrWholeSource(abs(`basemap/${net.city}.pmtiles`))));
    const [w, s, e, n] = net.bbox;
    this.map = new maplibregl.Map({
      container: el,
      style: this.style(),
      center: net.center,
      zoom: net.zoom,
      minZoom: 9,
      maxZoom: 18.5,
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
    this.map.on("error", (e) => console.error("map:", e.error ?? e));
    this.ready = new Promise((res, rej) =>
      this.map.once("load", () => {
        try {
          this.addOverlays(handlers);
          this.drawKept();
          this.refit();
          // A pan or zoom by the rider (not by us) ends the automatic framing.
          for (const ev of ["dragstart", "zoomstart", "rotatestart"] as const) this.map.on(ev, (e) => e.originalEvent && (this.riderMoved = true));
          this.map.on("resize", () => this.refit());
          this.map.on("moveend", () => this.callouts.length && this.layoutCallouts());
          this.foldCredit();
          // A stop label near the edge slides back inside the map; its pointer stays on the stop.
          this.map.on("move", () => this.keepLabelsInside());
          this.map.on("idle", () => this.keepLabelsInside());
          this.map.on("idle", () => this.hideUnderControls());
          this.map.on("movestart", () => this.showAllLabels());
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

  private style(): maplibregl.StyleSpecification {
    const flavor = baseFlavor(this.dark);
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
      layers: this.baseLayers(flavor),
    };
  }

  /**
   * The basemap's layers, with 2 changes: a street is named in one script (the language's, else its own),
   * so no 2-line Latin-and-Arabic street labels collide; and junk shop names (wifi passwords, phone
   * numbers) are left out. Town and district names keep their 3 scripts, as on Moroccan signs.
   */
  private baseLayers(flavor: ReturnType<typeof baseFlavor>) {
    const L = layers("protomaps", flavor, { lang: this.lang === "ar" ? "ar" : this.lang }) as maplibregl.LayerSpecification[];
    const name = ["coalesce", ["get", "name"], ""];
    const one = this.lang === "ar" ? ["coalesce", ["get", "name:ar"], name] : ["coalesce", ["get", `name:${this.lang === "fr" ? "fr" : "en"}`], ["get", "name:fr"], name];
    const junk = ["any", ...["wifi", "(", "tel", "+212", "www", "http", "@"].map((w) => ["in", w, ["downcase", name]])];
    for (const l of L) {
      if (l.type !== "symbol") continue;
      if (l.id.startsWith("roads_labels")) l.layout = { ...l.layout, "text-field": one as maplibregl.ExpressionSpecification };
      if (l.id === "pois") l.filter = ["all", l.filter ?? true, ["!", junk]] as unknown as maplibregl.FilterSpecification;
    }
    this.baseFilters.clear();
    this.hiddenNames.clear();
    return L;
  }

  // ---- labels never under a control ----
  // A label half under the Menu pill, the locate button, the back pill or the launch credit can't be read,
  // so once the map is still, the names drawn under each (plus 8px) are hidden until the map moves again.
  private hiddenNames = new Set<string>();
  private baseFilters = new Map<string, unknown>();
  private hideUnderControls() {
    const ids = LABEL_LAYERS.filter((id) => this.map.getLayer(id));
    if (!ids.length) return;
    const box = this.map.getContainer().getBoundingClientRect();
    const rects = [...document.querySelectorAll<HTMLElement>(".map-btn, .fab, .close-back, #app .maplibregl-ctrl-attrib:not(.credit-gone)")]
      .filter((e) => e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden")
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width && r.height);
    let added = false;
    for (const r of rects) {
      const bb: [maplibregl.PointLike, maplibregl.PointLike] = [
        [r.left - box.left - 8, r.top - box.top - 8],
        [r.right - box.left + 8, r.bottom - box.top + 8],
      ];
      for (const f of this.map.queryRenderedFeatures(bb, { layers: ids })) {
        const n = f.properties?.name;
        if (typeof n === "string" && n && !this.hiddenNames.has(n)) {
          this.hiddenNames.add(n);
          added = true;
        }
      }
    }
    if (added) this.applyHidden();
  }
  private showAllLabels() {
    if (!this.hiddenNames.size) return;
    this.hiddenNames.clear();
    this.applyHidden();
  }
  private applyHidden() {
    const names = [...this.hiddenNames];
    for (const id of LABEL_LAYERS) {
      if (!this.map.getLayer(id)) continue;
      if (!this.baseFilters.has(id)) this.baseFilters.set(id, asExpression(this.map.getFilter(id)));
      const base = this.baseFilters.get(id);
      if (base === null) continue; // a filter we can't combine: leave the layer as it is
      const not = ["!", ["in", ["coalesce", ["get", "name"], ""], ["literal", names]]];
      this.map.setFilter(id, (names.length ? (base ? ["all", base, not] : not) : base ?? null) as maplibregl.FilterSpecification | null);
    }
  }

  /** On Ride, the same "Wait here" callout as in the close-up, standing on the stop to walk to. */
  private waitMk?: maplibregl.Marker;
  private waitKey = "";
  setWaitTag(c?: { ll: LngLat; text: string; colour: string; badge: string; to: string }) {
    const key = c ? `${c.ll}|${c.badge}|${c.to}` : "";
    if (key === this.waitKey) return;
    this.waitKey = key;
    this.waitMk?.remove();
    this.waitMk = c ? new maplibregl.Marker({ element: closeTag("here", c.text, c.colour, c.badge, c.to), anchor: "bottom" }).setLngLat(c.ll).addTo(this.map) : undefined;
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
  private lastAlt?: FC;
  private lastFocus?: FC;
  private restyle() {
    this.endCloseUp(false); // the new style drops the street's layers; the close-up starts again from its button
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
    const P = INK[this.dark ? "dark" : "light"];
    const linesFC: FC = {
      type: "FeatureCollection",
      features: this.net.lines.flatMap((l, li) =>
        l.variants.map((v, vi) => ({
          type: "Feature" as const,
          id: li * 100 + vi,
          properties: { line: li, ref: l.ref, colour: l.colour, brt: l.brt, routable: v.stops.length >= 2 },
          geometry: { type: "LineString" as const, coordinates: v.shape },
        })),
      ),
    };
    const stopsFC: FC = {
      type: "FeatureCollection",
      features: this.net.stops.map((s, i) => ({
        type: "Feature" as const,
        id: i,
        properties: { stop: i, name: s.n.d ?? s.n.fr ?? "" },
        geometry: { type: "Point" as const, coordinates: s.ll },
      })),
    };
    m.addSource("bus-lines", { type: "geojson", data: linesFC });
    m.addSource("bus-stops", { type: "geojson", data: stopsFC });
    m.addSource("trip", { type: "geojson", data: empty() });
    m.addSource("trip-alt", { type: "geojson", data: empty() });
    m.addSource("focus", { type: "geojson", data: empty() });

    m.addLayer({
      id: "bus-lines",
      type: "line",
      source: "bus-lines",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["case", ["get", "brt"], "#ed6c36", P.net],
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, ["case", ["get", "brt"], 2.5, 0.9], 15, ["case", ["get", "brt"], 6, 2.2]],
        "line-opacity": ["case", ["get", "brt"], 0.9, ["get", "routable"], 0.35, 0.15],
      },
    });
    m.addLayer({
      id: "bus-stops",
      type: "circle",
      source: "bus-stops",
      minzoom: 13,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 2.5, 17, 6],
        "circle-color": P.stop,
        "circle-stroke-color": P.ink,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 13, 1, 17, 2],
      },
    });
    m.addLayer({
      id: "bus-stop-labels",
      type: "symbol",
      source: "bus-stops",
      minzoom: 15.5,
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Medium"],
        "text-size": 11,
        "text-offset": [0, 1.1],
        "text-anchor": "top",
        "text-optional": true,
      },
      paint: { "text-color": P.ink, "text-halo-color": P.paper, "text-halo-width": 1.6 },
    });
    // Highlighted line (line view).
    m.addLayer({
      id: "focus-casing",
      type: "line",
      source: "focus",
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.casing, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 16, 13] },
    });
    m.addLayer({
      id: "focus-line",
      type: "line",
      source: "focus",
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "colour"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 16, 8] },
    });
    m.addLayer({
      id: "focus-stops",
      type: "circle",
      source: "focus",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        // The line's 2 ends: bigger and filled; the stops between: white with a ring in the line's colour.
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["boolean", ["get", "end"], false], 4.5, 3], 16, ["case", ["boolean", ["get", "end"], false], 8, 5]],
        "circle-color": ["case", ["boolean", ["get", "end"], false], ["get", "colour"], P.stop],
        "circle-stroke-color": ["get", "colour"],
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 11, 2, 16, 3],
      },
    });
    // The other trips on offer, faint and grey under the chosen one, as a maps app shows them:
    // a second stop nearby, and the walk to it, can be seen at a glance.
    m.addLayer({
      id: "trip-alt-walk",
      type: "line",
      source: "trip-alt",
      filter: ["==", ["get", "kind"], "walk"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.walk, "line-opacity": 0.45, "line-width": 3, "line-dasharray": [0, 1.6] },
    });
    m.addLayer({
      id: "trip-alt-ride",
      type: "line",
      source: "trip-alt",
      filter: ["==", ["get", "kind"], "ride"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": this.dark ? "#7d868f" : "#9aa3ab", "line-opacity": 0.6, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 7] },
    });
    // Planned trip: walking is dotted, riding is the line colour.
    m.addLayer({
      id: "trip-walk",
      type: "line",
      source: "trip",
      filter: ["==", ["get", "kind"], "walk"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.walk, "line-width": 4, "line-dasharray": [0, 1.6] },
    });
    m.addLayer({
      id: "trip-ride-casing",
      type: "line",
      source: "trip",
      filter: ["==", ["get", "kind"], "ride"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.casing, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 7, 16, 14] },
    });
    m.addLayer({
      id: "trip-ride",
      type: "line",
      source: "trip",
      filter: ["==", ["get", "kind"], "ride"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "colour"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 9] },
    });
    m.addLayer({
      id: "trip-stops",
      type: "circle",
      source: "trip",
      filter: ["==", ["get", "kind"], "stop"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 2.5, 16, 5],
        "circle-color": P.stop,
        "circle-stroke-color": ["get", "colour"],
        "circle-stroke-width": 2,
      },
    });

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
    const el = document.createElement("button");
    el.type = "button";
    el.className = `route-callout${on ? " on" : ""}`;
    // Invisible until placed: never seen stacked where it was first put, on a slow phone or anywhere.
    el.style.visibility = "hidden";
    el.setAttribute("aria-label", `${title}, ${sub}`);
    el.setAttribute("aria-pressed", on ? "true" : "false");
    const strong = document.createElement("strong");
    strong.textContent = title;
    const small = document.createElement("small");
    small.textContent = sub;
    el.append(strong, small);
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      pick();
    });
    const mk = this.marker(path[Math.floor(path.length / 2)], el, "bottom");
    this.callouts.push({ mk, path, on });
    this.layoutSoon();
  }

  /**
   * Put each callout where it overlaps nothing, in screen space once the map has stopped moving: the
   * chosen trip's first (always shown), then the others, each trying points along its route. One that
   * finds no room is hidden, as a maps app drops a label rather than pile it on another.
   */
  private layoutSoon() {
    if (this.layoutPending) return;
    this.layoutPending = true;
    const run = () => {
      this.layoutPending = false;
      this.layoutCallouts();
    };
    if (this.map.isMoving()) {
      this.map.once("moveend", run);
      // If the map never reports it has stopped, place them anyway.
      setTimeout(() => this.layoutPending && run(), 1500);
    } else requestAnimationFrame(run);
  }
  private layoutPending = false;
  /** Place the callouts again: the panel changed size, so the free part of the map did too. */
  relayoutCallouts() {
    if (this.callouts.length) this.layoutSoon();
  }
  private layoutCallouts() {
    // Keep clear of everything else on the map: stop labels, the start and end pins, the panel, the
    // buttons and the credit. A callout half hidden is one a finger can't tap.
    const obstacles = [
      ...this.map.getContainer().querySelectorAll(".stop-badge span, .pin, .maplibregl-ctrl, .me-dot"),
      ...document.querySelectorAll("#app > .sheet, #app > .topbar, #app > .fab"),
    ];
    const placed: DOMRect[] = obstacles.map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
    const box = this.map.getContainer().getBoundingClientRect();
    const order = [...this.callouts].sort((a, b) => Number(b.on) - Number(a.on));
    const gap = 8;
    // How much of `r` sits on things already placed (0 = clear).
    const overlap = (r: DOMRect) =>
      placed.reduce((n, p) => n + Math.max(0, Math.min(r.right + gap, p.right) - Math.max(r.left - gap, p.left)) * Math.max(0, Math.min(r.bottom + gap, p.bottom) - Math.max(r.top - gap, p.top)), 0);
    // Spots along the route, the middle first.
    const spots = [0.5, ...Array.from({ length: 9 }, (_, i) => [0.5 - (i + 1) * 0.05, 0.5 + (i + 1) * 0.05]).flat()];
    for (const c of order) {
      const el = c.mk.getElement();
      const at = (f: number) => c.path[Math.min(c.path.length - 1, Math.floor(c.path.length * f))];
      let best: { f: number; cost: number } | undefined;
      for (const f of spots) {
        c.mk.setLngLat(at(f));
        const r = el.getBoundingClientRect();
        if (r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom) continue;
        const cost = overlap(r);
        if (!best || cost < best.cost) best = { f, cost };
        if (cost === 0) break;
      }
      // A clear spot always; the chosen trip's label also on the least crowded spot when none is clear.
      // Off screen everywhere, it's hidden: half a label over a button helps nobody.
      const show = !!best && (best.cost === 0 || c.on);
      if (best) c.mk.setLngLat(at(best.f));
      el.style.visibility = show ? "" : "hidden";
      if (show) placed.push(el.getBoundingClientRect());
      el.style.zIndex = c.on ? "2" : "1";
    }
  }

  private callouts: { mk: maplibregl.Marker; path: LngLat[]; on: boolean }[] = [];
  private clearMarkers() {
    this.markers.forEach((mk) => mk.remove());
    this.markers = [];
    this.callouts = [];
  }

  private marker(ll: LngLat, el: HTMLElement, anchor: maplibregl.PositionAnchor = "bottom") {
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
    if (origin) this.marker(origin, pin("origin", labels?.origin), "center");
    if (dest) this.marker(dest, pin("dest", labels?.dest));
  }

  showTrip(j: Journey | null, origin?: LngLat, dest?: LngLat, labels?: { board: string; alight: string; origin: string; dest: string }, alts: Journey[] = []) {
    this.endCloseUp(false);
    this.lastAlt = { type: "FeatureCollection", features: alts.flatMap((a) => this.tripLines(a)) };
    (this.map.getSource("trip-alt") as GeoJSONSource | undefined)?.setData(this.lastAlt);
    // Before the map has loaded (or while a new style loads) the layers don't exist yet:
    // what to draw is kept in lastTrip and drawn once they do.
    const src = this.map.getSource("trip") as GeoJSONSource | undefined;
    this.setPins(origin, dest, labels);
    if (!j) {
      this.lastTrip = undefined;
      return src?.setData(empty());
    }
    const features: GeoJSON.Feature[] = [];
    const bounds = new maplibregl.LngLatBounds();
    for (const leg of j.legs) {
      if (leg.kind === "walk") {
        const coords = leg.path ?? [leg.from, leg.to];
        coords.forEach((c) => bounds.extend(c));
        features.push({ type: "Feature", properties: { kind: "walk" }, geometry: { type: "LineString", coordinates: coords } });
        continue;
      }
      const line = this.net.lines[leg.line];
      const v = line.variants[leg.variant];
      const seg = sliceLine(v.shape, v.along[leg.board], v.along[leg.alight]);
      seg.forEach((c) => bounds.extend(c));
      const colour = visible(line.colour, this.dark ? "#111417" : "#ffffff");
      features.push({ type: "Feature", properties: { kind: "ride", colour }, geometry: { type: "LineString", coordinates: seg } });
      for (let i = leg.board; i <= leg.alight; i++)
        features.push({ type: "Feature", properties: { kind: "stop", colour, stop: v.stops[i] }, geometry: { type: "Point", coordinates: this.net.stops[v.stops[i]].ll } });
      // Where to wait: the boarding stop pin, the same on the trip, the close-up, Ride and the stop page.
      const on = this.net.stops[v.stops[leg.board]];
      this.marker(on.ll, boardPin(colour), "center");
      this.marker(on.ll, badge(line.brt ? "Trambus" : line.ref, colour, "board"), "bottom").setOffset([0, -18]);
      const off = this.net.stops[v.stops[leg.alight]];
      this.marker(off.ll, badge(off.n.d ?? labels?.alight ?? "", colour, "alight"), "bottom");
    }
    this.lastTrip = { type: "FeatureCollection", features };
    src?.setData(this.lastTrip);
    // Frame the other trips too, so their stops are on screen.
    for (const f of this.lastAlt?.features ?? []) if (f.geometry.type === "LineString") f.geometry.coordinates.forEach((c) => bounds.extend(c as [number, number]));
    if (!bounds.isEmpty()) this.fit(bounds);
  }

  /** A trip's walks and rides as lines (no stops or labels): for the faint alternatives. */
  private tripLines(j: Journey): GeoJSON.Feature[] {
    return j.legs.map((leg) => {
      if (leg.kind === "walk") return { type: "Feature", properties: { kind: "walk" }, geometry: { type: "LineString", coordinates: leg.path ?? [leg.from, leg.to] } };
      const v = this.net.lines[leg.line].variants[leg.variant];
      return { type: "Feature", properties: { kind: "ride" }, geometry: { type: "LineString", coordinates: sliceLine(v.shape, v.along[leg.board], v.along[leg.alight]) } };
    });
  }

  showLine(li: number, vi: number) {
    const line = this.net.lines[li];
    const v = line.variants[vi];
    const src = this.map.getSource("focus") as GeoJSONSource | undefined; // see showTrip
    const colour = visible(line.colour, this.dark ? "#111417" : "#ffffff");
    const features: GeoJSON.Feature[] = [
      { type: "Feature", properties: { colour }, geometry: { type: "LineString", coordinates: v.shape } },
      ...v.stops.map((s, i) => ({ type: "Feature" as const, properties: { colour, stop: s, end: i === 0 || i === v.stops.length - 1 }, geometry: { type: "Point" as const, coordinates: this.net.stops[s].ll } })),
    ];
    // Road number signs sit over the route, not under it.
    if (this.map.getLayer("roads_shields")) this.map.moveLayer("roads_shields");
    this.lastFocus = { type: "FeatureCollection", features };
    src?.setData(this.lastFocus);
    const b = new maplibregl.LngLatBounds();
    v.shape.forEach((c) => b.extend(c));
    if (!b.isEmpty()) this.fit(b);
  }

  /** The stop page's stop: the same pin as where you get on, centred. */
  private focusMk?: maplibregl.Marker;
  focusStop(ll?: LngLat, colour = "#1f56a8") {
    this.focusMk?.remove();
    this.focusMk = ll ? new maplibregl.Marker({ element: boardPin(colour), anchor: "center" }).setLngLat(ll).addTo(this.map) : undefined;
  }
  clearFocus() {
    this.focusStop();
    this.lastFocus = undefined;
    (this.map.getSource("focus") as GeoJSONSource | undefined)?.setData(empty());
  }
  // ---------- close-up of a stop: the street in 3D, and which side of it to wait on ----------
  private closeMarks: maplibregl.Marker[] = [];
  private buildings?: Promise<GeoJSON.FeatureCollection | null>;
  private closeOn = false;
  private closeBack?: HTMLElement;
  async closeUp(c: CloseUp) {
    this.endCloseUp(false);
    this.closeOn = true;
    this.buildings ??= fetch(`${base}data/${this.net.city}-buildings.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const fc = await this.buildings;
    if (!this.closeOn) return;
    const m = this.map;
    if (fc && !m.getSource("buildings")) {
      m.addSource("buildings", { type: "geojson", data: fc });
      // Under our lines and stops: the street reads as a street, the route stays on top.
      m.addLayer(
        {
          id: "buildings-3d",
          type: "fill-extrusion",
          source: "buildings",
          minzoom: 15.5,
          paint: {
            "fill-extrusion-color": ["case", ["boolean", ["get", "lm"], false], this.dark ? "#3b3426" : "#e9dcc4", this.dark ? "#2b3138" : "#efe6d6"],
            "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 15.5, 0, 16.5, 9],
            "fill-extrusion-opacity": 0.95,
            "fill-extrusion-vertical-gradient": true,
          },
        },
        m.getLayer("trip-stops") ? "trip-stops" : undefined,
      );
      // The footprint's edge, drawn like ink at street level.
      m.addLayer(
        {
          id: "buildings-edge",
          type: "line",
          source: "buildings",
          minzoom: 15.5,
          paint: { "line-color": this.dark ? "#4a535d" : "#b9ab94", "line-width": 1 },
        },
        "buildings-3d",
      );
    }
    for (const id of ["buildings-3d", "buildings-edge"]) if (m.getLayer(id)) m.setLayoutProperty(id, "visibility", "visible");
    // The tags say it all here: the trip's own badges and the network's stop names would only crowd them.
    this.closeUpHide(true);
    // The other direction's stop, faded: the one not to wait at.
    // Stacked, not side by side: the 2 stops are only a road apart, so "Wait here" stands higher on its
    // leader and the other direction sits low on a short one, in front.
    if (c.twin) {
      const tw = closeTag("other", c.twin.text, undefined, c.twin.badge, c.twinTo);
      tw.style.zIndex = "2";
      this.closeMark(c.twin.ll, tw);
    }
    for (const l of c.landmarks) this.closeMark(l.ll, closeTag("place", l.text));
    if (c.start) this.closeMark(c.start.ll, closeTag("start", c.start.text));
    this.closeMark(c.ll, closeTag("here", c.text, c.colour, c.badge, c.to));
    this.closeMark(c.ll, boardPin(c.colour), "center");
    if (fc && c.landmarks.length) this.markLandmarks(fc, c.landmarks.map((l) => l.ll));
    // Nothing to read below but the one thing to do next: Start trip, in a bar.
    if (c.go) {
      const bar = document.createElement("div");
      bar.className = "close-bar";
      const goBtn = document.createElement("button");
      goBtn.className = "btn btn-primary";
      goBtn.textContent = c.go.text;
      goBtn.onclick = c.go.onclick;
      bar.append(goBtn);
      document.getElementById("app")?.append(bar);
      this.closeBar = bar;
    }
    document.body.classList.add("in-close-up");
    // Labels over the buildings, the route under them.
    for (const id of ["roads_labels_minor", "roads_labels_major"]) if (m.getLayer(id)) m.moveLayer(id);
    if (c.path && c.path.length > 1) this.driveIn(c.path, c.colour, c.badge);
    const back = document.createElement("button");
    back.className = "close-back";
    back.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    back.append(c.back);
    back.onclick = () => this.endCloseUp();
    this.closeAway = c.onBack;
    this.map.getContainer().append(back);
    this.closeBack = back;
    // Looking the way the bus goes: the stop is on the right, as it is in the street.
    m.easeTo({ center: c.ll, zoom: 18.6, pitch: 62, bearing: c.hd, padding: this.padding(), duration: motion(1200) });
  }
  private closeMark(ll: LngLat, el: HTMLElement, anchor: "bottom" | "bottom-left" | "center" = "bottom") {
    this.closeMarks.push(new maplibregl.Marker({ element: el, anchor, pitchAlignment: "viewport", rotationAlignment: "viewport" }).setLngLat(ll).addTo(this.map));
  }
  /** Back from the close-up: flat map, north up, the trip in frame again. */
  endCloseUp(refit = true) {
    if (!this.closeOn) return;
    this.closeOn = false;
    cancelAnimationFrame(this.busFrame);
    if (this.busTurn) this.map.off("rotate", this.busTurn);
    this.busTurn = undefined;
    this.closeMarks.forEach((mk) => mk.remove());
    this.closeMarks = [];
    this.closeBack?.remove();
    this.closeBar?.remove();
    this.closeBar = undefined;
    document.body.classList.remove("in-close-up");
    this.closeUpHide(false);
    this.closeAway?.();
    for (const id of ["buildings-3d", "buildings-edge"]) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", "none");
    this.map.easeTo({ pitch: 0, bearing: 0, duration: motion(500) });
    if (refit && this.framed) this.map.fitBounds(this.framed, { padding: this.padding(), maxZoom: 16.5, pitch: 0, bearing: 0, duration: motion(700) });
  }
  private closeAway?: () => void;
  private closeBar?: HTMLElement;
  private busTurn?: () => void;
  /** The landmark's own building, tinted, so the place named is a building you can see. */
  private markLandmarks(fc: GeoJSON.FeatureCollection, pts: LngLat[]) {
    const inside = (p: LngLat, ring: number[][]) => {
      let c = false;
      for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
        const [xi, yi] = ring[i], [xk, yk] = ring[k];
        if (yi > p[1] !== yk > p[1] && p[0] < ((xk - xi) * (p[1] - yi)) / (yk - yi) + xi) c = !c;
      }
      return c;
    };
    let hit = false;
    for (const f of fc.features) {
      const g = f.geometry;
      const rings = g.type === "Polygon" ? [g.coordinates[0]] : g.type === "MultiPolygon" ? g.coordinates.map((x) => x[0]) : [];
      const on = pts.some((p) => rings.some((r) => inside(p, r)));
      f.properties = { ...f.properties, lm: on };
      hit ||= on;
    }
    if (hit) (this.map.getSource("buildings") as GeoJSONSource | undefined)?.setData(fc);
  }
  private busFrame = 0;
  /** A bus, seen from above, drives the last stretch into the stop and waits there; then again. */
  private driveIn(path: LngLat[], colour: string, busRef = "") {
    const el = document.createElement("div");
    el.className = "close-bus";
    el.style.setProperty("--c", colour);
    el.innerHTML = `<svg viewBox="0 0 24 48" aria-hidden="true"><rect x="2" y="2" width="20" height="44" rx="5" fill="var(--c)" stroke="#fff" stroke-width="2"/><rect x="4" y="4" width="16" height="4" rx="1.5" fill="#000" opacity=".35"/><text x="12" y="30" text-anchor="middle" font-size="12" font-weight="700" fill="var(--t, #fff)" transform="rotate(90 12 26)">${busRef}</text></svg>`;
    const legs: number[] = [0];
    for (let i = 1; i < path.length; i++) legs.push(legs[i - 1] + dist(path[i - 1], path[i]));
    const total = legs.at(-1)!;
    const at = (d: number): [LngLat, number] => {
      let i = 1;
      while (i < path.length - 1 && legs[i] < d) i++;
      const [a, b] = [path[i - 1], path[i]];
      const f = legs[i] > legs[i - 1] ? Math.min(1, Math.max(0, (d - legs[i - 1]) / (legs[i] - legs[i - 1]))) : 1;
      return [[a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], bearing(a, b)];
    };
    const [end, endHd] = at(total);
    // Flat on the screen, 2D, turned to the road as the camera sees it.
    const turn = (hd: number) => hd - this.map.getBearing();
    const mk = new maplibregl.Marker({ element: el, rotationAlignment: "viewport", pitchAlignment: "viewport", rotation: turn(endHd) }).setLngLat(end).addTo(this.map);
    this.busTurn = () => mk.setRotation(turn(endHd));
    this.map.on("rotate", this.busTurn);
    this.closeMarks.push(mk);
    if (calm.matches) return; // reduced motion: the bus just stands at the stop
    const DRIVE = 4200, HOLD = 2600;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = (now - t0) % (DRIVE + HOLD);
      const p = Math.min(1, t / DRIVE);
      const eased = 1 - (1 - p) ** 2.4; // slows into the stop
      const [ll, hd] = at(eased * total);
      mk.setLngLat(ll).setRotation(turn(hd));
      el.style.opacity = t < 300 ? String(t / 300) : "1";
      this.busFrame = requestAnimationFrame(tick);
    };
    this.busFrame = requestAnimationFrame(tick);
  }
  private hidden = new Map<string, unknown>(); // layer -> its visibility before the close-up
  private closeUpHide(hide: boolean) {
    // The line's badges go (the tag has the line); where you start and the stop's arrow stay.
    for (const mk of this.markers) if (mk.getElement().classList.contains("stop-badge")) mk.getElement().style.visibility = hide ? "hidden" : "";
    // The base map's points of interest too: its bus stop icons sit on the same spots as the tags.
    const pois = this.map.getStyle().layers.filter((l) => "source-layer" in l && l["source-layer"] === "pois").map((l) => l.id);
    for (const id of ["bus-stops", "bus-stop-labels", "trip-stops", ...pois]) {
      if (!this.map.getLayer(id)) continue;
      if (hide) {
        this.hidden.set(id, this.map.getLayoutProperty(id, "visibility") ?? "visible");
        this.map.setLayoutProperty(id, "visibility", "none");
      } else if (this.hidden.has(id)) this.map.setLayoutProperty(id, "visibility", this.hidden.get(id) as "visible" | "none");
    }
    if (!hide) this.hidden.clear();
  }
  get inCloseUp() {
    return this.closeOn;
  }

  clearTrip() {
    this.endCloseUp(false);
    this.lastTrip = undefined;
    this.lastAlt = undefined;
    (this.map.getSource("trip-alt") as GeoJSONSource | undefined)?.setData(empty());
    this.framed = undefined;
    (this.map.getSource("trip") as GeoJSONSource | undefined)?.setData(empty());
    this.clearMarkers();
  }

  private keepLabelsInside() {
    const box = this.map.getContainer().getBoundingClientRect();
    for (const s of this.map.getContainer().querySelectorAll<HTMLElement>(".stop-badge span")) {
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
    this.map.fitBounds(b, { padding: this.padding(), maxZoom: 16.5, duration: motion(600) });
  }
  private refit() {
    if (this.framed && !this.riderMoved) this.map.fitBounds(this.framed, { padding: this.padding(), maxZoom: 16.5, duration: 0 });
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
  }
}


const LABEL_LAYERS = ["pois", "roads_labels_minor", "roads_labels_major", "places_subplace", "places_locality", "address_label", "water_label_ocean", "water_waterway_label"];

/** A basemap filter as an expression (legacy ["in", "kind", a, b] forms converted), or null if it can't be. */
function asExpression(f: unknown): unknown {
  if (f === undefined || f === null) return undefined;
  if (!Array.isArray(f)) return null;
  const [op, ...a] = f as [string, ...unknown[]];
  if (op === "all" || op === "any") {
    const parts = a.map(asExpression);
    return parts.some((x) => x === null) ? null : [op, ...parts.filter((x) => x !== undefined)];
  }
  if (typeof a[0] !== "string") return f; // already an expression: ["in", ["get", ...], ...]
  const get = a[0] === "$type" ? ["geometry-type"] : ["get", a[0]];
  if (op === "in") return ["in", get, ["literal", a.slice(1)]];
  if (op === "!in") return ["!", ["in", get, ["literal", a.slice(1)]]];
  if (op === "==" || op === "!=" || op === "<" || op === ">" || op === "<=" || op === ">=") return [op, get, a[1]];
  if (op === "has") return ["has", a[0]];
  if (op === "!has") return ["!", ["has", a[0]]];
  return null;
}

function pin(kind: "origin" | "dest", label?: string) {
  const el = document.createElement("div");
  el.className = `pin pin-${kind}`;
  if (label) el.title = label;
  // The destination is a pin whose point sits on the spot (the marker is anchored at its bottom).
  // The start: the same punched round mark as in the fields, outlined so it reads on any map.
  if (kind === "origin")
    el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="var(--origin)" stroke="var(--surface)" stroke-width="2"/><circle cx="12" cy="12" r="3.8" fill="var(--surface)"/></svg>';
  if (kind === "dest")
    el.innerHTML = '<svg viewBox="0 0 24 30" aria-hidden="true"><path d="M12 29s9-9.2 9-16.5A9 9 0 0 0 3 12.5C3 19.8 12 29 12 29z" fill="var(--dest)" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12.5" r="3.6" fill="#fff"/></svg>';
  // The destination says what it is, on Results and on the trip alike.
  if (kind === "dest" && label) {
    const tag = document.createElement("span");
    tag.className = "pin-label";
    tag.textContent = label;
    el.append(tag);
  }
  return el;
}
export interface CloseUp {
  ll: LngLat;
  hd: number; // the way the bus leaves, degrees from north
  text: string; // "Wait here"
  back: string; // the button that leaves the close-up
  onBack?: () => void;
  badge: string; // the line's ref
  colour: string;
  twin?: { ll: LngLat; text: string; badge?: string }; // the other direction's stop, across the road
  landmarks: { ll: LngLat; text: string }[];
  path?: LngLat[]; // the route's last stretch into the stop, in travel order: a bus drives it
  start?: { ll: LngLat; text: string }; // where the trip starts, when it's close
  to?: string; // "→ Vallée des Oiseaux": where this stop's bus goes
  twinTo?: string; // "→ El Houda Banques": where the other side's goes
  go?: { text: string; onclick: () => void }; // "Start trip", in a bar at the bottom
}
// Callouts in the close-up. Where to wait: a card with the line's colour on its start edge, "Wait here" and
// where the bus goes. The other direction: dashed and faded, "Other direction" and where that one goes.
// Places and the start: one-line pills. Each stands on a leader whose foot is the exact spot.
function closeTag(kind: "here" | "other" | "place" | "start", text: string, colour?: string, badge?: string, sub?: string) {
  const el = document.createElement("div");
  el.className = `close-tag close-${kind}`;
  if (colour) {
    el.style.setProperty("--c", colour);
    el.style.setProperty("--t", badgeColours(colour).text);
  }
  const label = document.createElement("div");
  label.className = "close-label";
  const top = document.createElement("div");
  top.className = "close-top";
  if (badge) {
    const b = document.createElement("b");
    b.className = "close-badge";
    b.textContent = badge;
    top.append(b);
  }
  const s = document.createElement("span");
  s.textContent = text;
  top.append(s);
  label.append(top);
  if (sub) {
    const u = document.createElement("bdi");
    u.className = "close-sub";
    u.textContent = sub;
    label.append(u);
  }
  const pole = document.createElement("i");
  pole.className = "close-pole";
  el.append(label, pole);
  return el;
}
/** The boarding stop: a 32px circle in the line's colour, a white ring, a white bus. */
export function boardPin(colour: string) {
  const el = document.createElement("div");
  el.className = "board-pin";
  el.style.setProperty("--c", colour);
  el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 17h-1v-11a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v11h-1M6 13h12M6 9h12M8 17a1 1 0 1 0 2 0a1 1 0 1 0-2 0M14 17a1 1 0 1 0 2 0a1 1 0 1 0-2 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return el;
}
function badge(text: string, colour: string, kind: "board" | "alight") {
  const el = document.createElement("div");
  el.className = `stop-badge stop-badge-${kind}`;
  // Black or white text on a fill nudged until it reads (white on the Trambus orange didn't).
  const bc = kind === "board" ? badgeColours(colour) : undefined;
  el.style.setProperty("--c", bc?.bg ?? colour);
  if (bc) el.style.setProperty("--on", bc.text);
  const s = document.createElement("span");
  const name = document.createElement("b"); // the name alone, so a long one can end in "…" without clipping the pointer
  name.textContent = text;
  s.append(name);
  el.title = text;
  el.append(s);
  return el;
}
