import { test } from "node:test";
import assert from "node:assert/strict";
import { Walker, type WalkGraph } from "../src/walk.ts";
import { dist, type LngLat } from "../src/geo.ts";

// A street 200 m long running east, a sidewalk mapped on its own 4 m north of it, joined to the street at
// both ends, and a footpath that leaves from the sidewalk's middle to a courtyard 80 m north.
const kx = 111_320 * Math.cos((30.4 * Math.PI) / 180), ky = 110_540;
const at = (east: number, north: number): LngLat => [-9.55 + east / kx, 30.4 + north / ky];
const nodes = [at(0, 0), at(200, 0), at(0, 4), at(200, 4), at(100, 4), at(100, 84)];
// street 0-1, sidewalk 2-4-3, links 0-2 and 1-3, footpath 4-5
const edges: [number, number, boolean][] = [[0, 1, false], [2, 4, true], [4, 3, true], [0, 2, false], [1, 3, false], [4, 5, false]];

function graph(): WalkGraph {
  const adj = nodes.map(() => [] as [number, boolean][]);
  for (const [a, b, side] of edges) {
    adj[a].push([b, side]);
    adj[b].push([a, side]);
  }
  const off = new Uint32Array(nodes.length + 1), to: number[] = [], len: number[] = [], sides: boolean[] = [];
  adj.forEach((nb, i) => {
    off[i] = to.length;
    for (const [b, side] of nb) {
      to.push(b);
      len.push(Math.round(dist(nodes[i], nodes[b]) * 10));
      sides.push(side);
    }
  });
  off[nodes.length] = to.length;
  const side = new Uint8Array(Math.ceil(to.length / 8));
  sides.forEach((s, k) => {
    if (s) side[k >> 3] |= 1 << (k & 7);
  });
  return {
    n: nodes.length,
    lon: Float64Array.from(nodes, (p) => p[0]),
    lat: Float64Array.from(nodes, (p) => p[1]),
    off,
    to: Uint32Array.from(to),
    len: Uint16Array.from(len),
    side,
  };
}

test("a walk beside a street and its sidewalk goes along the street, which the map draws", () => {
  const w = new Walker(graph());
  // 7 m north of the street: 3 m from the sidewalk, 7 m from the street.
  const r = w.walk(at(20, 7), at(180, 7));
  assert.ok(r.path);
  for (const p of r.path.slice(1, -1)) assert.ok(Math.abs((p[1] - 30.4) * ky) < 0.5, `on the street, not ${((p[1] - 30.4) * ky).toFixed(1)} m north`);
});

test("a walk still takes a sidewalk where it's the only way through, and its metres are the path's", () => {
  const w = new Walker(graph());
  const r = w.walk(at(20, -3), at(100, 84));
  assert.ok(r.path);
  assert.ok(r.path.some((p) => Math.abs((p[1] - 30.4) * ky - 4) < 0.5), "along the sidewalk to the footpath");
  let along = 0;
  for (let i = 1; i < r.path.length; i++) along += dist(r.path[i - 1], r.path[i]);
  assert.ok(Math.abs(r.metres - along) < 1, `${r.metres.toFixed(0)} m against ${along.toFixed(0)} m drawn`);
});
