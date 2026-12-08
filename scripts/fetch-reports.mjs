// Downloads what riders reported in the app ("Signaler une erreur") from the live site into
// data/council/reports.json, and writes a summary to read them by in data/reports/reports.md. Both
// stay on this machine (gitignored). What holds up goes into data/council/claims.json by hand, as a
// rider claim.
//
//   TIMES_KEY=... node scripts/fetch-reports.mjs [site, default https://tobis.pages.dev]
// TIMES_KEY is the secret set on the Pages project; without it the site answers 401.
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";

const site = process.argv[2] ?? "https://tobis.pages.dev";
if (!process.env.TIMES_KEY) throw new Error("set TIMES_KEY (the secret on the Pages project)");
const res = await fetch(`${site}/api/reports`, { headers: { authorization: `Bearer ${process.env.TIMES_KEY}` }, signal: AbortSignal.timeout(30_000) });
if (!res.ok) throw new Error(`${site}/api/reports answered ${res.status}${res.status === 503 ? " (the database isn't bound yet)" : ""}`);
const { items } = await res.json();
const fetched = new Date().toISOString().slice(0, 10);
await writeFile("data/council/reports.json", JSON.stringify({ fetched, site, items }, null, 2) + "\n");

// Line and stop names from the built data, when it's on this machine.
const net = existsSync("public/data/agadir.json") ? JSON.parse(readFileSync("public/data/agadir.json", "utf8")) : undefined;
const stopName = new Map((net?.stops ?? []).map((s) => [String(s.id), s.n.fr ?? s.n.d]));
const lineName = new Map((net?.lines ?? []).map((l) => [l.ref, l.variants[0] ? `${l.variants[0].from} – ${l.variants[0].to}` : undefined]));
const KINDS = { missed: "the bus didn't come", moved: "the stop moved", route: "the route is wrong", other: "other", here: "the stop was where the map showed it", across: "the stop was across the road" };
// A ride's answer about a stop is about the stop (the line only says which direction it was).
const onStop = (r) => r.stop && (!r.line || ["here", "across", "moved"].includes(r.kind));
const about = (r) => {
  const name = onStop(r) ? stopName.get(r.stop) : lineName.get(r.line);
  return `${onStop(r) ? `stop ${r.stop}` : `line ${r.line}`}${name ? ` (${name})` : ""}`;
};

const groups = new Map();
for (const r of items) {
  const k = about(r);
  if (!groups.has(k)) groups.set(k, { missed: 0, moved: 0, route: 0, other: 0, here: 0, across: 0, last: r.day });
  const g = groups.get(k);
  g[r.kind]++;
  if (r.day > g.last) g.last = r.day;
}
const total = (g) => g.missed + g.moved + g.route + g.other + g.here + g.across;
const md = [
  "# Riders' reports",
  "",
  `Private, not in git: fetched from ${site} on ${fetched} by \`scripts/fetch-reports.mjs\`. What holds up goes into \`data/council/claims.json\` by hand, as a rider claim.`,
  "",
  `${items.length} reports about ${groups.size} lines and stops.`,
  "",
  "## By line and stop",
  "",
  "A stop with more \"across the road\" or \"stop moved\" than \"right place\" answers is probably drawn on the wrong side or in the wrong place.",
  "",
  "| | didn't come | stop moved | route wrong | other | right place | across the road | last |",
  "|---|---|---|---|---|---|---|---|",
  ...[...groups].sort((a, b) => total(b[1]) - total(a[1]) || b[1].last.localeCompare(a[1].last)).map(([k, g]) => `| ${k.replace(/\|/g, "/")} | ${g.missed} | ${g.moved} | ${g.route} | ${g.other} | ${g.here} | ${g.across} | ${g.last} |`),
  "",
  "## Every report, newest first",
  "",
  ...items.map((r) => `- ${r.day} · ${about(r)} · ${KINDS[r.kind] ?? r.kind}${r.text ? ` · ${JSON.stringify(r.text)}` : ""}${r.version ? ` (app ${r.version})` : ""}`),
  "",
].join("\n");
await writeFile("data/reports/reports.md", md);
console.log(`${items.length} reports → data/council/reports.json, summary in data/reports/reports.md`);
