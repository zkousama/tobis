// Crashes, counted: when something in the app breaks, the phone says what broke and where in the code, once a
// day for each. It's the error's own words, with anything a rider could have typed taken out, the kind of
// browser and the app's version. No id, no position. Kept while offline, like the daily count.
import { isCounted } from "./opens.ts";

export interface Crash {
  d: string; // day, YYYY-MM-DD
  av?: string; // app version
  b: string; // browser, e.g. "iOS 17" or "Android Chrome 142"
  e: string; // what broke
  at: string; // where in the code: file:line:column
}

const ENDPOINT = "/api/crashes";
const DUE = "crashesDue"; // not sent yet
const SEEN = "crashesSeen"; // noted today, so a crash that repeats counts once
const MAX_A_DAY = 5;
const MAX_DUE = 20;

const day = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const read = <T>(k: string, none: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(k) ?? "null") as T) ?? none;
  } catch {
    return none;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};

/** The error in its own words, without what a rider typed or where they are. */
export function what(err: unknown): string {
  const name = err instanceof Error ? err.name : "Error";
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return `${name}: ${msg}`
    .replace(/https?:\/\/\S+/g, (u) => u.split(/[?#]/)[0].split("/").pop() ?? "") // an address: its file only
    .replace(/"[^"]*("|$)/g, "<text>") // quoted text can be the text being read
    .replace(/-?\d+\.\d+|\d{3,}/g, "#") // coordinates and long numbers
    .replace(/[^\x20-\x7e]+/g, "?") // Arabic and accents only ever come from names and typing
    .trim()
    .slice(0, 140);
}

/** Where in the app's own code: the first of our files in the stack. Nothing when it broke elsewhere (an
 *  extension, a script an in-app browser adds). */
export function where(err: unknown, file = "", line = 0, col = 0): string | undefined {
  const at = /\/assets\/([\w.-]+\.js):(\d+):(\d+)/;
  const m = at.exec((err instanceof Error && err.stack) || "") ?? at.exec(`${file}:${line}:${col}`);
  return m ? `${m[1]}:${m[2]}:${m[3]}` : undefined;
}

/** The kind of browser, no finer: on an iPhone every browser is the system's, so its version is iOS's. */
export function browser(ua = navigator.userAgent): string {
  const ios = /(?:iPhone|iPad|iPod).*? OS (\d+)_/.exec(ua);
  if (ios) return `iOS ${ios[1]}`;
  const os = /Android/.test(ua) ? "Android" : "desktop";
  for (const [name, re] of [["Samsung", /SamsungBrowser\/(\d+)/], ["Firefox", /Firefox\/(\d+)/], ["Chrome", /Chrome\/(\d+)/], ["Safari", /Version\/(\d+).*Safari/]] as const) {
    const m = re.exec(ua);
    if (m) return `${os} ${name} ${m[1]}`;
  }
  return "other";
}

// No signal isn't a crash. A part of the app that wouldn't load is, when there was a connection.
const noSignal = (e: string) => /AbortError|Load failed|NetworkError|network connection|Failed to fetch$/i.test(e) || (!navigator.onLine && /fetch|import/i.test(e));

let version = "";
/** The app's version, known a moment after it opens. */
export const setCrashVersion = (v: string) => (version = v);

/** Notes a crash (once a day for each, 5 at most) and sends it when there's a connection. */
export function crashed(err: unknown, at = where(err), now = Date.now()): Promise<boolean> {
  const e = what(err);
  if (!at || !isCounted() || noSignal(e)) return Promise.resolve(false);
  const d = day(now);
  const seen = read<{ d: string; k: string[] }>(SEEN, { d, k: [] });
  const k = seen.d === d ? seen.k : [];
  if (k.length >= MAX_A_DAY || k.includes(`${e}|${at}`)) return Promise.resolve(false);
  write(SEEN, { d, k: [...k, `${e}|${at}`] });
  write(DUE, [...read<Crash[]>(DUE, []), { d, av: version || undefined, b: browser(), e, at }].slice(-MAX_DUE));
  return flush();
}

let sending: Promise<boolean> | undefined;
/** Sends what's waiting. Kept for later with no connection or when the server can't take it. */
export function flush(): Promise<boolean> {
  sending ??= send()
    .catch(() => false)
    .finally(() => (sending = undefined));
  return sending;
}
async function send(): Promise<boolean> {
  const items = read<Crash[]>(DUE, []);
  if (!items.length || !navigator.onLine) return false;
  const res = await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: 1, items: items.map((c) => ({ ...c, av: c.av ?? (version || undefined) })) }) });
  // Only the endpoint's own answer means it arrived (a page served in its place doesn't).
  const body = res.ok ? await res.json().catch(() => null) : null;
  if (typeof body?.kept !== "number" && res.status !== 400) return false;
  // Any noted while this was on its way stay.
  const left = read<Crash[]>(DUE, []).slice(items.length);
  write(DUE, left);
  return true;
}

/** Listens for what breaks from here on. */
export function watchCrashes() {
  addEventListener("error", (e) => void crashed(e.error ?? e.message, where(e.error, e.filename, e.lineno, e.colno)));
  addEventListener("unhandledrejection", (e) => void crashed(e.reason));
}
