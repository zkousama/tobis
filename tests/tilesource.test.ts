import { test } from "node:test";
import assert from "node:assert/strict";
import { PieceSource } from "../src/tilesource.ts";

const FILE = new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 251));
const PIECE = 128; // 8 pieces, the last one short

function serve(fail: (i: number) => Response | undefined = () => undefined) {
  const asked: number[] = [];
  globalThis.fetch = (async (url: string) => {
    const i = Number(/\/(\d+)\.bin$/.exec(url)![1]);
    asked.push(i);
    return fail(i) ?? new Response(FILE.slice(i * PIECE, (i + 1) * PIECE));
  }) as typeof fetch;
  return asked;
}
const source = () => new PieceSource("https://x/map.pmtiles", "https://x/map-1", PIECE, FILE.length);
const bytes = async (src: PieceSource, o: number, l: number) => [...new Uint8Array((await src.getBytes(o, l)).data)];

test("any stretch of the map comes out of its pieces byte for byte, and only those are fetched", async () => {
  const asked = serve();
  const src = source();
  for (const [o, l] of [[0, 5], [10, 100], [120, 16], [128, 128], [100, 500], [0, 1000], [895, 105], [990, 10]]) assert.deepEqual(await bytes(src, o, l), Array.from(FILE.slice(o, o + l)), `${o}+${l}`);
  assert.equal(asked.length, 8, "each piece once");
  const one = serve();
  await bytes(source(), 300, 20);
  assert.deepEqual(one, [2]);
});

test("asked past its end, the map gives what there is (its reader opens it with a fixed-size read)", async () => {
  serve();
  assert.deepEqual(await bytes(source(), 900, 16_384), Array.from(FILE.slice(900)));
});

test("tiles side by side that share a piece fetch it once", async () => {
  const asked = serve();
  const src = source();
  await Promise.all([bytes(src, 0, 10), bytes(src, 20, 10), bytes(src, 100, 40)]);
  assert.deepEqual(asked.sort(), [0, 1]);
});

test("with no signal, a piece that isn't on the phone says so", async () => {
  globalThis.fetch = (async () => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
  const src = source();
  await assert.rejects(bytes(src, 0, 5), { notHere: true });
});

test("a piece that didn't come is asked for again, and a page served in its place isn't taken for one", async () => {
  let down = true;
  const asked = serve(() => (down ? new Response("<!doctype html><title>Tobis</title>") : undefined));
  const src = source();
  await assert.rejects(bytes(src, 0, 5), /piece 0/);
  down = false;
  assert.deepEqual(await bytes(src, 0, 5), Array.from(FILE.slice(0, 5)));
  assert.deepEqual(asked, [0, 0]);
});
