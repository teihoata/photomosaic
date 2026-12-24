import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CRAFTS, MAX_COLOURS, PROBE, SAMPLE, SYMBOLS, boardAt, costOf, finishPattern, partsCsv, planPattern, prepareCells, probeGrid, quantise, suggestBoards, withSpare,
} from "../web/js/pattern.js";
import { PALETTES, rgbToOklab } from "../web/js/pattern-palettes.js";
import { PARTS_PER_PAGE, packName, packPages, patternPdf, tint } from "../web/js/pattern-pdf.js";
import { paintPattern } from "../web/js/pattern-paint.js";
import { FACE, facePicture } from "./face-scene.js";

const sharp = await import("sharp").then((m) => m.default, () => null);

function prepare(plan) {
  const { cols, rows } = plan;
  const grid = probeGrid(cols, rows);
  return prepareCells(facePicture(cols * SAMPLE, rows * SAMPLE), cols, rows, { ...grid, data: facePicture(grid.cols * PROBE, grid.rows * PROBE) });
}
const PLAN = planPattern({ craft: "studs", board: "16", shape: "round", across: 3, down: 4 });
const PREPARED = prepare(PLAN);
const CHOICE = { craft: "studs", colours: 24, dither: "soft", faceCare: true };
const PATTERN = finishPattern(PLAN, quantise(PREPARED, CHOICE));
const sum = (list, key) => list.reduce((n, c) => n + c[key], 0);

test("palettes have 40 colours or more, unique names, no near-duplicates and enough symbols", () => {
  assert.equal(new Set(SYMBOLS).size, SYMBOLS.length);
  assert.ok(SYMBOLS.length >= MAX_COLOURS);
  for (const [craft, palette] of Object.entries(PALETTES)) {
    assert.ok(palette.length >= MAX_COLOURS, craft);
    assert.equal(new Set(palette.map((c) => c.name)).size, palette.length);
    const labs = palette.map((c) => rgbToOklab(c.rgb));
    for (let i = 0; i < labs.length; i++) {
      for (let j = 0; j < i; j++) {
        // About 0.02 is the least difference people see side by side.
        const d = Math.hypot(...labs[i].map((v, n) => v - labs[j][n]));
        assert.ok(d >= 0.03, `${craft}: ${palette[i].name} and ${palette[j].name} are ${d.toFixed(3)} apart`);
      }
    }
  }
});

test("a black symbol reads on every tint", () => {
  const light = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  for (const c of Object.values(PALETTES).flat()) {
    const [r, g, b] = tint(c.rgb).map(light);
    assert.ok((0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) / 0.05 >= 4.5, c.name);
  }
});

test("quantising is deterministic, stays within the colours asked for and keeps locked ones", () => {
  for (const dither of ["none", "soft", "full"]) {
    for (const colours of [8, 40]) {
      const a = quantise(PREPARED, { ...CHOICE, dither, colours });
      assert.deepEqual(quantise(prepare(PLAN), { ...CHOICE, dither, colours }), a);
      assert.ok(new Set(a).size <= colours);
    }
  }
  const flat = { ...PREPARED, labs: Float32Array.from(PREPARED.labs, (_, i) => rgbToOklab(PALETTES.studs[9].rgb)[i % 3]) };
  assert.deepEqual([...new Set(quantise(flat, { ...CHOICE, dither: "full" }))], [9], "a palette colour stays itself");
  const purple = PALETTES.studs.findIndex((c) => c.name === "Violet");
  const violet = { ...PREPARED, labs: Float32Array.from(PREPARED.labs) };
  rgbToOklab(PALETTES.studs[purple].rgb).forEach((v, i) => (violet.labs[i] = v));
  const at = (locked) => quantise(violet, { ...CHOICE, colours: 8, dither: "none", faceCare: false, locked }).includes(purple);
  assert.equal(at([]), false, "one odd piece isn't worth a colour");
  assert.equal(at(["Violet"]), true);
});

test("face care picks better colours for a face, and lays pieces closer to it", () => {
  assert.equal(PREPARED.faces.length, 1);
  // Bright bunting all round the head, so the background fights the face for eight colours.
  const bright = ["Cobalt", "Kōwhai gold", "Fern", "Fuchsia", "Lagoon", "Mandarin", "Violet", "Lime"].map((n) => rgbToOklab(PALETTES.studs.find((c) => c.name === n).rgb));
  const busy = { ...PREPARED, labs: Float32Array.from(PREPARED.labs) };
  for (let r = 0; r < PLAN.rows; r++) {
    for (let c = 0; c < PLAN.cols; c++) {
      if (Math.hypot((c / PLAN.cols - 0.5) / 0.27, (r / PLAN.rows - 0.45) / 0.3) > 1) busy.labs.set(bright[(Math.floor(c / 6) + Math.floor(r / 6)) % 8], (r * PLAN.cols + c) * 3);
    }
  }
  // Mean distance from the photo inside the face: to the nearest colour in use, and to the piece laid.
  const measure = (faceCare) => {
    const cells = quantise(busy, { ...CHOICE, colours: 8, dither: "none", faceCare });
    const labs = PALETTES.studs.map((c) => rgbToOklab(c.rgb));
    const used = [...new Set(cells)];
    let [nearest, laid, n] = [0, 0, 0];
    for (let r = Math.floor(FACE.y * PLAN.rows); r < (FACE.y + FACE.h) * PLAN.rows; r++) {
      for (let c = Math.floor(FACE.x * PLAN.cols); c < (FACE.x + FACE.w) * PLAN.cols; c++) {
        const i = r * PLAN.cols + c;
        const far = (k) => Math.hypot(...labs[k].map((v, ch) => v - busy.labs[i * 3 + ch]));
        nearest += Math.min(...used.map(far));
        laid += far(cells[i]);
        n++;
      }
    }
    return { nearest: nearest / n, laid: laid / n };
  };
  const [care, plain] = [measure(true), measure(false)];
  assert.ok(care.nearest < plain.nearest * 0.9, `${care.nearest} against ${plain.nearest}`);
  assert.ok(care.laid < plain.laid, `pieces: ${care.laid} against ${plain.laid}`);
});

test("counts add up to the grid, before and after merges, and the spare rounds up", () => {
  assert.equal(sum(PATTERN.colours, "count"), 48 * 64);
  assert.equal(new Set(PATTERN.colours.map((c) => c.symbol)).size, PATTERN.colours.length);
  const [a, b, c] = PATTERN.colours;
  const raw = quantise(PREPARED, CHOICE);
  const merged = finishPattern(PLAN, raw, [{ from: b.name, to: a.name }, { from: a.name, to: c.name }]);
  assert.equal(sum(merged.colours, "count"), 48 * 64);
  const into = merged.colours.find((k) => k.name === c.name);
  assert.equal(into.count, a.count + b.count + c.count);
  assert.equal(merged.colours.length, PATTERN.colours.length - 2);
  for (const k of merged.colours) assert.equal(k.symbol, PATTERN.colours.find((p) => p.name === k.name).symbol, "symbols stay put");
  // Into a colour that wasn't there: it takes over the symbol.
  const fresh = PALETTES.studs.find((p) => !PATTERN.colours.some((k) => k.name === p.name)).name;
  const swapped = finishPattern(PLAN, raw, [{ from: a.name, to: fresh }]);
  assert.equal(swapped.colours.find((k) => k.name === fresh).symbol, a.symbol);
  assert.deepEqual([1, 20, 100, 101].map(withSpare), [2, 21, 105, 107]);
  assert.equal(costOf(PATTERN, 0.1).dollars.toFixed(2), (sum(PATTERN.colours, "spare") * 0.1).toFixed(2));
});

test("sizes are in real units and suit the photo", () => {
  assert.deepEqual([PLAN.widthCm, PLAN.heightCm, PLAN.pieces], [38.4, 51.2, 3072]);
  assert.equal(planPattern({ craft: "stitch", board: "14", across: 2, down: 2 }).widthCm.toFixed(2), "18.14");
  for (const craft of Object.keys(CRAFTS)) {
    const [tall, wide] = [suggestBoards(craft, "", 0.8), suggestBoards(craft, "", 1.25)];
    assert.ok(tall.down > tall.across && wide.across > wide.down, craft);
  }
  assert.throws(() => planPattern({ craft: "studs", board: "16", across: 0, down: 2 }), /1 to 12/);
  assert.throws(() => planPattern({ craft: "studs", board: "48", across: 12, down: 12 }), /Use fewer plates/);
});

/** Each page's drawing commands, in order; the PDF's streams aren't compressed. */
async function pagesOf(pdf) {
  const text = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
  const count = Number(/\/Type \/Pages .*\/Count (\d+)/.exec(text)[1]);
  const pages = [...text.matchAll(/\/Type \/Page \/Parent.*?\/Contents (\d+) 0 R/g)].map(([, id]) => {
    const from = text.indexOf(`\n${id} 0 obj\n`);
    return text.slice(from, text.indexOf("endstream", from));
  });
  return { count, pages };
}

test("the PDF has the right pages, and every page's squares match the pattern", async () => {
  for (const [plan, colours] of [[PLAN, 24], [planPattern({ craft: "stitch", board: "14", across: 2, down: 1 }), 40]]) {
    const pattern = finishPattern(plan, quantise(prepare(plan), { ...CHOICE, craft: plan.craft, colours }));
    const { count, pages } = await pagesOf(await patternPdf(pattern, { title: "Whānau", price: 0.1 }));
    assert.equal(count, 1 + Math.ceil(pattern.colours.length / PARTS_PER_PAGE) + plan.boards);
    assert.equal(count, packPages(pattern));
    assert.equal(pages.length, count);
    const seen = new Uint8Array(plan.pieces);
    const bySymbol = new Map(pattern.colours.map((c) => [c.symbol, c.index]));
    pages.slice(-plan.boards).forEach((page, n) => {
      const board = boardAt(pattern, n);
      assert.ok(page.includes("(You are here)"));
      assert.ok(page.includes(` ${n + 1} of ${plan.boards})`));
      // The grid's symbols are the first boardCols * boardRows single letters, row by row.
      const symbols = [...page.matchAll(/\/F2 [\d.]+ Tf 0 g [\d.]+ [\d.]+ Td \((\\\d{3}|\\?.)\) Tj/g)]
        .map(([, s]) => (/^\\\d{3}$/.test(s) ? String.fromCharCode(parseInt(s.slice(1), 8)) : s)).slice(0, plan.boardCols * plan.boardRows);
      assert.equal(symbols.length, plan.boardCols * plan.boardRows);
      symbols.forEach((s, i) => {
        const at = (board.firstRow + Math.floor(i / plan.boardCols)) * plan.cols + board.firstCol + (i % plan.boardCols);
        assert.equal(bySymbol.get(s), pattern.cells[at], `page ${n + 1}, square ${i}`);
        seen[at]++;
      });
      assert.equal(sum(board.colours, "count"), plan.boardCols * plan.boardRows);
    });
    assert.ok(seen.every((v) => v === 1), "every piece is on exactly one page");
  }
});

test("the parts list for a spreadsheet has every colour, keeps macrons and can't be read as a sum", () => {
  const csv = partsCsv(PATTERN);
  assert.equal(csv[0], "\uFEFF");
  const lines = csv.slice(1).trimEnd().split("\r\n");
  assert.equal(lines.length, PATTERN.colours.length + 2);
  assert.ok(lines.at(-1).startsWith(`,Total,,,,,3072,`));
  const odd = { ...PATTERN, colours: [{ ...PATTERN.colours[0], name: "Kōwhai gold", symbol: "=" }] };
  assert.match(partsCsv(odd), /\r\n =,Kōwhai gold,/);
  assert.equal(packName("Whānau at Ōhope!", "beads"), "whanau-at-ohope_bead-pattern");
});

test("a painted pattern shows each piece in its own colour", () => {
  for (const craft of Object.keys(CRAFTS)) {
    const cells = Uint8Array.of(0, 8);
    const { data, width, height } = paintPattern({ craft, shape: CRAFTS[craft].shapes[0], cols: 2, rows: 1, cells }, 12);
    assert.deepEqual([width, height], [24, 12]);
    const mean = (x0) => {
      let total = 0;
      for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) total += data[(y * 24 + x0 + x) * 4 + 1];
      return total / 144;
    };
    assert.ok(mean(0) > mean(12) + 40, `${craft}: white is lighter than black`);
  }
});

test("the command line makes the same three files, and refuses bad options", { skip: !sharp && "sharp isn't installed (npm install)" }, async () => {
  const { buildPattern, parsePatternArgs } = await import("../scripts/build-pattern.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pattern-cli-"));
  try {
    const photo = path.join(dir, "face.png");
    await sharp(Buffer.from(facePicture(480, 640)), { raw: { width: 480, height: 640, channels: 4 } }).png().toFile(photo);
    const { pattern, files } = await buildPattern(["--target", photo, "--craft", "beads", "--boards", "2x3", "--title", "Nan", "--merge", "Charcoal=Ink black", "--out", dir], { log: () => {} });
    assert.equal(sum(pattern.colours, "count"), 58 * 87);
    assert.ok(!pattern.colours.some((c) => c.name === "Charcoal"));
    assert.deepEqual(files.map((f) => path.basename(f)), ["nan_bead-pattern.pdf", "nan_bead-pattern_parts.csv", "nan_bead-pattern.jpg"]);
    assert.equal((await pagesOf(new Blob([fs.readFileSync(files[0])]))).count, packPages(pattern));
    assert.equal((await sharp(files[2]).metadata()).format, "jpeg");
    assert.throws(() => parsePatternArgs(["--craft", "knitting"]), /--craft must be one of/);
    assert.throws(() => parsePatternArgs(["--boards", "3"]), /across x down/);
    assert.throws(() => parsePatternArgs(["--merge", "Tartan=Ink black"]), /no "Tartan"/);
    assert.throws(() => parsePatternArgs(["--lock", "Rust", "--merge", "Rust=Ink black"]), /locked/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
