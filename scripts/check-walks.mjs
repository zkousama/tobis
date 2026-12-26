// Walks across the whole city, checked: for after the street graph (scripts/build-walk.mjs) or the way walks
// are found (src/walk.ts) has changed. The same walks every run, near the stops, 150 m to 2.5 km long.
//
//   node scripts/check-walks.mjs [--n=400] [--seed=1] [--graph=public/data/agadir-walk.bin]
//   node scripts/check-walks.mjs --against=data-pack/<older pack>.tar.gz   (or an older walk graph .bin)
//
// On its own it fails on a walk whose metres aren't those of the line drawn, or that turns back on itself.
// Against an older graph it also fails on a walk that lost its streets or got over 20 % longer.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dist } from "../src/geo.ts";
import { parseWalkGraph, Walker } from "../src/walk.ts";

const opt = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const N = Number(opt("n", 400));
const GRAPH = "public/data/agadir-walk.bin";
const read = (f) => (/\.t?gz$/.test(f) ? execFileSync("tar", ["-xzOf", f, GRAPH], { maxBuffer: 64 * 1048576 }) : readFileSync(f));
const walker = (f) => new Walker(parseWalkGraph(new Uint8Array(read(f)).buffer));
const against = opt("against");
const now = walker(opt("graph", GRAPH));
const old = against ? walker(against) : undefined;
const { stops } = JSON.parse(readFileSync("public/data/agadir.json", "utf8"));

// Seeded, so a walk that fails can be looked at again.
let seed = Number(opt("seed", 1)) >>> 0;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const off = ([lng, lat], m, angle) => [lng + (m * Math.cos(angle)) / (111_320 * Math.cos((lat * Math.PI) / 180)), lat + (m * Math.sin(angle)) / 110_540];
/** Two places people could be, each within 300 m of a stop, 150 m to 2.5 km apart. */
function pair() {
  const near = (ll) => off(ll, rnd() * 300, rnd() * 2 * Math.PI);
  for (;;) {
    const a = near(stops[Math.floor(rnd() * stops.length)].ll);
    const around = stops.filter((s) => dist(s.ll, a) < 2200);
    const b = near(around[Math.floor(rnd() * around.length)].ll);
    if (dist(a, b) >= 150 && dist(a, b) <= 2500) return [a, b];
  }
}
const length = (path) => path.slice(1).reduce((n, p, i) => n + dist(path[i], p), 0);
/** Metres walked out and straight back: a turn of over 170° between two stretches of the line. */
function turnsBack(path) {
  let worst = 0;
  // Not the first and last stretch: those join the place to its street, at whatever angle it stands.
  for (let i = 2; i < path.length - 2; i++) {
    const kx = Math.cos((path[i][1] * Math.PI) / 180);
    const u = [(path[i][0] - path[i - 1][0]) * kx, path[i][1] - path[i - 1][1]], v = [(path[i + 1][0] - path[i][0]) * kx, path[i + 1][1] - path[i][1]];
    const cos = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
    if (cos < -0.985) worst = Math.max(worst, Math.min(dist(path[i - 1], path[i]), dist(path[i], path[i + 1])));
  }
  return worst;
}

const bad = [];
const detours = [];
let noStreets = 0, shorter = 0, longer = 0;
for (let i = 0; i < N; i++) {
  const [a, b] = pair();
  const say = (what) => bad.push(`${what}  from ${a.map((x) => x.toFixed(6)).reverse()} to ${b.map((x) => x.toFixed(6)).reverse()}`);
  const w = now.walk(a, b);
  const before = old?.walk(a, b);
  if (!w.path) {
    noStreets++;
    if (before?.path) say("lost its streets");
    continue;
  }
  detours.push(w.metres / dist(a, b));
  const drawn = length(w.path);
  if (Math.abs(drawn - w.metres) > 1 + drawn * 0.01) say(`says ${Math.round(w.metres)} m, draws ${Math.round(drawn)} m`);
  const back = turnsBack(w.path);
  if (back > 3) say(`turns back on itself for ${Math.round(back)} m`);
  if (!before?.path) continue;
  // The older line's own metres, measured the same way.
  const was = length(before.path);
  if (drawn > was * 1.2 && drawn > was + 50) say(`${Math.round(was)} m became ${Math.round(drawn)} m`);
  if (drawn > was + 5) longer++;
  else if (drawn < was - 5) shorter++;
}
detours.sort((x, y) => x - y);
const at = (q) => detours[Math.min(detours.length - 1, Math.floor(detours.length * q))].toFixed(2);
console.log(`${N} walks: ${detours.length} along the streets, ${noStreets} with no street to follow`);
console.log(`against the straight line: half under ×${at(0.5)}, 95 % under ×${at(0.95)}, the longest ×${at(1)}`);
if (old) console.log(`against ${against}: ${shorter} shorter, ${longer} longer, ${detours.length - shorter - longer} the same (within 5 m)`);
if (bad.length) console.log(`\n${bad.length} to look at:\n  ${bad.join("\n  ")}`);
process.exitCode = bad.length ? 1 : 0;
