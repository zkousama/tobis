// What the Apify account has spent this month, and on what: every run since the cycle began, with its
// cost (its total, per-item charges included), and the month's total against its limit.
//   APIFY_TOKEN=... node scripts/apify-usage.mjs
const token = process.env.APIFY_TOKEN;
if (!token) throw new Error("set APIFY_TOKEN (Apify console → Settings → API & Integrations)");
const api = async (path) => {
  const res = await fetch(`https://api.apify.com/v2${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Apify answered ${res.status} for ${path}`);
  return (await res.json()).data;
};

const limits = await api("/users/me/limits");
const start = limits.monthlyUsageCycle?.startAt;
const runs = (await api(`/actor-runs?desc=1&limit=200${start ? `&startedAfter=${encodeURIComponent(start)}` : ""}`)).items ?? [];
const names = new Map();
const name = async (id) => {
  if (!names.has(id)) names.set(id, await api(`/acts/${id}`).then((a) => `${a.username}/${a.name}`).catch(() => id));
  return names.get(id);
};
let sum = 0;
console.log("started            scraper                                   status      items     cost");
for (const r of runs.reverse()) {
  const run = await api(`/actor-runs/${r.id}`);
  const events = Object.values(run.eventUsage ?? {});
  // The run's total already holds the scraper's per-item charges.
  const cost = run.usageTotalUsd ?? events.reduce((n, e) => n + (e.eventTotalUsd ?? 0), 0);
  const items = Object.values(run.chargedEventCounts ?? {}).reduce((n, c) => n + c, 0);
  sum += cost;
  console.log(`${run.startedAt.slice(0, 16).replace("T", " ")}  ${(await name(run.actId)).padEnd(40)}  ${run.status.padEnd(10)}  ${String(items).padStart(5)}  $${cost.toFixed(3).padStart(6)}`);
}
const used = limits.current?.monthlyUsageUsd;
const cap = limits.limits?.maxMonthlyUsageUsd;
console.log(`\n${runs.length} runs since ${start?.slice(0, 10) ?? "the cycle began"}: $${sum.toFixed(2)}`);
if (used !== undefined) console.log(`the account this month: $${used.toFixed(2)}${cap ? ` of $${cap.toFixed(2)} (left: $${(cap - used).toFixed(2)})` : ""}`);
