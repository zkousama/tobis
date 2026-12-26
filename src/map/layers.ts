// Our layers over the basemap: the network, a line or a stop's lines, a trip and the other trips on offer,
// and the walk to the stop on Ride. Empty until something is shown.
import type { Map as MLMap } from "maplibre-gl";
import { nameOf, type Network } from "../network.ts";
import { BETWEEN_STOPS, INK } from "./look.ts";

export type FC = GeoJSON.FeatureCollection;
export const empty = (): FC => ({ type: "FeatureCollection", features: [] });

export function addLayers(m: MLMap, net: Network, lang: string, dark: boolean, meWalk?: FC) {
  const P = INK[dark ? "dark" : "light"];
  const linesFC: FC = {
    type: "FeatureCollection",
    features: net.lines.flatMap((l, li) =>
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
    features: net.stops.map((s, i) => ({
      type: "Feature" as const,
      id: i,
      // The same name as the sheet shows, in the map's language.
      properties: { stop: i, name: nameOf(s.n, lang) },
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
    paint: { "line-color": dark ? "#8a939c" : "#8d969e", "line-opacity": 0.9, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 8] },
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
  m.addSource("me-walk", { type: "geojson", data: meWalk ?? empty() });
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
}
