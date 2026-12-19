import { badgeFill } from "./colour.ts";
import { t } from "../i18n.ts";
import walkSvg from "../../node_modules/@tabler/icons/icons/outline/walk.svg?raw";
import busSvg from "../../node_modules/@tabler/icons/icons/outline/bus.svg?raw";
import swapSvg from "../../node_modules/@tabler/icons/icons/outline/arrows-up-down.svg?raw";
import locateSvg from "../../node_modules/@tabler/icons/icons/outline/current-location.svg?raw";
import pinSvg from "../../node_modules/@tabler/icons/icons/outline/map-pin.svg?raw";
import backSvg from "../../node_modules/@tabler/icons/icons/outline/chevron-left.svg?raw";
import closeSvg from "../../node_modules/@tabler/icons/icons/outline/x.svg?raw";
import chevronSvg from "../../node_modules/@tabler/icons/icons/outline/chevron-right.svg?raw";
import menuSvg from "../../node_modules/@tabler/icons/icons/outline/menu-2.svg?raw";
import searchSvg from "../../node_modules/@tabler/icons/icons/outline/search.svg?raw";
import placeSvg from "../../node_modules/@tabler/icons/icons/outline/building-store.svg?raw";
import clockSvg from "../../node_modules/@tabler/icons/icons/outline/clock.svg?raw";
import offlineSvg from "../../node_modules/@tabler/icons/icons/outline/cloud-off.svg?raw";
import downloadSvg from "../../node_modules/@tabler/icons/icons/outline/download.svg?raw";
import checkSvg from "../../node_modules/@tabler/icons/icons/outline/check.svg?raw";
import globeSvg from "../../node_modules/@tabler/icons/icons/outline/world.svg?raw";
import infoSvg from "../../node_modules/@tabler/icons/icons/outline/info-circle.svg?raw";
import flagSvg from "../../node_modules/@tabler/icons/icons/outline/flag.svg?raw";
// Kinds of place, for search results.
import kTownSvg from "../../node_modules/@tabler/icons/icons/outline/building-community.svg?raw";
import kAreaSvg from "../../node_modules/@tabler/icons/icons/outline/home.svg?raw";
import kSchoolSvg from "../../node_modules/@tabler/icons/icons/outline/school.svg?raw";
import kHealthSvg from "../../node_modules/@tabler/icons/icons/outline/first-aid-kit.svg?raw";
import kFoodSvg from "../../node_modules/@tabler/icons/icons/outline/tools-kitchen-2.svg?raw";
import kHotelSvg from "../../node_modules/@tabler/icons/icons/outline/bed.svg?raw";
import kBankSvg from "../../node_modules/@tabler/icons/icons/outline/building-bank.svg?raw";
import kWorshipSvg from "../../node_modules/@tabler/icons/icons/outline/building-mosque.svg?raw";
import kAirportSvg from "../../node_modules/@tabler/icons/icons/outline/plane.svg?raw";
import kLeisureSvg from "../../node_modules/@tabler/icons/icons/outline/trees.svg?raw";
import kPoiSvg from "../../node_modules/@tabler/icons/icons/outline/map-pin.svg?raw";
import volumeSvg from "../../node_modules/@tabler/icons/icons/outline/volume.svg?raw";
import volumeOffSvg from "../../node_modules/@tabler/icons/icons/outline/volume-off.svg?raw";
import carSvg from "../../node_modules/@tabler/icons/icons/outline/car.svg?raw";
import bellSvg from "../../node_modules/@tabler/icons/icons/outline/bell-ringing.svg?raw";
import linkSvg from "../../node_modules/@tabler/icons/icons/outline/link.svg?raw";
import arrowSvg from "../../node_modules/@tabler/icons/icons/filled/navigation.svg?raw";
import roadSvg from "../../node_modules/@tabler/icons/icons/outline/road.svg?raw";
import destSvg from "../../node_modules/@tabler/icons/icons/filled/map-pin.svg?raw";
import whatsappSvg from "../../node_modules/@tabler/icons/icons/outline/brand-whatsapp.svg?raw";
import repeatSvg from "../../node_modules/@tabler/icons/icons/outline/repeat.svg?raw";
import caretDownSvg from "../../node_modules/@tabler/icons/icons/outline/chevron-down.svg?raw";
import caretUpSvg from "../../node_modules/@tabler/icons/icons/outline/chevron-up.svg?raw";

type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, unknown> & { class?: string; style?: string };

/** Small element builder: h("div", { class: "x", onclick }, child, ...). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs)
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
      else if (k in el && k !== "style" && k !== "class" && !k.startsWith("aria-") && !k.startsWith("data-")) (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k === "class" ? "class" : k, v === true ? "" : String(v));
    }
  append(el, children);
  return el;
}
function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }
}

// GitHub's mark (filled, unlike the line icons), used only to link to the code.
const ghMark = () => {
  const s = document.createElement("span");
  s.className = "icon";
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
  return s;
};
// Icons: Tabler Icons (MIT, tabler.io/icons), one set drawn on the same 24px grid with the
// same 2px rounded stroke. Only these are bundled. Arrows that point along the reading
// direction flip in Darija.
export const TRAMBUS =
  '<svg viewBox="0 0 32 24">' +
  '<path fill="currentColor" fill-rule="evenodd" d="M3.5 5H25c3.3 0 5.5 2.6 5.5 6v4.5a2 2 0 0 1-2 2h-1.5a3 3 0 0 0-6 0h-10a3 3 0 0 0-6 0h-0.5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3.6 7.3h20v4.2h-20zM25.2 7.3h.5c1.9 0 3.3 1.9 3.5 4.9h-4zM3.6 13.3h25.1v1.3H3.6z"/><circle fill="currentColor" cx="7.5" cy="17.5" r="2.1"/><circle fill="currentColor" cx="24" cy="17.5" r="2.1"/></svg>';
const tabler = (raw: string, cls = "icon") => () => {
  const s = document.createElement("span");
  s.className = cls;
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = raw.replace(/\s(width|height|class)="[^"]*"/g, "");
  return s;
};
// Where a trip starts: a solid round mark with its centre punched out, the partner of the
// destination's filled pin (same weight, same hole; the background shows through in any theme).
const originMark = () => {
  const s = document.createElement("span");
  s.className = "icon icon-origin";
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = '<svg viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM12 8.6a3.4 3.4 0 1 1 0 6.8a3.4 3.4 0 1 1 0-6.8z"/></svg>';
  return s;
};
// "Towards": a small filled heading mark, like a navigation arrow seen from above, rather than the
// font's "→". Points the other way in Darija.
const towardMark = () => {
  const s = document.createElement("span");
  s.className = "icon icon-toward flip-rtl";
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M5.4 4.3c0-.9 1-1.5 1.8-1l13 7.6c.8.5.8 1.7 0 2.2l-13 7.6c-.8.5-1.8-.1-1.8-1v-.2l2.2-7.5-2.2-7.5z"/></svg>';
  return s;
};
/** "Towards" a place: the heading mark, then the name (already made unbreakable where it should be). */
export function towardEl(name: string) {
  // A word joiner first: the mark and the name's first word stay on one line (Safari would break between them).
  return h("span", { class: "toward" }, towardMark(), h("bdi", null, `\u2060${name}`));
}
/** A stop: the bus seen from the front, the same glyph as in the map's stop disc. */
export const STOP_GLYPH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 17h-1v-11a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v11h-1M6 13h12M6 9h12M8 17a1 1 0 1 0 2 0a1 1 0 1 0-2 0M14 17a1 1 0 1 0 2 0a1 1 0 1 0-2 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const stopMark = () => {
  const s = document.createElement("span");
  s.className = "icon icon-stop";
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = STOP_GLYPH;
  return s;
};
export const icon = {
  github: ghMark,
  origin: originMark,
  toward: towardMark,
  walk: tabler(walkSvg),
  bus: tabler(busSvg),
  swap: tabler(swapSvg),
  locate: tabler(locateSvg),
  pin: tabler(pinSvg),
  back: tabler(backSvg, "icon flip-rtl"),
  close: tabler(closeSvg),
  chevron: tabler(chevronSvg, "icon flip-rtl"),
  menu: tabler(menuSvg),
  search: tabler(searchSvg),
  stop: stopMark,
  place: tabler(placeSvg),
  clock: tabler(clockSvg),
  offline: tabler(offlineSvg),
  download: tabler(downloadSvg),
  check: tabler(checkSvg),
  globe: tabler(globeSvg),
  info: tabler(infoSvg),
  flag: tabler(flagSvg),
  volume: tabler(volumeSvg),
  kTown: tabler(kTownSvg),
  kArea: tabler(kAreaSvg),
  kSchool: tabler(kSchoolSvg),
  kHealth: tabler(kHealthSvg),
  kFood: tabler(kFoodSvg),
  kHotel: tabler(kHotelSvg),
  kBank: tabler(kBankSvg),
  kWorship: tabler(kWorshipSvg),
  kAirport: tabler(kAirportSvg),
  kLeisure: tabler(kLeisureSvg),
  kPoi: tabler(kPoiSvg),

  volumeOff: tabler(volumeOffSvg),
  car: tabler(carSvg),
  bell: tabler(bellSvg),
  link: tabler(linkSvg),
  arrow: tabler(arrowSvg), // "Démarrer": the navigation arrowhead, like a maps app's Start
  road: tabler(roadSvg),
  dest: tabler(destSvg, "icon icon-dest"), // where you're going: a filled pin
  whatsapp: tabler(whatsappSvg),
  repeat: tabler(repeatSvg),
  // The Trambus: a long, sleek bus (rounded nose, one band of glass, a stripe), filled to match a line
  // number's weight in a badge, a third longer than it is tall. Sized by --tb.
  tram: tabler(TRAMBUS, "icon icon-trambus"),
  caretDown: tabler(caretDownSvg),
  caretUp: tabler(caretUpSvg),
};


/** A line number in the operator's own colour, readable on any background. */
export function lineBadge(ref: string, colour: string, size: "sm" | "md" | "lg" = "md") {
  const { bg, text } = badgeFill(colour);
  // The Trambus is its glyph, at the same size as a number badge, in every language.
  if (ref === "BHNS") return h("span", { class: `badge badge-${size} badge-brt`, style: `--c:${bg};--t:${text}`, role: "img", "aria-label": "Trambus" }, icon.tram());
  const label = ref.startsWith("GT") ? "Grand taxi" : ref;
  // A screen reader hears "Line 3", not a bare "3".
  const said = ref.startsWith("GT") ? null : h("span", { class: "sr-only" }, `${t("lineWord")} `);
  return h("span", { class: `badge badge-${size}${ref.startsWith("GT") ? " badge-taxi" : ""}`, style: `--c:${bg};--t:${text}` }, said, label);
}
