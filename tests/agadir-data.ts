// The real Agadir build, for the tests that plan on it (they're skipped until `bun run data` has run).
import { existsSync, readFileSync } from "node:fs";
import { Router, type RideLeg } from "../src/router.ts";
import { parseWalkGraph, Walker } from "../src/walk.ts";
import type { LngLat } from "../src/geo.ts";
import type { Network } from "../src/network.ts";

const DATA = "public/data/agadir.json";
const WALK = "public/data/agadir-walk.bin";
export const have = existsSync(DATA) && existsSync(WALK);
export const net: Network = have ? JSON.parse(readFileSync(DATA, "utf8")) : (null as never);
export const walker = have ? new Walker(parseWalkGraph(new Uint8Array(readFileSync(WALK)).buffer)) : (null as never);
export const router = have ? new Router(net, walker.walk) : (null as never);

export const PLACES: Record<string, LngLat> = {
  marina: [-9.6148, 30.4258],
  taghazout: [-9.7109, 30.5446],
  inezganeSouk: [-9.5363, 30.3557],
  biougra: [-9.3735, 30.2147],
  talborjt: [-9.5985, 30.4245],
  universite: [-9.5445, 30.4045],
};
export const refs = (j: { legs: { kind: string }[] }) => j.legs.filter((l): l is RideLeg => l.kind === "ride").map((l) => net.lines[l.line].ref);
