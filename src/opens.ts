// How many phones use Tobis: once a day, a phone that opens the app adds 1 to that day's count. Only
// the day, the app's language and whether it's the installed app; no id, no position. Offline, the
// tick waits until the next time the app opens with a connection.
import { getLang } from "./i18n.ts";

const KEY = "openedDay";
// The project's own phones (and test browsers) leave themselves out: 5 taps on the version line in Settings.
const SKIP = "notCounted";

export const isCounted = () => {
  try {
    return localStorage.getItem(SKIP) !== "1";
  } catch {
    return true;
  }
};
/** Turns this phone's count off or back on; says which it is now. */
export function toggleCounted(): boolean {
  try {
    if (isCounted()) localStorage.setItem(SKIP, "1");
    else localStorage.removeItem(SKIP);
  } catch {}
  return isCounted();
}
const ENDPOINT = "/api/opens";

const today = (t = Date.now()) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export async function countOpen(now = Date.now()): Promise<boolean> {
  const d = today(now);
  try {
    if (localStorage.getItem(KEY) === d || !navigator.onLine || !isCounted()) return false;
    const inst = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const res = await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: 1, d, lang: getLang(), inst }) });
    // Only the endpoint's own answer counts (a page served in its place doesn't).
    const body = res.ok ? await res.json().catch(() => null) : null;
    if (body?.ok !== true) return false;
    localStorage.setItem(KEY, d);
    return true;
  } catch {
    return false;
  }
}
