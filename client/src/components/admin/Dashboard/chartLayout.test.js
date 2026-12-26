import assert from "node:assert/strict";
import test from "node:test";
import { axisTicks, bandLayout, boxPosition, labelPositions } from "./chartLayout.js";

test("the left axis uses whole steps and always reaches the largest value", () => {
  assert.deepEqual(axisTicks(0), [0, 1, 2, 3, 4]);
  assert.deepEqual(axisTicks(9), [0, 3, 6, 9, 12]);
  assert.deepEqual(axisTicks(41), [0, 15, 30, 45, 60]);
  assert.deepEqual(axisTicks(1000), [0, 250, 500, 750, 1000]);
  for (let largest = 1; largest <= 5000; largest += 1) {
    const ticks = axisTicks(largest);
    assert.ok(ticks[4] >= largest && ticks.every(Number.isInteger), `largest ${largest}`);
  }
});

test("bars stay inside their month and never pass 28 pixels", () => {
  for (const [plot, months] of [[598, 3], [598, 12], [250, 6], [250, 24], [60, 24]]) {
    const { band, width, offset } = bandLayout(plot, months, 2);
    assert.ok(width > 0 && width <= 28);
    assert.ok(offset(0) >= 0 && offset(1) >= offset(0) + width && offset(1) + width <= band + 1);
  }
});

test("labels that would overlap are skipped, and the newest one stays inside the chart", () => {
  assert.deepEqual(labelPositions([20, 60, 100, 140], [50, 50, 50, 50], 150), [null, 60, null, 125]);
  assert.deepEqual(labelPositions([25, 125], [40, 40], 150), [25, 125]);
});

test("the details box flips when it would leave the chart", () => {
  assert.equal(boxPosition(100, 80, 60, 500), 110);
  assert.equal(boxPosition(540, 80, 60, 500), 450);
  assert.equal(boxPosition(70, 80, 60, 50), 60);
});
