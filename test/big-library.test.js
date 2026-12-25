/** What keeps a big library in bounds: limits on what is decoded at once, and what the person is told. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBudget, imagePixels, timeLeft, unopenedNote } from "../web/js/library.js";

const u16 = (n) => [n >> 8, n & 255];
const segment = (marker, data) => [0xff, marker, ...u16(data.length + 2), ...data];
/** Only the headers: enough to say how big the picture is. */
const jpeg = (width, height, before = []) =>
  new Blob([new Uint8Array([0xff, 0xd8, ...before, ...segment(0xc0, [8, ...u16(height), ...u16(width), 3])])]);

test("a photo's size is read from its header, past whatever comes first", async () => {
  assert.equal(await imagePixels(jpeg(4032, 3024)), 4032 * 3024);
  // Cameras put EXIF with a thumbnail, colour profiles and tables before the frame.
  const clutter = [...segment(0xe1, new Array(60000).fill(0)), ...segment(0xe2, new Array(3000).fill(0)), ...segment(0xc4, new Array(20).fill(0)), 0xff];
  assert.equal(await imagePixels(jpeg(8064, 6048, clutter)), 8064 * 6048);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x2e, 0xe0, 0, 0, 0x0b, 0xb8]);
  assert.equal(await imagePixels(new Blob([png])), 12000 * 3000);
});

test("a size that can't be read counts as an ordinary photo", async () => {
  for (const bytes of [[], [0xff, 0xd8], [0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], new Array(100).fill(7)]) {
    assert.equal(await imagePixels(new Blob([new Uint8Array(bytes)])), 12_200_000, String(bytes.slice(0, 6)));
  }
});

test("decoding takes turns once the pictures held would pass the limit", async () => {
  const budget = createBudget(50);
  let held = 0;
  let running = 0;
  let peak = 0;
  let most = 0;
  const order = [];
  // Eight ordinary photos, a huge one heavier than the limit, then two more.
  const weights = [12, 12, 12, 12, 12, 12, 12, 12, 200, 12, 12];
  await Promise.all(weights.map((weight, i) => budget(weight, async () => {
    order.push(i);
    held += Math.min(weight, 50);
    running++;
    peak = Math.max(peak, held);
    most = Math.max(most, running);
    if (weight > 50) assert.equal(running, 1, "the huge one runs alone");
    await new Promise((r) => setImmediate(r));
    held -= Math.min(weight, 50);
    running--;
  })));
  assert.equal(most, 4);
  assert.equal(peak, 50);
  assert.deepEqual(order, weights.map((_, i) => i), "in the order asked, so nothing waits for ever");
});

test("a failure gives its share back", async () => {
  const budget = createBudget(10);
  await assert.rejects(budget(10, async () => {
    throw new Error("broken");
  }), /broken/);
  assert.equal(await budget(10, async () => "next"), "next");
});

test("the time left is only given once there is something to go on", () => {
  assert.equal(timeLeft(10, 1500, 60_000), "", "too few done");
  assert.equal(timeLeft(100, 1500, 2000), "", "too soon");
  assert.equal(timeLeft(100, 1500, 20_000), "about 5 min left");
  assert.equal(timeLeft(1400, 1500, 200_000), "under a minute left");
  assert.equal(timeLeft(1500, 1500, 200_000), "");
});

test("files that didn't open are named, a few at most", () => {
  assert.equal(unopenedNote([]), "");
  assert.equal(unopenedNote(["a.jpg"]), "1 file couldn't be opened as a photo: a.jpg. It may be damaged or not really a photo.");
  assert.equal(unopenedNote(["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg"]),
    "5 files couldn't be opened as photos: a.jpg, b.jpg, c.jpg and 2 more. They may be damaged or not really a photo.");
});
