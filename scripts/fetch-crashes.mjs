// What broke in the app on riders' phones, the most frequent first, from the live site (counts only: see
// functions/api/crashes.js).
//
//   TIMES_KEY=... node scripts/fetch-crashes.mjs [site, default https://tobis.pages.dev]
// The place is a line and column in the built file. To find it in the source: check out that version, run
// `bunx vite build --sourcemap --outDir /tmp/tobis-map` and look the position up in that file's .map.
const site = process.argv[2] ?? "https://tobis.pages.dev";
if (!process.env.TIMES_KEY) throw new Error("set TIMES_KEY (the secret on the Pages project)");
const res = await fetch(`${site}/api/crashes`, { headers: { authorization: `Bearer ${process.env.TIMES_KEY}` }, signal: AbortSignal.timeout(30_000) });
if (!res.ok) throw new Error(`${site}/api/crashes answered ${res.status}${res.status === 503 ? " (the database isn't bound yet)" : res.status === 500 ? " (is migrations/0004_crashes.sql applied?)" : ""}`);
const { items } = await res.json();
const all = new Map();
for (const r of items) {
  const k = `${r.version}|${r.what}|${r.place}`;
  const c = all.get(k) ?? { ...r, n: 0, browsers: new Set(), first: r.day, last: r.day };
  c.n += r.n;
  c.browsers.add(r.browser);
  if (r.day < c.first) c.first = r.day;
  if (r.day > c.last) c.last = r.day;
  all.set(k, c);
}
if (!all.size) console.log("nothing has broken since counting started");
for (const c of [...all.values()].sort((a, b) => b.last.localeCompare(a.last) || b.n - a.n))
  console.log(`${String(c.n).padStart(4)} × ${c.what}\n       ${c.place} · version ${c.version || "unknown"} · ${c.first === c.last ? c.last : `${c.first} to ${c.last}`} · ${[...c.browsers].join(", ")}`);
