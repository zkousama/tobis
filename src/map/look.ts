// How the map is drawn: the basemap in our colours, and the inks for what goes on top of it.
import type maplibregl from "maplibre-gl";
import { layers, namedFlavor } from "@protomaps/basemaps";

// Map colours: Protomaps' neutral base with bluer water; lines in their own colours.
export const INK = {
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

/**
 * The basemap's layers, with 2 changes: streets, towns and districts are named in one script (the
 * language's, else their own), so no stacked Latin, Tifinagh and Arabic labels crowd the route; and junk
 * shop names (wifi passwords, phone numbers) are left out.
 */
export function baseLayers(lang: string, dark: boolean) {
  const L = layers("protomaps", baseFlavor(dark), { lang: lang === "ar" ? "ar" : lang }) as maplibregl.LayerSpecification[];
  const name = ["coalesce", ["get", "name"], ""];
  // OSM's plain name is often all 3 scripts in one string, so it comes last.
  const one = lang === "ar" ? ["coalesce", ["get", "name:ar"], ["get", "name:fr"], name] : ["coalesce", ["get", `name:${lang === "fr" ? "fr" : "en"}`], ["get", "name:fr"], ["get", "name:en"], name];
  const junk = ["any", ...["wifi", "(", "tel", "+212", "www", "http", "@"].map((w) => ["in", w, ["downcase", name]])];
  for (const l of L) {
    if (l.type !== "symbol") continue;
    if (l.id.startsWith("places_")) l.layout = { ...l.layout, "text-field": one as maplibregl.ExpressionSpecification };
    if (l.id.startsWith("roads_labels")) {
      l.layout = { ...l.layout, "text-field": one as maplibregl.ExpressionSpecification, "text-size": l.id.endsWith("major") ? 13 : 12 };
      // Dark: light grey on a near-black halo, so street names read over the dark buildings too.
      if (dark) l.paint = { ...l.paint, "text-color": "#c3cad1", "text-halo-color": "#111417", "text-halo-width": 1.5 };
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
      if (!dark) l.paint = { ...l.paint, "line-color": "#ffffff" };
    }
  }
  return L;
}

/** A route's stops between its ends: hidden when the whole city shows, faded in by street level. */
export const BETWEEN_STOPS: maplibregl.ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 11.8, ["case", ["boolean", ["get", "end"], false], 1, 0], 12.6, 1];
