// How many phones opened Tobis, day by day, from the live site (counts only: see functions/api/opens.js).
//
//   TIMES_KEY=... node scripts/fetch-opens.mjs [site, default https://tobis.pages.dev]
// TIMES_KEY is the secret set on the Pages project; without it the site answers 401.
const site = process.argv[2] ?? "https://tobis.pages.dev";
if (!process.env.TIMES_KEY) throw new Error("set TIMES_KEY (the secret on the Pages project)");
const res = await fetch(`${site}/api/opens`, { headers: { authorization: `Bearer ${process.env.TIMES_KEY}` }, signal: AbortSignal.timeout(30_000) });
if (!res.ok) throw new Error(`${site}/api/opens answered ${res.status}${res.status === 503 ? " (the database isn't bound yet)" : res.status === 500 ? " (is migrations/0003_opens.sql applied?)" : ""}`);
const { items } = await res.json();
const days = new Map();
for (const r of items) {
  const d = days.get(r.day) ?? { total: 0, installed: 0, fr: 0, ar: 0, en: 0 };
  d.total += r.n;
  if (r.installed) d.installed += r.n;
  d[r.lang] += r.n;
  days.set(r.day, d);
}
if (!days.size) console.log("no phone has opened the app since counting started");
console.log("day          phones  installed   fr   ar   en");
for (const [day, d] of [...days].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 60))
  console.log(`${day}  ${String(d.total).padStart(6)}  ${String(d.installed).padStart(9)}  ${String(d.fr).padStart(3)}  ${String(d.ar).padStart(3)}  ${String(d.en).padStart(3)}`);
const last7 = [...days].filter(([day]) => day >= new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10)).reduce((a, [, d]) => a + d.total, 0);
console.log(`\nlast 7 days: ${last7} phone-days (a phone that opens the app on 3 days counts 3)`);
