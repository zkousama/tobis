// The map's street detail (about 13 MB): on the phone after the first visit only when it can't cost the rider
// their mobile data, or when they say so. The city's main streets, the lines and the walks always are.

/** The map's street detail on this phone: there, on its way, or not (the city's main streets always are). */
export type MapSaved = "yes" | "saving" | "no";
export interface OfflineProgress {
  done: number;
  total: number;
  map?: MapSaved;
}

type Connection = EventTarget & { type?: string; saveData?: boolean };
const connection = () => (navigator as Navigator & { connection?: Connection }).connection;
const WANTED = "saveMap";
const said = () => {
  try {
    return localStorage.getItem(WANTED) === "1";
  } catch {
    return false;
  }
};

/**
 * Whether the rest of the map can be saved without asking: on Wi-Fi, or once the rider has said yes. Never on
 * mobile data. A phone that doesn't say which it's on (every iPhone) is asked, unless the app is installed:
 * the install offer says the size. A computer isn't asked.
 */
export function saveUnasked(c: { type?: string; saveData?: boolean } | undefined, o: { wanted: boolean; phone: boolean; installed: boolean }): boolean {
  if (o.wanted) return true;
  if (c?.saveData || c?.type === "cellular") return false;
  if (c?.type === "wifi" || c?.type === "ethernet") return true;
  return !o.phone || o.installed;
}
const phone = () => matchMedia("(pointer: coarse)").matches;
export const askForMap = (installed: boolean) => !saveUnasked(connection(), { wanted: said(), phone: phone(), installed });

/** Save the rest of the map. The rider's yes is kept, so a download that stops goes on by itself. */
export function saveMap(rider = false) {
  if (rider)
    try {
      localStorage.setItem(WANTED, "1");
    } catch {}
  void navigator.serviceWorker?.ready.then((reg) => reg.active?.postMessage({ type: "saveMap" }));
}

/** Runs `f` when the connection may have changed: back on, or from mobile data to Wi-Fi. */
export function onConnection(f: () => void) {
  addEventListener("online", f);
  connection()?.addEventListener?.("change", f);
}
