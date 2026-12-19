import { test } from "node:test";
import assert from "node:assert/strict";
import { crossToStop, dist, endAtStop, type LngLat } from "../src/geo.ts";

// The walk to stop Salam Anas Bnou Malek from the north-west, as the street graph gives it: down a lane,
// along a second lane, to the corner 18 m from the stop, then the stop.
const lane1: LngLat = [-9.54544, 30.39778];
const lane2: LngLat = [-9.54516, 30.39725];
const corner: LngLat = [-9.54472, 30.39712];
const stop: LngLat = [-9.54462, 30.39726];

test("the walk keeps the corner near the stop, so its last stretch is short", () => {
  const out = endAtStop([lane1, lane2, corner, stop]);
  assert.deepEqual(out, [lane1, lane2, corner, stop]);
  assert.ok(dist(out.at(-2)!, stop) < 20, "the last straight stretch should be under 20 m");
});

test("a walk that passes the stop and comes back ends at the stop", () => {
  const past: LngLat = [-9.5445, 30.3975];
  assert.deepEqual(endAtStop([lane1, lane2, corner, past, stop]), [lane1, lane2, corner, stop]);
});

// A straight north-south bus road, and a stop on its east kerb, 7 m off the middle.
const road: LngLat[] = [[-9.5447, 30.3960], [-9.5447, 30.3990]];
const stopE: LngLat = [-9.54463, 30.39726];
const atLevel: LngLat = [-9.5447, 30.39726];

test("a walk that reaches the stop's road goes along it to level with the stop, then across", () => {
  const from: LngLat = [-9.5452, 30.3969];
  const corner: LngLat = [-9.5447, 30.3970]; // on the road, 29 m south of the stop
  const out = crossToStop([from, corner, stopE], road, dist(road[0], atLevel));
  assert.deepEqual(out.at(-1), stopE);
  const level = out.at(-2)!;
  assert.ok(dist(level, atLevel) < 1, `the crossing should start level with the stop, got ${level}`);
  for (const q of out.slice(1, -1)) assert.ok(Math.abs(q[0] - -9.5447) < 1e-6, "between the corner and the crossing it stays on the road");
});

test("the walk from a stop crosses first, then goes along the road", () => {
  const corner: LngLat = [-9.5447, 30.3970];
  const to: LngLat = [-9.5452, 30.3969];
  const out = crossToStop([stopE, corner, to], road, dist(road[0], atLevel), false);
  assert.deepEqual(out[0], stopE);
  assert.ok(dist(out[1], atLevel) < 1, "it crosses level with the stop");
  assert.deepEqual(out.at(-1), to);
});

test("a walk arriving from a side street far from the stop's road is left alone", () => {
  const corner: LngLat = [-9.5455, 30.3973]; // 77 m west of the road
  const path: LngLat[] = [[-9.5460, 30.3973], corner, stopE];
  assert.deepEqual(crossToStop(path, road, dist(road[0], atLevel)), path);
});

test("a walk along the road that passes the stop crosses level with it, without walking back", () => {
  const south: LngLat = [-9.5447, 30.3950];
  const past: LngLat = [-9.5447, 30.3975]; // on the road, 27 m past the stop
  const out = crossToStop([south, past, stopE], road, dist(road[0], atLevel));
  assert.equal(out.length, 3);
  assert.ok(dist(out[1], atLevel) < 1, "it crosses level with the stop");
});
