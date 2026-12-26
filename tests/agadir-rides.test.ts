// Every pair of places, planned both ways: the slowest check, in its own file so it runs beside the others.
import { test } from "node:test";
import assert from "node:assert/strict";
import { have, PLACES, router } from "./agadir-data.ts";

test("every planned ride goes forward and stays on its line", { skip: !have }, () => {
  const names = Object.keys(PLACES);
  for (const a of names)
    for (const b of names) {
      if (a === b) continue;
      for (const j of router.plan(PLACES[a], PLACES[b])) {
        for (const l of j.legs) if (l.kind === "ride") assert.ok(l.alight > l.board && l.metres > 0, `${a}->${b}`);
        assert.ok(j.seconds > 0 && Number.isFinite(j.seconds));
      }
    }
});
