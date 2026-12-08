// The monthly refresh of ALSA's lines, stops, fares and timetables: downloads them next to the
// current copy, says what changed for a rider, and only then replaces the copy and rebuilds the data.
//
//   node scripts/refresh-alsa.mjs
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CURRENT = "data/raw/agadir/alsa";
const fresh = mkdtempSync(join(tmpdir(), "alsa-"));
const run = (args, env = {}) => spawnSync(process.execPath, args, { stdio: "inherit", env: { ...process.env, ...env } }).status;
try {
  if (run(["scripts/fetch-alsa.mjs"], { ALSA_OUT: fresh }) !== 0) throw new Error("the download failed (see above); the current copy is unchanged");
  const diff = run(["scripts/alsa-diff.mjs", CURRENT, fresh]);
  if (diff === 0) {
    console.log("\nNothing changed for riders since the last download.");
    cpSync(join(fresh, "fetched-at.txt"), join(CURRENT, "fetched-at.txt"));
  } else if (diff === 2) {
    cpSync(fresh, CURRENT, { recursive: true });
    console.log("\nThe copy in data/raw/agadir/alsa is updated. Rebuilding the data:");
    if (run(["scripts/build-data.mjs", "agadir"]) !== 0) throw new Error("the data build failed: read its message, the new copy is in place");
    console.log("\nDone: check the app, then pack the data and deploy.");
  } else throw new Error(`the comparison failed (exit ${diff})`);
} finally {
  rmSync(fresh, { recursive: true, force: true });
}
