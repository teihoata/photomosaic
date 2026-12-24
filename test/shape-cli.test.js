import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The command line's image library is its one dependency; without it this is skipped.
const sharp = await import("sharp").then((m) => m.default, () => null);
const skip = !sharp && "sharp isn't installed (npm install)";

test("the command line makes a 50 at exactly the print's pixels, and refuses bad options", { skip, timeout: 120000 }, async () => {
  const { buildShape, parseShapeArgs } = await import("../scripts/shape-mosaic.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shape-cli-"));
  try {
    const tiles = [];
    for (let i = 0; i < 24; i++) {
      const background = { r: (i * 53) % 256, g: (i * 97) % 256, b: (i * 151) % 256 };
      await sharp({ create: { width: 200, height: 200, channels: 3, background } }).jpeg().toFile(path.join(dir, `${i}.jpg`));
      tiles.push({ tileFile: `${i}.jpg`, source: `p${i}.jpg` });
    }
    const out = path.join(dir, "out");
    const made = await buildShape(["--text", "50", "--width-cm", "20", "--height-cm", "15", "--dpi", "150", "--cols", "24", "--favourites", "p5.jpg"],
      { tiles, tilesDir: dir, outDir: out, findTarget: () => "", log: () => {} });
    const print = made.written[0];
    const meta = await sharp(print).metadata();
    assert.deepEqual([meta.width, meta.height, meta.density], [1181, 886, 150]);
    assert.equal(made.assigned[made.spots[0]], 5);
    const { data } = await sharp(print).extract({ left: 0, top: 0, width: 4, height: 4 }).raw().toBuffer({ resolveWithObject: true });
    assert.ok(data.every((v) => v > 250), "the corner is white");
    assert.throws(() => parseShapeArgs(["--shape", "moon"]), /--shape must be one of/);
    assert.throws(() => parseShapeArgs(["--text", "50", "--colours", "red"]), /--colours/);
    assert.throws(() => parseShapeArgs(["--text", "50", "--faces", "1"]), /isn't an option/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
