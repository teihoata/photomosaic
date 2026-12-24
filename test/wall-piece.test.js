import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LAYOUTS, PANEL_SIZES, WALL_DEFAULTS, checkWall, detailRange, panelPrintSize, photosNeeded, planWall, printedTiles, sharpDetail, wallNames, wallSize,
} from "../web/js/wall-piece.js";
import { framePositions, hangingGuidePdf } from "../web/js/wall-guide.js";
import { pieceScene } from "../web/js/wall.js";
import { artBoxes, printDimensions } from "../web/js/print-pdf.js";
import { MM } from "../web/js/pdf.js";
import { gridFor, cellEdges } from "../web/js/print-size.js";
import { evenTiling } from "../web/js/tiling.js";
import { crc32, makeZip } from "../web/js/zip-write.js";
import { readZipEntries } from "../web/js/zip.js";
import { createJpegEncoder } from "../web/js/jpeg-encoder.js";

const plan = (over = {}, photo = null, dpi) => planWall({ ...WALL_DEFAULTS, turn: "portrait", ...over }, photo, dpi);
const every = (fn) => {
  for (const { id: layout } of LAYOUTS) {
    for (const { id: panel } of PANEL_SIZES) for (const turn of ["portrait", "landscape"]) for (const gapCm of [0, 2, 3.3]) fn(plan({ layout, panel, turn, gapCm }), `${layout} ${panel} ${turn} gap ${gapCm}`);
  }
};
const mmPerPx = 25.4 / 300;

test("every panel prints at its frame's size, to well within a millimetre", () => {
  every((wall, name) => {
    for (const p of wall.panels) {
      assert.ok(Math.abs(p.widthPx * mmPerPx - p.widthCm * 10) < 0.05, `${name}: width`);
      assert.ok(Math.abs(p.heightPx * mmPerPx - p.heightCm * 10) < 0.05, `${name}: height`);
      // Whole pixels never drift from the measured place by more than a fraction of a millimetre.
      assert.ok(Math.abs(p.x * mmPerPx - p.xCm * 10) < 0.25, `${name}: across`);
      assert.ok(Math.abs(p.y * mmPerPx - p.yCm * 10) < 0.25, `${name}: down`);
    }
  });
  const a4 = plan({ layout: "2x2", panel: "a4" });
  assert.deepEqual(panelPrintSize(a4.panels[0]), { widthPx: 2480, heightPx: 3508, widthCm: 21, heightCm: 29.7 });
});

test("panels and gaps add up to the whole picture exactly, in pixels and in cm", () => {
  every((wall, name) => {
    if (wall.layout === "triptych") return;
    const across = wall.panels.filter((p) => p.row === 0);
    const down = wall.panels.filter((p) => p.col === 0);
    for (const [line, at, size, total, cmSize, cmTotal] of [
      [across, "x", "widthPx", wall.widthPx, "widthCm", wall.widthCm], [down, "y", "heightPx", wall.heightPx, "heightCm", wall.heightCm],
    ]) {
      let next = 0;
      for (const p of line) {
        assert.equal(p[at], next, `${name}: no overlap and no lost strip`);
        next = p[at] + p[size] + wall.apartPx;
      }
      assert.equal(next - wall.apartPx, total, `${name}: ends at the picture's edge`);
      const cm = line.reduce((n, p) => n + p[cmSize], 0) + (line.length - 1) * wall.apartCm;
      assert.ok(Math.abs(cm - cmTotal) < 1e-9, name);
    }
  });
});

test("with no gap, every pixel of the picture is in exactly one panel", () => {
  for (const layout of ["2x1", "3x2", "3x3"]) {
    const wall = plan({ layout, panel: "a4", gapCm: 0, edgeCm: 0 }, null, 30);
    const seen = new Uint8Array(wall.widthPx * wall.heightPx);
    for (const p of wall.panels) for (let y = 0; y < p.heightPx; y++) for (let x = 0; x < p.widthPx; x++) seen[(p.y + y) * wall.widthPx + p.x + x]++;
    assert.ok(seen.every((n) => n === 1), layout);
  }
});

test("the frame's own edge counts, so lines meet across real frames", () => {
  const wall = plan({ layout: "3x3", panel: "40x50", gapCm: 2, edgeCm: 1.5 });
  assert.equal(wall.apartCm, 5);
  assert.deepEqual([wall.widthCm, wall.heightCm], [130, 160]);
  assert.deepEqual([wall.outerWidthCm, wall.outerHeightCm], [133, 163]);
  const frames = framePositions(wall);
  for (const f of frames) assert.deepEqual([f.width, f.height], [43, 53]);
  assert.equal(frames[1].left - (frames[0].left + frames[0].width), 2, "the gap measured between frames");
  assert.equal(frames[3].top - (frames[0].top + frames[0].height), 2);
});

test("a triptych has one large panel with the next size down centred either side", () => {
  const wall = plan({ layout: "triptych", panel: "50x70" });
  assert.deepEqual(wall.panels.map((p) => [p.widthCm, p.heightCm, p.yCm]), [[40, 50, 10], [50, 70, 0], [40, 50, 10]]);
  assert.equal(wall.heightCm, 70);
  assert.equal(wall.widthCm, 140);
  assert.equal(wall.panels[2].x + wall.panels[2].widthPx, wall.widthPx);
  assert.equal(wall.panels[1].x, wall.panels[0].widthPx + wall.apartPx);
});

test("frames turn whichever way loses less of the photo", () => {
  const auto = (layout, width, height) => planWall({ ...WALL_DEFAULTS, layout, turn: "auto" }, { width, height }).turn;
  assert.equal(auto("3x3", 3000, 4000), "portrait");
  assert.equal(auto("3x3", 4000, 3000), "landscape");
  assert.equal(auto("2x1", 4000, 3000), "portrait", "two tall frames side by side make a wide picture");
  assert.equal(planWall(WALL_DEFAULTS).turn, "portrait");
});

test("bad choices are refused in plain words", () => {
  assert.throws(() => checkWall({ ...WALL_DEFAULTS, gapCm: "" }), /gap between frames must be between 0 and 20 cm/);
  assert.throws(() => checkWall({ ...WALL_DEFAULTS, edgeCm: -1 }), /edge/);
  assert.throws(() => checkWall({ ...WALL_DEFAULTS, layout: "5x5" }), RangeError);
  assert.equal(checkWall({ ...WALL_DEFAULTS, gapCm: "2.5" }).gapCm, 2.5);
});

test("a lower DPI keeps the same centimetres for every panel", () => {
  const [full, low] = [plan({ layout: "3x2" }), plan({ layout: "3x2" }, null, 230)];
  assert.deepEqual(low.panels.map((p) => [p.xCm, p.yCm, p.widthCm]), full.panels.map((p) => [p.xCm, p.yCm, p.widthCm]));
  assert.equal(low.panels[0].widthPx, 3622);
  assert.equal(printDimensions(panelPrintSize(low.panels[0])).dpi, 230);
});

test("a panel's PDF is its frame's size, with the usual bleed", () => {
  const { panels } = plan({ layout: "3x1", panel: "30x40" });
  const boxes = artBoxes(printDimensions(panelPrintSize(panels[1])), { bleed: true, marks: true });
  const mm = ([x0, y0, x1, y1]) => [(x1 - x0) / MM, (y1 - y0) / MM].map(Math.round);
  assert.deepEqual([mm(boxes.trim), mm(boxes.bleed)], [[300, 400], [306, 406]]);
});

test("files are named by row and column, and by nothing personal", () => {
  const wall = plan({ layout: "3x2", panel: "a3" });
  const names = wallNames(wall, { bleed: true });
  assert.equal(names.zip, "mosaic-wall_3x2_A3.zip");
  assert.equal(names.pdf(wall.panels[4]), "panel-5_row-2_col-2_print_bleed.pdf");
  assert.equal(names.jpeg(wall.panels[5]), "panel-6_row-2_col-3.jpg");
  assert.equal(new Set(wall.panels.map(names.pdf)).size, 6);
  // Any changed choice makes earlier downloads out of date.
  const keys = [{}, { gapCm: 5, edgeCm: 0 }, { layout: "2x1" }, { turn: "landscape" }].map((o) => wallSize(plan(o)).filename);
  assert.equal(new Set(keys).size, 4);
});

test("tiles stay sharp, and only those that show are counted", () => {
  every((wall, name) => {
    const { min, max } = detailRange(wall);
    const detail = sharpDetail(wall);
    assert.ok(detail >= min && detail <= max, name);
    assert.ok(gridFor(wall, max).total <= 20600, `${name}: matching stays quick`);
    assert.ok(Math.min(wall.widthPx, wall.heightPx) / detail <= 260, `${name}: photos aren't blown up`);
  });
  const none = plan({ layout: "2x1", gapCm: 0, edgeCm: 0 });
  assert.equal(printedTiles(none, evenTiling(20, 13)), 260);
  const wide = plan({ layout: "2x1", gapCm: 20, edgeCm: 0 }); // 100 cm across, the middle 20 hidden
  assert.equal(printedTiles(wide, evenTiling(50, 25)), 40 * 25);
});

test("a small library is warned about", () => {
  assert.deepEqual(photosNeeded(12000, 300), { needed: 1200, repeats: 40, level: "poor" });
  assert.deepEqual(photosNeeded(12000, 900), { needed: 1200, repeats: 13, level: "fair" });
  assert.equal(photosNeeded(12000, 1200).level, "good");
  assert.equal(photosNeeded(500, 0).needed, 200);
});

test("cells reach the wall's edges", () => {
  const wall = plan({ layout: "3x3", panel: "50x70" });
  assert.equal(cellEdges(wall.widthPx, 190).at(-1), wall.widthPx);
});

test("the wall preview keeps every size and scale guide inside the picture", () => {
  every((wall, name) => {
    for (const guide of ["sofa", "person"]) {
      const s = pieceScene(wall, guide, { width: 960, height: 840 });
      assert.ok(s.left > 20 && s.left + wall.outerWidthCm * s.scale < 940, `${name} ${guide}: across`);
      assert.ok(s.floor - (s.bottom + wall.outerHeightCm) * s.scale > 20, `${name} ${guide}: up`);
      if (guide === "sofa") assert.ok(s.bottom > 85, `${name}: clear of the sofa`);
    }
  });
});

const tinyJpeg = () => {
  const e = createJpegEncoder({ width: 40, height: 50, dpi: 72 });
  e.write(new Uint8Array(40 * 50 * 4).fill(128));
  return new Blob(e.finish(), { type: "image/jpeg" });
};

test("the hanging guide is one page that fits, for every layout", async () => {
  for (const { id: layout } of LAYOUTS) {
    for (const turn of ["portrait", "landscape"]) {
      const wall = plan({ layout, turn, panel: "50x70" });
      const pdf = await hangingGuidePdf({ wall, preview: tinyJpeg(), title: "Mosaic wall piece", names: wallNames(wall, { bleed: true }), bleed: true, date: new Date(2026, 11, 24) });
      const text = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
      assert.match(text, /\/Type \/Pages[^\n]*\/Count 1/);
      for (const m of text.matchAll(/ ([-\d.]+) Td/g)) assert.ok(Number(m[1]) > 20, `${layout} ${turn}: text stays on the page`);
      for (const bit of ["Paper template", "24/12/2026", "Leave 2 cm between frames"]) assert.ok(text.includes(bit), bit);
      for (const p of wall.panels) assert.ok(text.includes(`(${p.number}) Tj`), `panel ${p.number}`);
    }
  }
});

test("the ZIP opens again, with the right checksums", async () => {
  assert.equal(await crc32(new Blob(["123456789"])), 0xcbf43926);
  const files = [{ name: "a.jpg", blob: new Blob(["first"]) }, { name: "b.png", blob: new Blob(["second one"]) }];
  const zip = await makeZip(files, { date: new Date(2026, 11, 24, 10, 30) });
  const { entries } = await readZipEntries(zip, "z");
  assert.deepEqual(await Promise.all(entries.map(async (e) => [e.path, await (await e.load()).text()])), [["z/a.jpg", "first"], ["z/b.png", "second one"]]);
});

test("the JPEG writer checks its rows and writes size and density", () => {
  const e = createJpegEncoder({ width: 40, height: 50, dpi: 300 });
  e.write(new Uint8Array(40 * 20 * 4));
  assert.throws(() => e.finish(), /only 20/);
  assert.throws(() => e.write(new Uint8Array(7)), /whole/);
  assert.throws(() => e.write(new Uint8Array(40 * 31 * 4)), /More rows/);
  e.write(new Uint8Array(40 * 30 * 4));
  const bytes = Buffer.concat(e.finish());
  assert.equal(bytes.readUInt16BE(14), 300);
  assert.deepEqual([...bytes.subarray(-2)], [0xff, 0xd9]);
});

test("the JPEG writer's picture is the one it was given", async (t) => {
  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    return t.skip("sharp isn't installed");
  }
  const [width, height] = [187, 133]; // not a multiple of the 16 px blocks
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([x, 255 - y, (x + y) / 2, 255], (y * width + x) * 4);
  const e = createJpegEncoder({ width, height });
  for (let y = 0; y < height; y += 21) e.write(rgba.subarray(y * width * 4, Math.min(height, y + 21) * width * 4));
  const jpeg = Buffer.concat(e.finish());
  const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [width, height]);
  let worst = 0;
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(data[i * 3 + c] - rgba[i * 4 + c]));
  assert.ok(worst <= 8, `off by up to ${worst}`);
});
