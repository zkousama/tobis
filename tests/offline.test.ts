import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { saveUnasked } from "../src/mapsave.ts";
import { unzipped } from "../src/walk.ts";

const phone = { wanted: false, phone: true, installed: false };

test("the map is saved without asking on Wi-Fi and on a computer, never on mobile data", () => {
  assert.equal(saveUnasked({ type: "wifi" }, phone), true);
  assert.equal(saveUnasked({ type: "cellular" }, phone), false);
  assert.equal(saveUnasked({ type: "cellular" }, { ...phone, installed: true }), false);
  assert.equal(saveUnasked({ type: "wifi", saveData: true }, phone), false, "the phone's data saver is on");
  assert.equal(saveUnasked(undefined, { ...phone, phone: false }), true);
});

test("a phone that doesn't say what it's on is asked, unless the app is installed or the rider said yes", () => {
  for (const c of [undefined, {}, { type: "unknown" }]) {
    assert.equal(saveUnasked(c, phone), false);
    assert.equal(saveUnasked(c, { ...phone, installed: true }), true);
  }
  assert.equal(saveUnasked({ type: "cellular" }, { ...phone, wanted: true }), true);
});

test("the streets open compressed or not, and without the browser's own unzipping", async () => {
  const raw = new TextEncoder().encode("WLK1 and the rest of it");
  const zip = new Uint8Array(gzipSync(raw)).buffer;
  const text = (b: ArrayBuffer) => new TextDecoder().decode(b);
  assert.equal(text(await unzipped(raw.buffer)), text(raw.buffer));
  assert.equal(text(await unzipped(zip)), text(raw.buffer));
  const own = globalThis.DecompressionStream;
  try {
    Reflect.deleteProperty(globalThis, "DecompressionStream");
    assert.equal(text(await unzipped(zip)), text(raw.buffer));
  } finally {
    globalThis.DecompressionStream = own;
  }
});
