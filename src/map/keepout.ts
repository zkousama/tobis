import type { GeoJSONSource, Map as MLMap } from "maplibre-gl";

// Everything of ours on the map (the buttons, the credit while it shows, our pins and callouts, a band
// along the sheet's top edge) reserves its space in the map's own label placement: an invisible symbol
// the size of each, placed before any map label. Map labels then move or drop instead of being covered.
// The route does the same along its length (the route-keepout layers).
export class Keepout {
  private map: MLMap;
  private key = "";
  constructor(map: MLMap) {
    this.map = map;
  }
  /** Returns true when the reserved space changed (the map then places its labels again). */
  update(): boolean {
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
    if (key === this.key) return false;
    this.key = key;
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
  /** The layers that hold the space; added again with each new base style. */
  addLayers() {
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
    this.key = "";
  }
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
