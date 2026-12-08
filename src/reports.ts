// What a rider reports from a line or a stop: what's wrong (one of four), an optional sentence, the
// day and the app's version. Nothing about who sent it: no account, no position, no device id.
// Reports wait on this phone and go out when there's a connection.

/** What the report form offers. */
export type FormKind = "missed" | "moved" | "route" | "other";
export const REPORT_KINDS: FormKind[] = ["missed", "moved", "route", "other"];
/** Also sent from a ride, once per stop: the stop was where the map showed it ("here"), across the road
 *  ("across"), or somewhere else ("moved"). */
export type ReportKind = FormKind | "here" | "across";
export interface Report {
  k: ReportKind;
  l?: string; // line ref
  s?: string; // stop id
  t?: string; // the rider's sentence
  d: string; // day, YYYY-MM-DD
  av?: string; // app version
}

export const MAX_TEXT = 500;
const KEY = "reports";
const MAX_QUEUE = 50;
const BATCH = 20;
const ENDPOINT = "/api/reports";

const day = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export function queued(): Report[] {
  try {
    const q = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(q) ? q : [];
  } catch {
    return [];
  }
}
function save(q: Report[]) {
  try {
    if (q.length) localStorage.setItem(KEY, JSON.stringify(q.slice(-MAX_QUEUE)));
    else localStorage.removeItem(KEY);
  } catch {}
}

/** Keeps a report on the phone, and sends it now if there's a connection. */
export function report(r: Omit<Report, "d">, now = Date.now()): Promise<number> {
  const t = r.t?.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  save([...queued(), { k: r.k, l: r.l, s: r.s, t: t || undefined, d: day(now), av: r.av || undefined }]);
  return flush();
}

let sending: Promise<number> | undefined;
/** Sends what's queued; keeps it for later when offline or when the server says no. */
export function flush(): Promise<number> {
  sending ??= send().finally(() => (sending = undefined));
  return sending;
}
async function send(): Promise<number> {
  let sent = 0;
  while (navigator.onLine) {
    const batch = queued().slice(0, BATCH);
    if (!batch.length) break;
    try {
      const res = await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ v: 1, items: batch }) });
      // Only the endpoint's own answer means it arrived (a page served in its place doesn't).
      const body = res.ok ? await res.json().catch(() => null) : null;
      if (typeof body?.kept !== "number") break;
    } catch {
      break;
    }
    save(queued().slice(batch.length));
    sent += batch.length;
  }
  return sent;
}
