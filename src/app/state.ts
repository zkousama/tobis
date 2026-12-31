import type { BusMap } from "../map.ts";
import type { Router, Journey } from "../router.ts";
import { SearchIndex } from "../search.ts";
import { nameOf, type Names, type Network } from "../network.ts";
import type { LngLat } from "../geo.ts";
import { getLang, t, type Key } from "../i18n.ts";
import { towardEl } from "../ui/dom.ts";
import type { RideTracker } from "../ride.ts";

// Shared state and the pieces every screen reads. Bindings that other
// modules replace (the network once loaded, the map, the live ride) change
// through the setters below; reads see the current value.

export interface Endpoint {
  ll: LngLat;
  label: Names;
  kind: "me" | "place" | "stop" | "map" | "link";
  sub?: Names | string;
}
export type View =
  | { name: "home" }
  | { name: "search"; field: "from" | "to" }
  | { name: "results" }
  | { name: "trip"; index: number }
  | { name: "ride"; index: number }
  | { name: "lines" }
  | { name: "line"; line: number; variant: number }
  | { name: "stop"; stop: number }
  | { name: "point"; ll: LngLat }
  | { name: "pickStop"; which: "board" | "alight" }
  | { name: "about" }
  | { name: "help"; section?: string };

export const CITY = "agadir";
export const base = import.meta.env.BASE_URL;

export const state = {
  from: undefined as Endpoint | undefined,
  to: undefined as Endpoint | undefined,
  journeys: [] as Journey[],
  stack: [{ name: "home" }] as View[],
  me: undefined as { ll: LngLat; acc: number; at: number } | undefined,
  pickOnMap: undefined as "from" | "to" | undefined,
  sheet: "half" as "peek" | "half" | "full",
  locPerm: "prompt" as PermissionState | "unsupported",
  // When: now, leave at a time, or arrive by a time (epoch ms). Not kept between launches.
  when: { mode: "now" } as { mode: "now" } | { mode: "depart" | "arrive"; at: number },
  // Stops the rider chose to walk to or get off at, for this trip only.
  boardStop: undefined as number | undefined,
  alightStop: undefined as number | undefined,
  // Metres the last plan had to walk to find a bus, when that's more than usual.
  widened: undefined as number | undefined,
};

export let net: Network;
export let offlineMB = 0; // size of the offline copy, shown before anyone installs
export let mapMB = 0; // the part of it that waits for the rider's yes: the map's street detail
export let appVersion = ""; // content hash of this build, shown in Settings for bug reports
export let router: Router;
export let searchIndex: SearchIndex | undefined;
export let bmap: BusMap | undefined;
/** The map couldn't start here (no WebGL, say): everything else works without it. */
export let noMap = false;
// Built when the phone is idle, or on first use, whichever comes first.
export const search = () => (searchIndex ??= new SearchIndex(net));
export let ride: RideTracker | undefined;

// A label made from an app phrase is translated each time it's shown, so switching language updates it.
/** A direction's ends as the rider reads them: in Arabic script for Darija, when known. */
export const vTo = (v: { to: string; ar?: { to?: string } }) => (getLang() === "ar" && v.ar?.to) || v.to;
/** "From – to": each end by its own name, so a place reads the same here as everywhere else. */
/** A place name of 24 characters or fewer never breaks inside: lines break at " – " or after "→". */
export const keepName = (s: string) =>
  s
    .split(" – ")
    // A short name holds together; a long one breaks only before its last 2 words ("محمد السادس" stays whole).
    .map((p) => (p.replace(/[\u2066-\u2069]/g, "").length <= 24 ? p.replace(/ /g, "\u00a0") : p.replace(/ (\S+) (\S+)$/, " $1\u00a0$2")))
    .join(" – ");
/** "Towards" as an element: the heading mark and the name. */
export const towardTo = (name: string, keep = true) => towardEl(keep ? keepName(name) : name);
export const vEnds = (v: { from: string; to: string; ar?: { from?: string; to?: string } }) => {
  const ar = getLang() === "ar";
  if (!ar) return `${v.from} – ${v.to}`;
  // Right to left whatever script each end is in: each end isolated inside one right-to-left run.
  const end = (x: string | undefined, latin: string) => `\u2068${x || latin}\u2069`;
  return `\u2067${end(v.ar?.from, v.from)} – ${end(v.ar?.to, v.to)}\u2069`;
};
export const nm = (n: Names | string | undefined) => (typeof n === "string" ? n : n?.k ? t(n.k as Key) : n ? nameOf(n, getLang()) : "");
/** A label for an app phrase, e.g. "my location". */
export const phrase = (k: Key): Names => ({ d: t(k), k });
export const meEndpoint = (ll: LngLat): Endpoint => ({ ll, label: phrase("myLocation"), kind: "me" });
export const setNet = (n: Network) => (net = n);
export const setRouter = (r: Router) => (router = r);
export const setBmap = (m: BusMap | undefined) => (bmap = m);
export const setNoMap = () => (noMap = true);
export const setRide = (r: RideTracker | undefined) => (ride = r);
export const setOfflineMB = (all: number, map: number) => ((offlineMB = all), (mapMB = map));
export const setAppVersion = (v: string) => (appVersion = v);

export function current(): View {
  return state.stack[state.stack.length - 1];
}

// The screen switch lives in main.ts; views call render() through here.
let renderImpl = () => {};
export function setRender(f: () => void) {
  renderImpl = f;
}
export function render() {
  renderImpl();
}
