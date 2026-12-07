import maplibregl, { type GeoJSONSource, type Map as MLMap, type MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { PMTiles, Protocol } from "pmtiles";
import { RangeOrWholeSource } from "./tilesource.ts";
import { isDark, onThemeChange } from "./theme.ts";
import { badgeFill, visible } from "./ui/colour.ts";
import { STOP_GLYPH } from "./ui/dom.ts";
import tramSvg from "../node_modules/@tabler/icons/icons/outline/train.svg?raw";
import buildingSvg from "../node_modules/@tabler/icons/icons/outline/building.svg?raw";
import { layers, namedFlavor } from "@protomaps/basemaps";
// The package only exports its source entry, so point at the built file directly.
import rtlPluginUrl from "../node_modules/@mapbox/mapbox-gl-rtl-text/dist/mapbox-gl-rtl-text.js?url";
import type { LngLat } from "./geo.ts";
import { bearing, clearOf, dist, projectNear, projectOnLine, sliceLine } from "./geo.ts";
import { nameOf, type Network } from "./network.ts";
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
          // The close-up's callouts are placed again after any move (a zoom-out, the rider's pan).
          this.map.on("moveend", () => this.closeOn && this.closePlaced && this.closePlace());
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
      ...document.querySelectorAll(".map-btn, .fab, .close-back, .close-bar, #app .maplibregl-ctrl-attrib:not(.credit-gone)"),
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
    const key = (this.closeOn ? "c" : "") + rects.map((r) => [r.x, r.y, r.w, r.h].map(Math.round).join(",")).join(";");
    if (key === this.koKey) return false;
    this.koKey = key;
    // Labels in the tilted close-up grow towards the viewer, so they keep a wider berth there.
    // Under the tilt MapLibre shrinks a far symbol's box (about 0.84 at the top), so the reserved space grows
    // by as much.
    const pad = this.closeOn ? 32 : 16;
    const grow = this.closeOn ? 1 / 0.84 : 1;
    const features = rects.map((r) => {
      const w = Math.ceil((r.w * grow + pad) / 8) * 8;
      const hh = Math.ceil((r.h * grow + pad) / 8) * 8;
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

  /** On Ride, the same "Wait here" callout as in the close-up, standing on the stop to walk to. */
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
    this.waitMk = c ? new maplibregl.Marker({ element: closeTag("here", c.text, c.colour, c.badge, c.to), anchor: "bottom" }).setLngLat(c.ll).addTo(this.map) : undefined;
    // The stop across the road, named as in the close-up ("Other direction"), never a bare ring: a rider
    // standing at it sees their dot under the tag.
    this.twinMk = c?.twin ? new maplibregl.Marker({ element: closeTag("other", c.twin.text, undefined, c.twin.badge, c.twin.to), anchor: "bottom" }).setLngLat(c.twin.ll).addTo(this.map) : undefined;
    if (this.waitMk) {
      const marks = [this.waitMk, ...(this.twinMk ? [this.twinMk] : [])];
      this.waitPlace = () => this.placeTags(marks);
      this.map.on("moveend", this.waitPlace);
      requestAnimationFrame(() => this.waitPlace?.());
    }
    // The "Wait here" callout names the line: the small line chip on the stop would say it twice.
    document.body.classList.toggle("has-wait-tag", !!c);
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
    // Planned trip: walking is dotted, riding is the line colour.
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
      paint: { "line-color": ["get", "colour"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 7, 16, 15] },
    });
    m.addLayer({
      id: "trip-ride",
      type: "line",
      source: "trip",
      filter: ["==", ["get", "kind"], "ride"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["coalesce", ["get", "fill"], ["get", "colour"]], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 9] },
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
    // Walks drawn over the ride line, so where the walk meets the stop shows.
    m.moveLayer("trip-walk", "trip-stops");
    m.moveLayer("me-walk", "trip-stops");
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
    // The routes on screen: a label sits beside its route, never on a route (its own or another's).
    const m = this.map;
    const segs: number[][] = [];
    for (const f of [...(this.lastTrip?.features ?? []), ...(this.lastAlt?.features ?? [])])
      if (f.geometry.type === "LineString" && f.properties?.kind === "ride") {
        const pts = (f.geometry.coordinates as [number, number][]).map((p) => m.project(p));
        for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y]);
      }
    const onRoute = (r: DOMRect) => segs.some(([x1, y1, x2, y2]) => segRect(x1, y1, x2, y2, r.left - 4, r.top - 4, r.right + 4, r.bottom + 4));
    // Spots along the route, the middle first; at each, beside the route (right, left), then above, below.
    const spots = [0.5, ...Array.from({ length: 9 }, (_, i) => [0.5 - (i + 1) * 0.05, 0.5 + (i + 1) * 0.05]).flat()];
    for (const c of order) {
      const el = c.mk.getElement();
      el.style.translate = "";
      const w0 = el.getBoundingClientRect().width, h0 = el.getBoundingClientRect().height;
      const sides: [number, number][] = [[w0 / 2 + 12, h0 / 2 + 6], [-(w0 / 2 + 12), h0 / 2 + 6], [0, 0], [0, h0 + 18]];
      const at = (f: number) => c.path[Math.min(c.path.length - 1, Math.floor(c.path.length * f))];
      let best: { f: number; side: [number, number]; cost: number } | undefined;
      search: for (const f of spots) {
        c.mk.setLngLat(at(f));
        for (const side of sides) {
          el.style.translate = `${side[0]}px ${side[1]}px`;
          const r = el.getBoundingClientRect();
          if (r.left < box.left + 8 || r.right > box.right - 8 || r.top < box.top || r.bottom > box.bottom) continue;
          const cost = overlap(r) + (onRoute(r) ? 5000 : 0);
          if (!best || cost < best.cost) best = { f, side, cost };
          if (cost === 0) break search;
        }
      }
      // A clear spot always; the chosen trip's label also on the least crowded spot when none is clear.
      // Off screen everywhere, it's hidden: half a label over a button helps nobody.
      const show = !!best && (best.cost === 0 || c.on);
      if (best) {
        c.mk.setLngLat(at(best.f));
        el.style.translate = `${best.side[0]}px ${best.side[1]}px`;
      }
      el.style.visibility = show ? "" : "hidden";
      if (show) placed.push(el.getBoundingClientRect());
      el.style.zIndex = c.on ? "2" : "1";
    }
  }

  private callouts: { mk: maplibregl.Marker; path: LngLat[]; on: boolean }[] = [];
  private clearMarkers() {
    this.setNearStops([]);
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
    const at = this.closeOn ? this.closeStartLl : this.startLl;
    el.style.display = at && this.meLl && dist(this.meLl, at) < 40 ? "none" : "";
  }
  private closeStartLl?: LngLat;
  private closePlaced = false;
  private closeFramed: LngLat[] = [];
  /** Places the close-up's callouts; if "Wait here" only fits beside the route with the street slid over, slides it once. */
  private closePlace() {
    if (!this.closeOn) return;
    const need = this.placeTags(this.closeMarks, this.closeBar?.getBoundingClientRect().height ?? 88);
    // Only if every framed point stays on screen after the slide.
    const ok = need && this.closeFramed.every((p) => {
      const q = this.map.project(p);
      return q.x - need > 16 && q.x - need < this.map.getContainer().clientWidth - 16;
    });
    if (ok && !this.closePanned) {
      this.closePanned = true;
      this.map.panBy([need, 0], { duration: motion(300) });
    }
  }
  private closePanned = false;
  private yieldStart() {
    const el = this.startMk?.getElement();
    if (!el) return;
    // Where the start and the boarding stop touch on screen, the start's ring steps to the stop's edge (away
    // from it, on the start's own side): both marks show, as in the From field and on the stop.
    el.style.translate = "";
    el.style.visibility = "";
    if (this.startLl && this.boardLl && !this.closeOn) {
      const a = this.map.project(this.startLl), b = this.map.project(this.boardLl);
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < 30) {
        const ux = d > 0.5 ? (a.x - b.x) / d : -0.7, uy = d > 0.5 ? (a.y - b.y) / d : -0.7;
        el.style.translate = `${b.x + ux * 30 - a.x}px ${b.y + uy * 30 - a.y}px`;
      }
    }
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
        // The walk ends on the stop (or the destination) itself, not at the street corner nearest it.
        const coords = [...(leg.path ?? [leg.from, leg.to])];
        if (dist(coords.at(-1)!, leg.to) > 3) coords.push(leg.to);
        if (dist(coords[0], leg.from) > 3) coords.unshift(leg.from);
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
        features.push({ type: "Feature", properties: { kind: "stop", colour, stop: v.stops[i] }, geometry: { type: "Point", coordinates: this.net.stops[v.stops[i]].ll } });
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
    // Walks drawn beside the bus lines, not on them.
    const rides = features.filter((f) => f.properties?.kind === "ride").map((f) => (f.geometry as GeoJSON.LineString).coordinates as LngLat[]);
    for (const f of features) if (f.properties?.kind === "walk") (f.geometry as GeoJSON.LineString).coordinates = clearOf((f.geometry as GeoJSON.LineString).coordinates as LngLat[], rides);
    this.lastTrip = { type: "FeatureCollection", features };
    src?.setData(this.lastTrip);
    // Frame the other trips too, so their stops are on screen.
    for (const f of this.lastAlt?.features ?? []) if (f.geometry.type === "LineString") f.geometry.coordinates.forEach((c) => bounds.extend(c as [number, number]));
    if (!bounds.isEmpty()) this.fit(bounds);
    this.yieldStart();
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
    this.focusMk?.remove();
    this.focusName?.remove();
    this.focusMk = ll ? new maplibregl.Marker({ element: boardPin(colour), anchor: "center" }).setLngLat(ll).addTo(this.map) : undefined;
    // The stop named on its map, in the trip's stop label style.
    this.focusName = ll && name ? new maplibregl.Marker({ element: badge(name, colour, "alight"), anchor: "bottom", offset: [0, -16] }).setLngLat(ll).addTo(this.map) : undefined;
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
    // A landmark has its own dot, with a building glyph, and its name on a short leader. One that stands
    // where the trip starts (within about 24px on screen) becomes the start's second line instead: one dot,
    // one label.
    const atStart = (l: { ll: LngLat }) => c.start !== undefined && dist(l.ll, c.start.ll) < 12;
    for (const l of c.landmarks) {
      if (atStart(l)) continue;
      const dot = document.createElement("div");
      dot.className = "close-lm-dot";
      dot.innerHTML = buildingSvg;
      this.closeMark(l.ll, dot, "center");
      this.closeMark(l.ll, closeTag("place", l.text));
    }
    if (c.start) {
      const merged = c.landmarks.find(atStart);
      const tag = closeTag("start", c.start.text, undefined, undefined, merged?.text);
      if (merged) tag.querySelector(".close-sub")?.insertAdjacentHTML("afterbegin", buildingSvg);
      this.closeMark(c.start.ll, tag);
      // The start's own mark, as on the trip map and in the From field; the rider's dot steps aside for it.
      this.closeMark(c.start.ll, pin("origin"), "center");
      this.closeStartLl = c.start.ll;
    }
    this.closeMark(c.ll, closeTag("here", c.text, c.colour, c.badge, c.to));
    this.closeMark(c.ll, boardPin(c.colour), "center");
    if (fc && c.landmarks.length) this.markLandmarks(fc, c.landmarks.map((l) => l.ll));
    // Nothing to read below but the one thing to do next: Start trip, in a bar.
    if (c.go) {
      const bar = document.createElement("div");
      bar.className = "close-bar";
      const goBtn = document.createElement("button");
      goBtn.className = "btn btn-primary";
      if (c.go.icon) goBtn.append(c.go.icon);
      goBtn.append(c.go.text);
      goBtn.onclick = c.go.onclick;
      bar.append(goBtn);
      document.getElementById("app")?.append(bar);
      this.closeBar = bar;
    }
    document.body.classList.add("in-close-up");
    this.syncMe();
    // Street names drawn over the buildings, still placed after our reserved space; at the tilt they face
    // the screen so they stay readable.
    for (const id of ["roads_labels_minor", "roads_labels_major"])
      if (m.getLayer(id)) {
        m.moveLayer(id, "trip-stops");
        m.setLayoutProperty(id, "text-pitch-alignment", "viewport");
        m.setLayoutProperty(id, "text-size", id.endsWith("major") ? 16 : 15);
      }
    if (c.path && c.path.length > 1) this.driveIn(c.path, c.colour, c.badge, c.hd);
    const back = document.createElement("button");
    back.className = "close-back";
    back.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    back.append(c.back);
    back.onclick = () => this.endCloseUp();
    this.closeAway = c.onBack;
    this.map.getContainer().append(back);
    this.closeBack = back;
    // Looking the way the bus goes: the stop is on the right, as it is in the street.
    // The stop low enough that both callouts fit above it, the Start bar below with no empty band.
    // Framed on what matters: the stop, the other side's stop, the start when it's close, the landmarks and
    // where the bus stops; tilted 40°, so the street has depth but its names stay readable.
    const fb = new maplibregl.LngLatBounds(c.ll, c.ll);
    this.closeFramed = [c.ll, ...(c.twin ? [c.twin.ll] : []), ...(c.start && dist(c.start.ll, c.ll) < 150 ? [c.start.ll] : [])];
    if (c.twin) fb.extend(c.twin.ll);
    if (c.start && dist(c.start.ll, c.ll) < 150) fb.extend(c.start.ll);
    c.landmarks.forEach((l) => fb.extend(l.ll));
    if (c.path?.length) fb.extend(c.path.at(-1)!);
    const bar = this.closeBar?.getBoundingClientRect().height ?? 88;
    this.clearPadding();
    // Facing the way the bus goes, the stop is on the right of the road: its "Wait here" card leans right,
    // so the frame keeps the card's width free on that side (the stop at most W − 16 − (card − 16)).
    const card = document.querySelector(".close-here .close-label")?.getBoundingClientRect().width ?? 160;
    const cam = m.cameraForBounds(fb, { bearing: c.hd, padding: { top: 168, bottom: bar + 32, left: 40, right: Math.max(40, card) }, maxZoom: 19.5 });
    // The fit above is computed flat; once tilted, zoom out once if anything framed fell outside. Then each
    // landmark's name finds a side of its dot clear of the other callouts: above, below, then beside.
    m.once("moveend", () => {
      if (!this.closeOn) return;
      const box = { top: 168, bottom: m.getContainer().clientHeight - bar - 32, left: 40, right: m.getContainer().clientWidth - 40 };
      const pts = [c.ll, ...(c.twin ? [c.twin.ll] : []), ...c.landmarks.map((l) => l.ll), ...(c.start && dist(c.start.ll, c.ll) < 150 ? [c.start.ll] : [])].map((p) => m.project(p));
      const place = () => {
        this.closePlaced = true;
        this.closePlace();
      };
      if (pts.some((p) => p.y < box.top || p.y > box.bottom || p.x < box.left || p.x > box.right)) {
        m.once("moveend", place);
        m.easeTo({ zoom: m.getZoom() - 0.6, duration: motion(400) });
      } else place();
    });
    // Registered before the move: with reduced motion the move ends at once.
    m.easeTo({ ...cam, zoom: Math.min(cam?.zoom ?? 19.5, 19.5), pitch: 40, bearing: c.hd, duration: motion(1200) });
  }
  /**
   * Every callout of the close-up (and Ride's), placed after the camera settles: its card leans to the side
   * of its point away from the route, clears the route and the walk by 8px and the other cards by 6px,
   * stays 16px inside the screen, and only then lifts on a taller pole. The pole always stands on its point.
   */
  private placeTags(marks: maplibregl.Marker[], bottomBar = 0): number {
    let need = 0; // how far the map would have to slide sideways for "Wait here" to fit on its free side
    const m = this.map;
    const W = m.getContainer().clientWidth, H = m.getContainer().clientHeight;
    const top = safeTop() + 64, bottom = H - bottomBar - 16;
    // The route and the walk on screen, as segments.
    const segs: [number, number, number, number, string][] = [];
    for (const f of this.lastTrip?.features ?? [])
      if (f.geometry.type === "LineString") {
        const pts = (f.geometry.coordinates as [number, number][]).map((p) => m.project(p));
        for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, String(f.properties?.kind)]);
      }
    const segHits = (r: DOMRect, pad: number, kinds: string[]) => segs.some(([x1, y1, x2, y2, k]) => kinds.includes(k) && segRect(x1, y1, x2, y2, r.left - pad, r.top - pad, r.right + pad, r.bottom + pad));
    const placed: DOMRect[] = [];
    const overlaps = (r: DOMRect) => placed.some((o) => r.left < o.right + 12 && o.left < r.right + 12 && r.top < o.bottom + 12 && o.top < r.bottom + 12);
    const tags = marks.map((mk) => mk.getElement()).filter((el) => el.classList.contains("close-tag"));
    // The side of the road the boarding stop is on: buses here stop on the right of their way. From the first
    // stretch of the ride leaving the stop, on screen; the other direction's stop is across from it.
    let kerb = 0;
    const here = tags.find((el) => el.classList.contains("close-here"));
    if (here) {
      const f = here.getBoundingClientRect();
      const hx = (f.left + f.right) / 2, hy = f.bottom;
      let best = Infinity;
      for (const [x1, y1, x2, y2, k] of segs) {
        if (k !== "ride") continue;
        const d = Math.hypot(x1 - hx, y1 - hy);
        const len = Math.hypot(x2 - x1, y2 - y1);
        if (d < best && d < 40 && len > 2) {
          best = d;
          const nx = -(y2 - y1) / len; // x of the right-hand normal on screen, (−dy, dx)/len
          kerb = Math.abs(nx) > 0.35 ? Math.sign(nx) : 0;
        }
      }
    }
    // Most important first: where to wait, the other direction, the start, then the places.
    const rank = (el: HTMLElement) => ["close-here", "close-other", "close-start", "close-place"].findIndex((c) => el.classList.contains(c));
    tags.sort((a, b) => rank(a) - rank(b));
    for (const el of tags) {
      const label = el.querySelector<HTMLElement>(".close-label");
      if (!label) continue;
      el.classList.remove("close-below", "close-end", "close-startside", "close-flip");
      el.style.removeProperty("--dx");
      el.style.removeProperty("--pole");
      el.style.removeProperty("--elbow");
      const base = parseFloat(getComputedStyle(el).getPropertyValue("--pole")) || 24;
      const w = label.getBoundingClientRect().width;
      const foot = el.getBoundingClientRect();
      const fx = (foot.left + foot.right) / 2, fy = foot.bottom;
      // The card goes on its point's own side of the road: where the route runs level with the point
      // (its stub to the stop included), else in the band above it, where the card goes.
      let away = 1;
      const band = (lo: number, hi: number) => {
        const xs: number[] = [];
        for (const [x1, y1, x2, y2, k] of segs) {
          if (k !== "ride") continue;
          for (let f = 0; f <= 1; f += 0.1) {
            const x = x1 + (x2 - x1) * f, y = y1 + (y2 - y1) * f;
            if (y > fy - hi && y < fy - lo && Math.hypot(x - fx, y - fy) > 6) xs.push(x);
          }
        }
        return xs;
      };
      const xs = band(-60, 60).length ? band(-60, 60) : band(24, 200);
      if (xs.length) away = fx >= xs.reduce((a, b) => a + b, 0) / xs.length ? 1 : -1;
      if (kerb && el.classList.contains("close-here")) away = kerb;
      if (kerb && el.classList.contains("close-other")) away = -kerb;
      const lean = Math.max(0, w / 2 - 16);
      const sides = [away * lean, -away * lean, 0];
      const poles = el.classList.contains("close-place") ? [base, base + 12, base + 24] : [base, base + 12, base + 24, base + 36, base + 48, base + 60].filter((p) => p <= Math.max(base, 120));
      const kinds = el.classList.contains("close-start") ? ["ride", "walk"] : ["ride"];
      let chosen: [number, number] = [sides[0], base];
      let bestBad = Infinity;
      // Where the route runs up through the point itself, no lean clears it: then the card stands wholly to
      // one side, joined to its pole by a short elbow.
      const elbow = w / 2 + 16;
      // In order: above on its own side, below on its own side (the stops: where the route leaves upward),
      // beside on an elbow, then the far side. The pole always stands on the point.
      const flips = el.classList.contains("close-here") || el.classList.contains("close-other");
      const cands: [number, boolean][] = [
        [sides[0], false],
        ...(flips ? ([[away * lean, true], [0, true]] as [number, boolean][]) : []),
        [sides[2], false],
        [away * elbow, false],
        [sides[1], false],
        [-away * elbow, false],
        ...(flips ? ([[-away * lean, true]] as [number, boolean][]) : []),
      ];
      let chosenFlip = false;
      search: for (const [dx, flip] of cands)
        for (const pole of flip ? poles.slice(0, 3) : poles) {
          el.classList.toggle("close-flip", flip);
          el.style.setProperty("--dx", `${dx}px`);
          el.style.setProperty("--pole", `${pole}px`);
          const r = label.getBoundingClientRect();
          const bad = (segHits(r, el.classList.contains("close-start") ? 12 : 14, kinds) ? 2 : 0) + (overlaps(r) ? 3 : 0) + (r.left < 16 || r.right > W - 16 || r.top < top || r.bottom > bottom ? 1 : 0);
          if (bad < bestBad) {
            bestBad = bad;
            chosen = [dx, pole];
            chosenFlip = flip;
          }
          if (!bad) break search;
        }
      el.classList.toggle("close-flip", chosenFlip);
      el.style.setProperty("--dx", `${chosen[0]}px`);
      el.style.setProperty("--pole", `${chosen[1]}px`);

      if (bestBad && el.classList.contains("close-here") && lean) {
        // Leaning away from the route, the card spans fx−16 … fx−16+w (or its mirror): slide the map so it fits.
        const shift = away > 0 ? fx - 16 + w - (W - 16) : fx + 16 - w - 16;
        if ((away > 0 && shift > 0) || (away < 0 && shift < 0)) if (Math.abs(shift) <= 140) need = shift;
      }
      // Last, inside the screen: the card slides in, its pole stays on the point.
      const r = label.getBoundingClientRect();
      const shift = r.left < 16 ? 16 - r.left : r.right > W - 16 ? W - 16 - r.right : 0;
      if (shift) el.style.setProperty("--dx", `${chosen[0] + shift}px`);
      // A card set wholly beside its pole gets its elbow, measured once the card is in its final place.
      const dxF = chosen[0] + shift;
      const gap = Math.abs(dxF) - w / 2 + 12; // from the pole to 12px inside the card's near edge
      el.classList.toggle("close-elbow-end", dxF < 0);
      if (gap > 0) el.style.setProperty("--elbow", `${gap}px`);
      placed.push(label.getBoundingClientRect());
    }
    return need;
  }
  private closeMark(ll: LngLat, el: HTMLElement, anchor: "bottom" | "bottom-left" | "center" | "top" | "right" = "bottom") {
    const mk = new maplibregl.Marker({ element: el, anchor, pitchAlignment: "viewport", rotationAlignment: "viewport" }).setLngLat(ll).addTo(this.map);
    this.closeMarks.push(mk);
    return mk;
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
    this.closePlaced = false;
    this.closePanned = false;
    this.closeStartLl = undefined;
    this.syncMe();
    this.closeUpHide(false);
    this.closeAway?.();
    for (const id of ["buildings-3d", "buildings-edge"]) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, "visibility", "none");
    for (const id of ["roads_labels_minor", "roads_labels_major"])
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, "text-pitch-alignment", "auto");
        this.map.setLayoutProperty(id, "text-size", id.endsWith("major") ? 13 : 12);
      }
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
  private driveIn(path: LngLat[], colour: string, busRef = "", parkHd?: number) {
    const el = document.createElement("div");
    el.className = "close-bus";
    el.style.setProperty("--c", badgeFill(colour).bg);
    void busRef; // the callout names the line; the bus carries no number
    // Seen from above, front up: body, one dark windscreen at the front, mirrors, 2 roof hatches.
    el.innerHTML = `<svg viewBox="0 0 28 60" aria-hidden="true"><rect x="0" y="9" width="3" height="6" rx="1.5" fill="var(--c)"/><rect x="25" y="9" width="3" height="6" rx="1.5" fill="var(--c)"/><rect x="2" y="4" width="24" height="54" rx="6" fill="var(--c)" stroke="#fff" stroke-width="2"/><rect x="4" y="5" width="20" height="12" rx="3" fill="#1b2430" opacity=".9"/><rect x="9" y="24" width="10" height="6" rx="1.5" fill="#fff" opacity=".35"/><rect x="9" y="37" width="10" height="6" rx="1.5" fill="#fff" opacity=".35"/></svg>`;
    const legs: number[] = [0];
    for (let i = 1; i < path.length; i++) legs.push(legs[i - 1] + dist(path[i - 1], path[i]));
    const pointAt = (d: number): LngLat => {
      let i = 1;
      while (i < path.length - 1 && legs[i] < d) i++;
      const [a, b] = [path[i - 1], path[i]];
      const f = legs[i] > legs[i - 1] ? Math.min(1, Math.max(0, (d - legs[i - 1]) / (legs[i] - legs[i - 1]))) : 1;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    };
    // Heading along the last 15m driven, not the last little segment (the pull-in curve bends it).
    const at = (d: number): [LngLat, number] => [pointAt(d), bearing(pointAt(Math.max(0, d - 15)), pointAt(Math.max(d, 1)))];
    // The bus pulls up before the stop, at the first spot (30 to 80m back) clear of the walk to the stop,
    // so the walk's crossing stays visible.
    const walks = (this.lastTrip?.features ?? []).filter((f) => f.properties?.kind === "walk" && f.geometry.type === "LineString").map((f) => (f.geometry as GeoJSON.LineString).coordinates as LngLat[]);
    const clear = (p: LngLat) => walks.every((w) => w.every((q, i) => i === 0 || projectOnLine([w[i - 1], q], p).offset >= 10));
    let back = 30;
    while (back < 80 && !clear(pointAt(Math.max(0, legs.at(-1)! - back)))) back += 10;
    const total = Math.max(0, legs.at(-1)! - back);
    const [end, driveHd] = at(total);
    const endHd = parkHd ?? driveHd;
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
    const rides = (this.lastTrip?.features ?? []).filter((f) => f.properties?.kind === "ride").map((f) => (f.geometry as GeoJSON.LineString).coordinates as LngLat[]);
    coords = clearOf(coords, rides);
    this.meWalk = coords.length ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } }] } : empty();
    (this.map.getSource("me-walk") as GeoJSONSource | undefined)?.setData(this.meWalk);
  }
  /** Home's nearby stops: plain dots above the rider's, so a stop a minute away shows beside it. */
  private nearMks: maplibregl.Marker[] = [];
  setNearStops(lls: LngLat[]) {
    this.nearMks.forEach((m) => m.remove());
    this.nearMks = lls.map((ll) => {
      const el = document.createElement("div");
      el.className = "near-stop-dot";
      return new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat(ll).addTo(this.map);
    });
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
export interface CloseUp {
  ll: LngLat;
  hd: number; // the way the bus leaves, degrees from north
  text: string; // "Wait here"
  back: string; // the button that leaves the close-up
  onBack?: () => void;
  badge: string; // the line's ref
  colour: string;
  twin?: { ll: LngLat; text: string; badge?: string }; // the other direction's stop, across the road
  landmarks: { ll: LngLat; text: string; below?: boolean }[];
  path?: LngLat[]; // the route's last stretch into the stop, in travel order: a bus drives it
  start?: { ll: LngLat; text: string }; // where the trip starts, when it's close
  to?: string; // "→ Vallée des Oiseaux": where this stop's bus goes
  twinTo?: string; // "→ El Houda Banques": where the other side's goes
  go?: { text: string; icon?: Node; onclick: () => void }; // "Start trip", in a bar at the bottom
}
// Callouts in the close-up. Where to wait: a card with the line's colour on its start edge, "Wait here" and
// where the bus goes. The other direction: dashed and faded, "Other direction" and where that one goes.
// Places and the start: one-line pills. Each stands on a leader whose foot is the exact spot.
function closeTag(kind: "here" | "other" | "place" | "start", text: string, colour?: string, badge?: string, sub?: string) {
  const el = document.createElement("div");
  el.className = `close-tag close-${kind}`;
  if (colour) {
    const f = badgeFill(colour);
    el.style.setProperty("--c", f.bg);
    el.style.setProperty("--t", f.text);
  }
  const label = document.createElement("div");
  label.className = "close-label";
  const top = document.createElement("div");
  top.className = "close-top";
  if (badge) {
    const b = document.createElement("b");
    b.className = "close-badge";
    if (badge === "Trambus") {
      b.innerHTML = tramSvg;
      b.setAttribute("aria-label", "Trambus");
    }
    else b.textContent = badge;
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
  el.style.setProperty("--c", badgeFill(colour).bg);
  el.innerHTML = STOP_GLYPH;
  return el;
}
function badge(text: string, colour: string, kind: "board" | "alight") {
  const el = document.createElement("div");
  el.className = `stop-badge stop-badge-${kind}`;
  // Black or white text on a fill nudged until it reads (white on the Trambus orange didn't).
  const bc = kind === "board" ? badgeFill(colour) : undefined;
  el.style.setProperty("--c", bc?.bg ?? colour);
  if (bc) el.style.setProperty("--on", bc.text);
  const s = document.createElement("span");
  const name = document.createElement("b"); // the name alone, so a long one can end in "…" without clipping the pointer
  if (text === "Trambus" && kind === "board") {
    name.innerHTML = tramSvg;
    name.setAttribute("aria-label", "Trambus");
  }
  else name.textContent = text;
  s.append(name);
  el.title = text;
  el.append(s);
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
