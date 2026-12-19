import { test } from "node:test";
import assert from "node:assert/strict";
import { side } from "../src/compass.ts";

test("where a target lies from the way the rider faces", () => {
  assert.equal(side(0, 0), 0, "facing north, target north: ahead");
  assert.equal(side(90, 0), 2, "facing north, target east: on the right");
  assert.equal(side(270, 0), 6, "facing north, target west: on the left");
  assert.equal(side(180, 0), 4, "behind");
  assert.equal(side(10, 350), 0, "across north: 20 degrees right is still ahead");
  assert.equal(side(300, 10), 6, "facing just east of north, target north-west: on the left");
  assert.equal(side(45, 90), 7, "facing east, target north-east: ahead on the left");
  assert.equal(side(200, 90), 2, "facing east, target south-south-west: 110 degrees right, on the right");
});
