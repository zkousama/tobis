import { test } from "node:test";
import assert from "node:assert/strict";
import { decodePlusCode, parseInput, parseMapsUrl, recoverPlusCode } from "../src/geoinput.ts";
import { dist, type LngLat } from "../src/geo.ts";

const AGADIR: LngLat = [-9.58, 30.41];
const near = (a: LngLat | undefined, b: LngLat, m = 30) => a !== undefined && dist(a, b) < m;

test("full plus code decodes to its centre", () => {
  // The example from the Open Location Code docs (Zurich).
  const ll = decodePlusCode("8FVC9G8F+6X");
  assert.ok(near(ll, [8.5249375, 47.3655625], 5), String(ll));
});

test("short plus code is recovered near Agadir", () => {
  // Greater Agadir's codes start with 8C2G; Google shows them without it locally.
  const full = "8C2GC9FP+83";
  const fullLL = decodePlusCode(full)!;
  const short = recoverPlusCode("C9FP+83", AGADIR);
  assert.ok(near(short, fullLL, 2), `${short} vs ${fullLL}`);
  assert.ok(dist(fullLL, AGADIR) < 40_000);
});

test("Google Maps place link: the pin wins over the viewport", () => {
  const p = parseMapsUrl("https://www.google.com/maps/place/Cabinet+Dentaire/@30.4100000,-9.5900000,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d30.4123456!4d-9.5987654");
  assert.deepEqual(p.ll, [-9.5987654, 30.4123456]);
  assert.equal(p.name, "Cabinet Dentaire");
});

test("query and @ links", () => {
  assert.deepEqual(parseMapsUrl("https://maps.google.com/?q=30.4,-9.6").ll, [-9.6, 30.4]);
  assert.deepEqual(parseMapsUrl("https://www.google.com/maps/@30.42,-9.61,15z").ll, [-9.61, 30.42]);
});

test("short links are flagged for expanding", () => {
  assert.equal(parseMapsUrl("https://maps.app.goo.gl/AbCdEf123").shortUrl, "https://maps.app.goo.gl/AbCdEf123");
  // Google's share button gives these out since 2025.
  assert.equal(parseMapsUrl("https://share.google/AbCdEf123").shortUrl, "https://share.google/AbCdEf123");
});

test("shared text keeps the place name before the link", () => {
  const p = parseInput("Dr. Example, Cardiologue\nhttps://maps.app.goo.gl/AbCdEf123", AGADIR);
  assert.equal(p.shortUrl, "https://maps.app.goo.gl/AbCdEf123");
  assert.equal(p.name, "Dr. Example, Cardiologue");
});

test("geo URIs, plain coordinates and plus codes in text", () => {
  assert.deepEqual(parseInput("geo:30.41,-9.59?q=Clinique", AGADIR).ll, [-9.59, 30.41]);
  assert.deepEqual(parseInput("30.4123, -9.5987", AGADIR).ll, [-9.5987, 30.4123]);
  assert.ok(parseInput("Code: C9FP+83 Agadir", AGADIR).ll);
  assert.equal(parseInput("pharmacie", AGADIR).ll, undefined);
});

test("point in polygon, with a hole", async () => {
  const { inPolygon } = await import("../src/geo.ts");
  const square: LngLat[] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const hole: LngLat[] = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];
  assert.ok(inPolygon([2, 2], [square]));
  assert.ok(!inPolygon([12, 2], [square]));
  assert.ok(!inPolygon([5, 5], [square, hole]));
});

test("a Google Maps share link that lands on a plus code and a name (no coordinates)", () => {
  // Where maps.app.goo.gl/fibajnXkNwHeuHor5 leads (Nov 2026): the "+" of the plus code reads as a space.
  const p = parseMapsUrl("https://maps.google.com/maps?q=CC65+5MW+Cabinet+de+Neurologie+Dr.+Latifa+Hadrane,+Agadir+80000&ftid=0xdb3b6f8b32adeef:0xe33fccab78366c34&entry=gps", AGADIR);
  assert.equal(p.name, "Cabinet de Neurologie Dr. Latifa Hadrane");
  assert.ok(p.ll && Math.abs(p.ll[0] - -9.5908) < 0.001 && Math.abs(p.ll[1] - 30.4105) < 0.001, `at ${p.ll}`);
  // Without a nearby reference a short plus code means nothing.
  assert.equal(parseMapsUrl("https://maps.google.com/maps?q=CC65+5MW+Cabinet").ll, undefined);
});

test("shared place names lose the country and the postcode", async () => {
  const { tidyName } = await import("../src/geoinput.ts");
  assert.equal(tidyName("The Corniche Agadir, Morocco"), "The Corniche Agadir");
  assert.equal(tidyName("Cabinet Dr X, Agadir 80000"), "Cabinet Dr X");
  assert.equal(tidyName("Pharmacie Al Amal"), "Pharmacie Al Amal");
});

// A real share link from 2026-12-18: Google showed its "unusual traffic" page to the server, with the
// place (name, plus code, town) in ?continue=.
const SORRY =
  "https://www.google.com/sorry/index?continue=https://maps.google.com/%3Fq%3DBoo%2BZiyt%2BBio%25D8%258C%2B9GMC%2BPC6%2BRue%2BDrarga,%2BAgadir%2B80000%26ftid%3D0xdb3c9006137fc03:0x13e0743850f889b8%26entry%3Dgps%26g_st%3Dic&q=EgSinntuGPqdldkG";

test("a link wrapped in Google's unusual-traffic page still gives its place", () => {
  const p = parseMapsUrl(SORRY, AGADIR);
  assert.ok(near(p.ll, recoverPlusCode("9GMC+PC6", AGADIR)!, 1), JSON.stringify(p));
});

test("the expander stops at Google's unusual-traffic page and answers with the place behind it", async () => {
  // @ts-expect-error: a plain .js Pages Function
  const { onRequestGet } = await import("../functions/api/expand.js");
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (u: string) => {
    asked.push(u);
    return new Response(null, { status: 302, headers: { location: SORRY } });
  }) as typeof fetch;
  try {
    const res = await onRequestGet({ request: new Request(`https://x/api/expand?u=${encodeURIComponent("https://maps.app.goo.gl/U2gvkMnZxM6Um6Ww7?g_st=ic")}`) });
    const j = await res.json();
    assert.equal(asked.length, 1, "the blocked page isn't fetched");
    assert.ok(j.url.startsWith("https://maps.google.com/?q=Boo+Ziyt"), j.url);
    assert.ok(near(parseMapsUrl(j.url, AGADIR).ll, recoverPlusCode("9GMC+PC6", AGADIR)!, 1));
  } finally {
    globalThis.fetch = realFetch;
  }
});
