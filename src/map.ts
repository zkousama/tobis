import maplibregl, { type GeoJSONSource, type Map as MLMap, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { PMTiles, Protocol } from "pmtiles";
import { RangeOrWholeSource } from "./tilesource.ts";
import { isDark, onThemeChange } from "./theme.ts";
import { badgeFill, visible } from "./ui/colour.ts";
import { STOP_GLYPH, TRAMBUS, towardEl } from "./ui/dom.ts";
import { layers, namedFlavor } from "@protomaps/basemaps";
// The package only exports its source entry, so point at the built file directly.
import rtlPluginUrl from "../node_modules/@mapbox/mapbox-gl-rtl-text/dist/mapbox-gl-rtl-text.js?url";
import type { LngLat } from "./geo.ts";
import { crossToStop, dist, endAtStop, projectNear, sliceLine } from "./geo.ts";
import { nameOf, type Network } from "./network.ts";
import type { Journey, RideLeg } from "./router.ts";

const base = new URL(import.meta.env.BASE_URL, location.href).href;

// Map colours: Protomaps' neutral base with bluer water; lines in their own colours.
const INK = {
  light: { paper: "#ffffff", ink: "#15191d", net: "#5b6570", casing: "#ffffff", stop: "#ffffff", walk: "#3c444c" },
  dark: { paper: "#111417", ink: "#eceff1", net: "#9aa4ad", casing: "#111417", stop: "#181c20", walk: "#c9d0d6" },
};
// The base map steps back so the route is the one strong colour: warm paper ground, white streets, soft
// buildings and parks, grey names. Dark: the same, lights off.
function baseFlavor(dark: boolean) {
  const f = namedFlavor(dark ? "dark" : "light");
  if (dark)
    return {
      ...f,
      background: "#15181b", earth: "#171a1d", buildings: "#1f2327", water: "#0f2230", ocean_label: "#6f93ad",
      park_a: "#18211c", park_b: "#1a241e", wood_a: "#18211c", wood_b: "#1a241e", scrub_a: "#191f1b", scrub_b: "#191f1b",
      pedestrian: "#1c2024", school: "#1b1e22", hospital: "#1d1f22", industrial: "#1a1d20", sand: "#1c1d1e", beach: "#1f2021",
      other: "#262b30", minor_service: "#262b30", minor_a: "#2b3136", minor_b: "#2b3136", link: "#30363c", major: "#343b42", highway: "#3a4249",
      minor_service_casing: "#171a1d", minor_casing: "#171a1d", link_casing: "#171a1d", major_casing_early: "#171a1d", major_casing_late: "#171a1d", highway_casing_early: "#171a1d", highway_casing_late: "#171a1d",
      bridges_minor: "#2b3136", bridges_link: "#30363c", bridges_major: "#343b42", bridges_highway: "#3a4249", bridges_other: "#262b30",
      roads_label_minor: "#848c94", roads_label_minor_halo: "#171a1d", roads_label_major: "#959da5", roads_label_major_halo: "#171a1d",
      subplace_label: "#7d858d", subplace_label_halo: "#171a1d", city_label: "#a3abb3", city_label_halo: "#171a1d",
    };
  return {
    ...f,
    background: "#efebe4", earth: "#f1eee8", buildings: "#e5e0d7", water: "#bcd5e6", ocean_label: "#4f7a9c",
    park_a: "#e1e9d8", park_b: "#d5e3c8", wood_a: "#dfe8d5", wood_b: "#d3e1c5", scrub_a: "#e4e9dc", scrub_b: "#dce4d2",
    pedestrian: "#ece8e0", school: "#ece6dc", hospital: "#efe5e3", industrial: "#e7e5e0", sand: "#ede7d8", beach: "#efe8d4",
    other: "#fbfaf7", minor_service: "#fbfaf7", minor_a: "#ffffff", minor_b: "#ffffff",
    minor_service_casing: "#e4dfd6", minor_casing: "#e4dfd6", link_casing: "#e0dbd1", major_casing_early: "#ddd7cc", major_casing_late: "#ddd7cc", highway_casing_early: "#d8d1c5", highway_casing_late: "#d8d1c5",
    roads_label_minor: "#8d8f92", roads_label_major: "#7f8286", subplace_label: "#8a8c8f", subplace_label_halo: "#f1eee8", city_label: "#5f6266", city_label_halo: "#f1eee8",
  };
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
/** A route's stops between its ends: hidden when the whole city shows, faded in by street level. */
const BETWEEN_STOPS: maplibregl.ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 11.8, ["case", ["boolean", ["get", "end"], false], 1, 0], 12.6, 1];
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
          this.map.on("moveend", () => this.yieldStart());
          this.foldCredit();
          // A stop label near the edge slides back inside the map; its pointer stays on the stop.
          this.map.on("move", () => this.keepLabelsInside());
          this.map.on("idle", () => this.keepLabelsInside());
          // Marks the map as drawn and still (tests and screenshots wait for it), once the space our
          // controls and markers take is reserved and the labels have been placed around it.
          this.map.on("idle", () => {
            if (!this.updateKeepout()) document.body.dataset.settled = "1";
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
   * The basemap's layers, with 2 changes: streets, towns and districts are named in one script (the
   * language's, else their own), so no stacked Latin, Tifinagh and Arabic labels crowd the route; and junk
   * shop names (wifi passwords, phone numbers) are left out.
   */
  private baseLayers(flavor: ReturnType<typeof baseFlavor>) {
    const L = layers("protomaps", flavor, { lang: this.lang === "ar" ? "ar" : this.lang }) as maplibregl.LayerSpecification[];
    const name = ["coalesce", ["get", "name"], ""];
    // OSM's plain name is often all 3 scripts in one string, so it comes last.
    const one = this.lang === "ar" ? ["coalesce", ["get", "name:ar"], ["get", "name:fr"], name] : ["coalesce", ["get", `name:${this.lang === "fr" ? "fr" : "en"}`], ["get", "name:fr"], ["get", "name:en"], name];
    const junk = ["any", ...["wifi", "(", "tel", "+212", "www", "http", "@"].map((w) => ["in", w, ["downcase", name]])];
    for (const l of L) {
      if (l.type !== "symbol") continue;
      if (l.id.startsWith("places_")) l.layout = { ...l.layout, "text-field": one as maplibregl.ExpressionSpecification };
      if (l.id.startsWith("roads_labels")) {
        l.layout = { ...l.layout, "text-field": one as maplibregl.ExpressionSpecification, "text-size": l.id.endsWith("major") ? 13 : 12 };
        // Dark: light grey on a near-black halo, so street names read over the dark buildings too.
        if (this.dark) l.paint = { ...l.paint, "text-color": "#c3cad1", "text-halo-color": "#111417", "text-halo-width": 1.5 };
      }
      if (l.id === "pois") {
        l.filter = ["all", l.filter ?? true, ["!", junk]] as unknown as maplibregl.FilterSpecification;
        l.layout = { ...l.layout, "icon-optional": false, "text-optional": false };
      }
    }
    // Agadir's neighbourhood lanes are living streets in OpenStreetMap, which the base style draws as a
    // faint line. Walks follow them, so they're drawn as the streets they are. Footpaths are drawn wider than
    // the walk's dots close in, so a walk along one shows the path around its dots.
    const lane = ["all", ["!has", "is_tunnel"], ["!has", "is_bridge"], ["==", "kind_detail", "living_street"]];
    for (const l of L) {
      if (l.type !== "line") continue;
      if (l.id === "roads_minor_casing" || l.id === "roads_minor") l.filter = ["any", l.filter, lane] as unknown as maplibregl.FilterSpecification;
      if (l.id === "roads_other") {
        l.filter = ["all", l.filter, ["!=", "kind_detail", "living_street"]] as unknown as maplibregl.FilterSpecification;
        l.paint = { ...l.paint, "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 14, 0.8, 16, 2.4, 17, 4.5, 18, 7, 20, 13] };
        if (!this.dark) l.paint = { ...l.paint, "line-color": "#ffffff" };
      }
    }
    return L;
  }

  // ---- the map label rule ----
  // Everything of ours on the map (the buttons, the credit while it shows, our pins and callouts, a band
  // along the sheet's top edge) reserves its space in the map's own label placement: an invisible symbol
  // the size of each, placed before any map label. Map labels then move or drop instead of being covered.
  // The route does the same along its length (the route-keepout layers).
  private koKey = "";
  /** Returns true when the reserved space changed (the map then places its labels again). */
  private updateKeepout(): boolean {
    const src = this.map.getSource("keepout") as GeoJSONSource | undefined;
    if (!src) return false;
    const box = this.map.getContainer().getBoundingClientRect();
    const seen = (e: Element) => (e as HTMLElement).offsetParent !== null && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).opacity !== "0";
    const rects = [
      ...document.querySelectorAll(".map-btn, .fab, #app .maplibregl-ctrl-attrib:not(.credit-gone)"),
      ...this.map.getContainer().querySelectorAll(".maplibregl-marker"),
    ]
      .filter(seen)
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width && r.height && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom)
      .map((r) => ({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }));
    const sheet = document.querySelector("#app > .sheet")?.getBoundingClientRect();
    if (sheet && sheet.top > box.top && sheet.top < box.bottom) for (let x = 0; x < box.width; x += 96) rects.push({ x, y: sheet.top - box.top - 8, w: 96, h: 40 });
    // The map's own edges: a label that would run off the screen moves or drops instead. The strips sit just
    // inside the edge, where tiles are always loaded.
    const top = safeTop();
    for (let x = 0; x < box.width; x += 96) rects.push({ x, y: top, w: 96, h: 1 }, { x, y: box.height - 1, w: 96, h: 1 });
    for (let y = 0; y < box.height; y += 96) rects.push({ x: 0, y, w: 1, h: 96 }, { x: box.width - 1, y, w: 1, h: 96 });
    const key = rects.map((r) => [r.x, r.y, r.w, r.h].map(Math.round).join(",")).join(";");
    if (key === this.koKey) return false;
    this.koKey = key;
    const pad = 16;
    const features = rects.map((r) => {
      const w = Math.ceil((r.w + pad) / 8) * 8;
      const hh = Math.ceil((r.h + pad) / 8) * 8;
      const id = `ko-${w}x${hh}`;
      if (!this.map.hasImage(id)) this.map.addImage(id, { width: w, height: hh, data: new Uint8Array(w * hh * 4) });
      const c = this.map.unproject([r.x + r.w / 2, r.y + r.h / 2]);
      return { type: "Feature" as const, properties: { img: id }, geometry: { type: "Point" as const, coordinates: [c.lng, c.lat] } };
    });
    src.setData({ type: "FeatureCollection", features });
    return true;
  }
  private addKeepout() {
    const m = this.map;
    if (!m.hasImage("ko-route")) m.addImage("ko-route", { width: 16, height: 16, data: new Uint8Array(16 * 16 * 4) });
    for (const [id, source] of [["trip-keepout", "trip"], ["focus-keepout", "focus"]] as const)
      m.addLayer({
        id,
        type: "symbol",
        source,
        filter: ["==", ["geometry-type"], "LineString"],
        layout: { "symbol-placement": "line", "symbol-spacing": 12, "icon-image": "ko-route", "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": false },
        paint: { "icon-opacity": 0 },
      });
    m.addSource("keepout", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    // The Trambus line on the network map: shields and labels give way to it as to a trip's route.
    if (m.getSource("bus-lines"))
      m.addLayer({
        id: "net-keepout",
        type: "symbol",
        source: "bus-lines",
        minzoom: 13,
        filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "brt"], true]],
        layout: { "symbol-placement": "line", "symbol-spacing": 12, "icon-image": "ko-route", "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": false },
        paint: { "icon-opacity": 0 },
      });
    m.addLayer({
      id: "keepout",
      type: "symbol",
      source: "keepout",
      layout: { "icon-image": ["get", "img"], "icon-allow-overlap": true, "icon-ignore-placement": false, "icon-padding": 0 },
      paint: { "icon-opacity": 0 },
    });
    // Placement runs from the top layer down: our reserved space first, then the line's end names (which
    // find a free side of their dot), then the routes, then everything else.
    if (m.getLayer("focus-ends")) m.moveLayer("focus-ends", "keepout");
    this.koKey = "";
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
        // The same name as the sheet shows, in the map's language.
        properties: { stop: i, name: nameOf(s.n, this.lang) },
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
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["boolean", ["get", "end"], false], 6, 2], 13, ["case", ["boolean", ["get", "end"], false], 7, 2.6], 16, ["case", ["boolean", ["get", "end"], false], 9, 6]],
        "circle-color": ["case", ["boolean", ["get", "end"], false], ["get", "colour"], P.stop],
        "circle-stroke-color": ["case", ["boolean", ["get", "end"], false], P.stop, ["get", "colour"]],
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 11, ["case", ["boolean", ["get", "end"], false], 2, 1.25], 16, ["case", ["boolean", ["get", "end"], false], 2, 3]],
        "circle-opacity": BETWEEN_STOPS,
        "circle-stroke-opacity": BETWEEN_STOPS,
      },
    });
    // The line's 2 ends, named, in the same placement as every other label.
    m.addLayer({
      id: "focus-ends",
      type: "symbol",
      source: "focus",
      filter: ["all", ["==", ["geometry-type"], "Point"], ["boolean", ["get", "end"], false]],
      layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Medium"], "text-size": 13, "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": 1, "text-max-width": 10 },
      paint: { "text-color": P.ink, "text-halo-color": P.paper, "text-halo-width": 1.5 },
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
    // The other trips: a full-width grey route with a paper edge, so it reads as a second way, not a smudge.
    m.addLayer({
      id: "trip-alt-casing",
      type: "line",
      source: "trip-alt",
      filter: ["==", ["get", "kind"], "ride"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.paper, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 16, 11] },
    });
    m.addLayer({
      id: "trip-alt-ride",
      type: "line",
      source: "trip-alt",
      filter: ["==", ["get", "kind"], "ride"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": this.dark ? "#8a939c" : "#8d969e", "line-opacity": 0.9, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 8] },
    });
    // Planned trip: walking is dotted, riding is the line colour. Each dot sits on a slightly bigger one in
    // the casing colour, so a walk along a bus line reads as dots on the line, not a smudge in it (dash
    // lengths are in line widths: 6.4 px apart at either width, so the two patterns line up).
    const halo = { "line-color": P.casing, "line-width": 7, "line-dasharray": [0, 6.4 / 7] };
    m.addLayer({ id: "trip-walk-halo", type: "line", source: "trip", filter: ["==", ["get", "kind"], "walk"], layout: { "line-cap": "round", "line-join": "round" }, paint: halo });
    m.addLayer({
      id: "trip-walk",
      type: "line",
      source: "trip",
      filter: ["==", ["get", "kind"], "walk"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": P.walk, "line-width": 4, "line-dasharray": [0, 1.6] },
    });
    // On Ride: from the rider to the stop, redrawn as they walk (on every trip, the Trambus too).
    m.addSource("me-walk", { type: "geojson", data: this.meWalk ?? empty() });
    m.addLayer({ id: "me-walk-halo", type: "line", source: "me-walk", layout: { "line-cap": "round", "line-join": "round" }, paint: halo });
    m.addLayer({
      id: "me-walk",
      type: "line",
      source: "me-walk",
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
      paint: { "line-color": ["get", "colour"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 8.5] },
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
        // A whole-city view shows the route as a clean stroke: the stops between fade in from street level.
        "circle-opacity": BETWEEN_STOPS,
        "circle-stroke-opacity": BETWEEN_STOPS,
      },
    });
    // Walks drawn over the ride line, so where the walk meets the stop shows.
    for (const id of ["trip-walk-halo", "trip-walk", "me-walk-halo", "me-walk"]) m.moveLayer(id, "trip-stops");
    this.addKeepout();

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
    // The routes on screen: a tag may cover a little of one (its tail sits on its own), but prefers clear map.
    const m = this.map;
    const segs: number[][] = [];
    for (const f of [...(this.lastTrip?.features ?? []), ...(this.lastAlt?.features ?? [])])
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

  private callouts: { mk: maplibregl.Marker; path: LngLat[]; on: boolean; f?: number; side?: "up" | "down" }[] = [];
  private clearMarkers() {
    this.markers.forEach((mk) => this.gone(mk));
    this.markers = [];
    this.callouts = [];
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
    this.lastAlt = { type: "FeatureCollection", features: alts.flatMap((a) => this.tripLines(a)) };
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
        const coords = this.walkLine(j, li);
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

  /** Walk leg `li` of a trip as drawn: on its streets, ending on the stop (or the place) itself, and at a stop
   *  on the bus's road, along the road to level with it, then across. */
  private walkLine(j: Journey, li: number): LngLat[] {
    const leg = j.legs[li];
    if (leg.kind !== "walk") return [];
    let coords = [...(leg.path ?? [leg.from, leg.to])];
    if (dist(coords.at(-1)!, leg.to) > 3) coords.push(leg.to);
    if (dist(coords[0], leg.from) > 3) coords.unshift(leg.from);
    coords = endAtStop(coords);
    const next = j.legs[li + 1], prev = j.legs[li - 1];
    if (next?.kind === "ride") {
      const v = this.net.lines[next.line].variants[next.variant];
      coords = crossToStop(coords, v.shape, v.along[next.board]);
    }
    if (prev?.kind === "ride") {
      const v = this.net.lines[prev.line].variants[prev.variant];
      coords = crossToStop(coords, v.shape, v.along[prev.alight], false);
    }
    return coords;
  }

  /** A trip's walks and rides as lines (no stops or labels): for the faint alternatives. */
  private tripLines(j: Journey): GeoJSON.Feature[] {
    return j.legs.map((leg, li) => {
      if (leg.kind === "walk") return { type: "Feature", properties: { kind: "walk" }, geometry: { type: "LineString", coordinates: this.walkLine(j, li) } };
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



function pin(kind: "origin" | "dest", label?: string) {
  const el = document.createElement("div");
  el.className = `pin pin-${kind}`;
  if (label) el.title = label;
  // The destination is a pin whose point sits on the spot (the marker is anchored at its bottom).
  // The start: the same punched round mark as in the fields, outlined so it reads on any map.
  if (kind === "origin")
    el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="var(--surface)" stroke="var(--origin)" stroke-width="4.5"/></svg>';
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
/** The phone's status-bar inset (custom properties keep env() unresolved, so it's measured once). */
let safeTopPx: number | undefined;
function safeTop() {
  if (safeTopPx === undefined) {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;visibility:hidden;padding-top:var(--safe-top)";
    document.body.append(probe);
    safeTopPx = parseFloat(getComputedStyle(probe).paddingTop) || 0;
    probe.remove();
  }
  return safeTopPx;
}
/**
 * The one label on the map: a rounded tag with a short tail onto its spot. Strong (dark) for the one thing
 * that matters on the screen, plain (white) for names, quiet for what not to do. It may carry line badges.
 */
function chip(kind: "strong" | "plain" | "quiet", title: string, o: { badges?: { ref: string; colour: string }[]; sub?: string | Node; tag?: "div" | "button" } = {}) {
  const el = document.createElement(o.tag ?? "div");
  el.className = `map-chip map-chip-${kind}`;
  const body = document.createElement("span");
  body.className = "map-chip-body";
  const top = document.createElement("span");
  top.className = "map-chip-top";
  const b = document.createElement("strong");
  b.textContent = title;
  top.append(b);
  for (const x of o.badges ?? []) top.append(lineChip(x.ref, x.colour));
  body.append(top);
  if (o.sub) {
    const u = document.createElement("span");
    u.className = "map-chip-sub";
    u.append(o.sub);
    body.append(u);
  }
  el.append(body);
  return el;
}
/** A line's badge on the map: its number on its colour, the Trambus as its glyph. */
function lineChip(ref: string, colour: string) {
  const f = badgeFill(colour);
  const b = document.createElement("b");
  b.className = "map-line";
  b.style.setProperty("--c", f.bg);
  b.style.setProperty("--t", f.text);
  if (ref === "Trambus" || ref === "BHNS") {
    b.innerHTML = `<span class="icon icon-trambus" aria-hidden="true">${TRAMBUS}</span>`;
    b.setAttribute("role", "img");
    b.setAttribute("aria-label", "Trambus");
  } else b.textContent = ref;
  return b;
}
/** The boarding stop: a 32px circle in the line's colour, a white ring, a white bus. */
export function boardPin(colour: string) {
  const el = document.createElement("div");
  el.className = "board-pin";
  el.style.setProperty("--c", badgeFill(colour).bg);
  el.innerHTML = STOP_GLYPH;
  return el;
}
function badge(text: string, colour: string, kind: "board" | "alight") {
  // Where you get on: the line's own badge over the stop. Where you get off, or a stop's page: its name.
  const el = kind === "board" ? chip("plain", "", { badges: [{ ref: text, colour }] }) : chip("plain", text);
  el.classList.add("stop-badge", `stop-badge-${kind}`);
  el.title = text;
  return el;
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
