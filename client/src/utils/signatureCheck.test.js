import assert from "node:assert/strict";
import test from "node:test";
import { checkSignaturePixels } from "./signatureCheck.js";

const W = 360, H = 140;

// Builds a picture from paper(x, y) and then draws pen strokes on it.
function picture(paper, strokes = [], radius = 2, color = [20, 30, 70]) {
  const data = new Uint8ClampedArray(W * H * 4);
  const put = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) data.set([...c, 255], (y * W + x) * 4); };
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) put(x, y, paper(x, y));
  for (const at of strokes) {
    for (let t = 0; t <= 1; t += 0.0005) {
      const [cx, cy] = at(t).map(Math.round);
      for (let dy = -radius; dy <= radius; dy += 1) for (let dx = -radius; dx <= radius; dx += 1) if (dx * dx + dy * dy <= radius * radius) put(cx + dx, cy + dy, color);
    }
  }
  return data;
}
const white = () => [255, 255, 255];
const scrawl = [(t) => [40 + 270 * t, 70 + 35 * Math.sin(t * 26) * (1 - t / 2)], (t) => [60 + 230 * t, 112 - 8 * t]];
const check = (data) => checkSignaturePixels(data, W, H);

test("accepts pen strokes on white paper", () => {
  assert.equal(check(picture(white, scrawl)).ok, true);
});

test("accepts a photographed signature with a shadow across tinted paper", () => {
  const paper = (x) => { const v = 225 - x * 0.2; return [v, v * 0.98, v * 0.92]; };
  assert.equal(check(picture(paper, scrawl)).ok, true);
});

test("refuses a blank page", () => {
  assert.equal(check(picture(white)).code, "empty");
});

test("refuses a colourful photo", () => {
  const photo = (x, y) => [128 + 120 * Math.sin(x / 17), 128 + 120 * Math.sin(y / 11), 128 + 120 * Math.sin((x + y) / 23)];
  assert.equal(check(picture(photo)).ok, false);
});

test("refuses a dark background", () => {
  assert.equal(check(picture(() => [20, 30, 60], scrawl, 2, [255, 255, 255])).code, "background");
});

test("refuses a solid shape such as a portrait or a filled logo", () => {
  assert.equal(check(picture((x, y) => (Math.hypot(x - 180, y - 70) < 45 ? [60, 50, 45] : [255, 255, 255]))).code, "shape");
});

test("refuses a page of text", () => {
  const words = [];
  for (let row = 0; row < 7; row += 1) for (let column = 0; column < 18; column += 1) words.push((t) => [20 + column * 18 + 8 * t, 12 + row * 18 + 6 * Math.sin(t * 9)]);
  assert.equal(check(picture(white, words, 1)).code, "text");
});
