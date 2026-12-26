// How many phones use Tobis: once a day, a phone that opens the app adds 1 to that day's count. Only
// the day, the app's language and whether it's the installed app; no id, no position. A day opened
// offline is kept on the phone and sent with its own date once there's a connection again.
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

const DUE = "opensDue"; // days opened but not sent yet (offline), oldest first
const KEEP_DAYS = 30; // the server takes late days up to this old

type Tick = { v: 1; d: string; lang: string; inst: boolean };
const readDue = (): Tick[] => {
  try {
    const x = JSON.parse(localStorage.getItem(DUE) ?? "[]");
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
};
const writeDue = (due: Tick[]) => {
  try {
    if (due.length) localStorage.setItem(DUE, JSON.stringify(due));
    else localStorage.removeItem(DUE);
  } catch {}
};

/** Notes today's open (once a day) and sends every day not sent yet. True when something was sent. */
export async function countOpen(now = Date.now()): Promise<boolean> {
  try {
    if (!isCounted()) return false;
    const d = today(now);
    let due = readDue();
    if (localStorage.getItem(KEY) !== d) {
      const inst = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
      if (!due.some((t) => t.d === d)) due.push({ v: 1, d, lang: getLang(), inst });
      localStorage.setItem(KEY, d);
    }
    const oldest = today(now - KEEP_DAYS * 86_400_000);
    due = due.filter((t) => t.d >= oldest);
    writeDue(due);
    if (!due.length || !navigator.onLine) return false;
    let sent = false;
    for (const t of due) {
      const res = await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(t) });
      // Only the endpoint's own answer counts (a page served in its place doesn't). A tick it refuses
      // is dropped; anything else (no connection, the server down) waits for the next try.
      const body = res.ok ? await res.json().catch(() => null) : null;
      if (body?.ok === true) sent = true;
      else if (res.status !== 400) break;
      due = due.filter((x) => x.d !== t.d);
      writeDue(due);
    }
    return sent;
  } catch {
    return false;
  }
}
