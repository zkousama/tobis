import { defineConfig, type Plugin } from "vite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { PMTiles, tileIdToZxy } from "pmtiles";

const sha16 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 16);

// The map ships in pieces: Cloudflare Pages ignores partial requests, so one file would come down whole
// (13 MB) to draw the first screen. Their folder is named after the map, so an open page never mixes the
// pieces of two versions.
const MAP = "basemap/agadir.pmtiles";
const WALK = "data/agadir-walk.bin";
const PIECE = 128 * 1024;
const mapFile = existsSync(`public/${MAP}`) ? readFileSync(`public/${MAP}`) : undefined;
const map = mapFile && { dir: `basemap/agadir-${sha16(mapFile).slice(0, 8)}`, piece: PIECE, size: mapFile.length };

// Every phone keeps the whole city down to its main streets (zoom 12), and the letters its labels use: Latin,
// Arabic and its joined forms, Tifinagh, punctuation, and the ḍ and ɣ of village names. The rest of the map is saved when the rider says so, or on Wi-Fi.
const OVERVIEW_ZOOM = 12;
const LETTERS = ["0-255", "256-511", "1536-1791", "8192-8447", "11520-11775", "65024-65279", "Noto Sans Regular/512-767", "Noto Sans Regular/7680-7935"];
async function overviewPieces(file: Buffer): Promise<number> {
  const at = (o: number, l: number) => file.buffer.slice(file.byteOffset + o, file.byteOffset + o + l) as ArrayBuffer;
  const pm = new PMTiles({ getKey: () => MAP, getBytes: async (o, l) => ({ data: at(o, l) }) });
  const head = await pm.getHeader();
  const tiles = await pm.cache.getDirectory({ getKey: () => MAP, getBytes: async (o, l) => ({ data: at(o, l) }) }, head.rootDirectoryOffset, head.rootDirectoryLength, head);
  // Tiles are in the file by zoom, the widest first: everything up to here is the overview.
  const end = Math.max(...tiles.filter((t) => tileIdToZxy(t.tileId)[0] <= OVERVIEW_ZOOM).map((t) => t.offset + t.length));
  return Math.ceil((head.tileDataOffset + end) / PIECE);
}

// After the build: cut the map, compress the streets, list every output file for the service worker to cache,
// and stamp the worker with a hash of the contents so updates replace the cache.
function precache(): Plugin {
  let outDir = "dist";
  return {
    name: "precache",
    apply: "build",
    configResolved(c) {
      outDir = join(c.root, c.build.outDir);
    },
    async closeBundle() {
      if (!existsSync(join(outDir, "index.html"))) return; // the build failed; let its error show
      // What an older version kept in one file, so a phone that has it cuts it up instead of downloading it again.
      const was: { file: string; hash: string; cut?: number; into: string[] }[] = [];
      let overview: string[] = [];
      if (map && mapFile) {
        const names = Array.from({ length: Math.ceil(map.size / PIECE) }, (_, i) => `${map.dir}/${i}.bin`);
        mkdirSync(join(outDir, map.dir), { recursive: true });
        names.forEach((f, i) => writeFileSync(join(outDir, f), mapFile.subarray(i * PIECE, (i + 1) * PIECE)));
        rmSync(join(outDir, MAP));
        overview = names.slice(0, await overviewPieces(mapFile));
        was.push({ file: MAP, hash: sha16(mapFile), cut: PIECE, into: names });
      }
      if (existsSync(join(outDir, WALK))) {
        // Hosts don't compress a .bin: compressed here, it's half the download.
        const streets = readFileSync(join(outDir, WALK));
        writeFileSync(join(outDir, `${WALK}.gz`), gzipSync(streets, { level: 9 }));
        rmSync(join(outDir, WALK));
        was.push({ file: WALK, hash: sha16(streets), into: [`${WALK}.gz`] });
      }
      const files: string[] = [];
      const walk = (d: string) => {
        for (const f of readdirSync(d)) {
          const p = join(d, f);
          if (statSync(p).isDirectory()) walk(p);
          else files.push(relative(outDir, p).split("\\").join("/"));
        }
      };
      walk(outDir);
      const skip = /^(sw\.js|precache\.json|_headers|_redirects|og\.jpg|.*\.map|basemap\/fonts\/OFL\.txt)$/;
      const list = files.filter((f) => !skip.test(f)).sort();
      const hash = createHash("sha256");
      for (const f of list) hash.update(f).update(readFileSync(join(outDir, f)));
      hash.update(readFileSync(join(outDir, "sw.js"))); // a fix to the worker alone is a new version too
      // The saved page keeps the headers it was served with, so a header change is a new version too.
      if (existsSync(join(outDir, "_headers"))) hash.update(readFileSync(join(outDir, "_headers")));
      const version = hash.digest("hex").slice(0, 12);
      const sizes = list.map((f) => statSync(join(outDir, f)).size);
      // Per-file fingerprints let an update keep the files that didn't change.
      const hashes = list.map((f) => sha16(readFileSync(join(outDir, f))));
      // Not saved until the rider says so, or on Wi-Fi: the map's street detail, and letters no label here needs.
      const later = list.filter((f) => (map && f.startsWith(`${map.dir}/`) && !overview.includes(f)) || (f.startsWith("basemap/fonts/") && !LETTERS.some((l) => f.endsWith(`/${l}.pbf`))));
      // The page is cached as "./" only: hosts like Cloudflare Pages redirect
      // /index.html to /, and a redirected response can't answer a page load.
      writeFileSync(join(outDir, "precache.json"), JSON.stringify({ version, files: list.map((f) => (f === "index.html" ? "./" : f)), sizes, hashes, later, was }));
      const sw = join(outDir, "sw.js");
      const src = readFileSync(sw, "utf8");
      if (!src.includes('const VERSION = "__VERSION__";')) throw new Error("sw.js: VERSION placeholder not found");
      writeFileSync(sw, src.replace('const VERSION = "__VERSION__";', `const VERSION = "${version}";`));
      const total = sizes.reduce((a, b) => a + b, 0);
      const asked = list.reduce((n, f, i) => n + (later.includes(f) ? sizes[i] : 0), 0);
      // A change that grows either past its budget fails the build: what every phone downloads on its first
      // visit, and the whole offline copy.
      const mib = (n: number) => n / 1048576;
      for (const [what, size, budget] of [["the first visit", total - asked, 11], ["the offline copy", total, 30]] as const)
        if (mib(size) > budget) throw new Error(`${what} is ${mib(size).toFixed(1)} MiB, over the ${budget} MiB budget`);
      console.log(`precache: ${list.length} files, ${mib(total).toFixed(1)} MiB (${mib(total - asked).toFixed(1)} on the first visit), version ${version}`);
    },
  };
}

export default defineConfig(({ command }) => ({
  base: "./",
  // Where the built app finds its map. The dev server serves the one file, and answers partial requests.
  define: { __MAP__: JSON.stringify((command === "build" && map) || null) },
  build: { target: "es2022", assetsInlineLimit: 0, chunkSizeWarningLimit: 1500 },
  plugins: [precache()],
}));
