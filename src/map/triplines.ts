// A trip as lines on the map.
import { crossToStop, dist, endAtStop, sliceLine, type LngLat } from "../geo.ts";
import type { Network } from "../network.ts";
import type { Journey } from "../router.ts";

/** Walk leg `li` of a trip as drawn: on its streets, ending on the stop (or the place) itself, and at a stop
 *  on the bus's road, along the road to level with it, then across. */
export function walkLine(net: Network, j: Journey, li: number): LngLat[] {
  const leg = j.legs[li];
  if (leg.kind !== "walk") return [];
  let coords = [...(leg.path ?? [leg.from, leg.to])];
  if (dist(coords.at(-1)!, leg.to) > 3) coords.push(leg.to);
  if (dist(coords[0], leg.from) > 3) coords.unshift(leg.from);
  coords = endAtStop(coords);
  const next = j.legs[li + 1], prev = j.legs[li - 1];
  if (next?.kind === "ride") {
    const v = net.lines[next.line].variants[next.variant];
    coords = crossToStop(coords, v.shape, v.along[next.board]);
  }
  if (prev?.kind === "ride") {
    const v = net.lines[prev.line].variants[prev.variant];
    coords = crossToStop(coords, v.shape, v.along[prev.alight], false);
  }
  return coords;
}

/** A trip's walks and rides as lines (no stops or labels): for the faint alternatives. */
export function tripLines(net: Network, j: Journey): GeoJSON.Feature[] {
  return j.legs.map((leg, li) => {
    if (leg.kind === "walk") return { type: "Feature", properties: { kind: "walk" }, geometry: { type: "LineString", coordinates: walkLine(net, j, li) } };
    const v = net.lines[leg.line].variants[leg.variant];
    return { type: "Feature", properties: { kind: "ride" }, geometry: { type: "LineString", coordinates: sliceLine(v.shape, v.along[leg.board], v.along[leg.alight]) } };
  });
}
