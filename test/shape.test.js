import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FIGURES, FONTS, SHAPE_DEFAULTS, figurePolys, fitPolys, loadFont, makeLook, planShape, shapeCellLabs, shapePolys, textPolys,
} from "../web/js/shape.js";
import { checkLook, coverageWindow, hiddenTiles, paintShape, pixelEdges } from "../web/js/shape-paint.js";
import { solveMatch } from "../web/js/match.js";
import { cellEdges, resolveSize } from "../web/js/print-size.js";
import { allowedSizes, evenTiling } from "../web/js/tiling.js";
import { planWall } from "../web/js/wall-piece.js";
import { photoIndex } from "../web/js/photo-key.js";
import { exportKey } from "../web/js/outputs.js";

const font = await loadFont("anton");
const fifty = { ...SHAPE_DEFAULTS, kind: "text", text: "50" };
const size = resolveSize({ preset: "40x50", orientation: "landscape" });
const look = makeLook(fifty, textPolys(font, "50"), size.widthPx / size.heightPx);

/** Is a print pixel inside? */
const at = (l, x, y, W = size.widthPx, H = size.heightPx) => coverageWindow(pixelEdges(l.polys, W, H), x, y, 1, 1)[0];

test("a square rasterises exactly, with soft edges only on the edge", () => {
  const edges = pixelEdges([[0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75]], 10, 10);
  const mask = coverageWindow(edges, 0, 0, 10, 10);
  assert.equal(mask[5 * 10 + 5], 255);
  assert.equal(mask[0], 0);
  assert.equal(mask[5 * 10 + 2], 128);
  assert.equal(mask.reduce((a, b) => a + b, 0) / 255 > 24.9, true);
  // A window is the same pixels as that part of the whole.
  assert.deepEqual([...coverageWindow(edges, 2, 5, 3, 1)], [...mask.slice(52, 55)]);
});

test("a 50 at print size: strokes are solid, holes and margins are empty", () => {
  const xs = look.polys.flatMap((p) => p.filter((_, i) => i % 2 === 0));
  const ys = look.polys.flatMap((p) => p.filter((_, i) => i % 2 === 1));
  assert.ok(Math.min(...xs) >= 0.02 && Math.max(...xs) <= 0.98 && Math.min(...ys) >= 0.02 && Math.max(...ys) <= 0.98);
  // The zero is the right-hand glyph: its left stroke is ink, its middle a hole.
  const zero = look.polys.filter((p) => p[0] > 0.5);
  assert.equal(zero.length, 2, "outer outline and counter");
  const box = zero.map((p) => {
    const x = p.filter((_, i) => i % 2 === 0);
    const y = p.filter((_, i) => i % 2 === 1);
    return { x0: Math.min(...x), x1: Math.max(...x), y0: Math.min(...y), y1: Math.max(...y) };
  }).sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0));
  const [outer, inner] = box;
  const px = (fx, fy) => at(look, Math.floor(fx * size.widthPx), Math.floor(fy * size.heightPx));
  assert.equal(px((inner.x0 + inner.x1) / 2, (inner.y0 + inner.y1) / 2), 0, "hole");
  assert.equal(px((outer.x0 + inner.x0) / 2, (outer.y0 + outer.y1) / 2), 255, "stroke");
  assert.equal(px(0.005, 0.005), 0, "margin");
});

test("macrons and accents draw in every font, and bad text is explained", async () => {
  for (const { id } of FONTS) {
    const f = await loadFont(id);
    for (const word of ["Māui", "WHĀNAU", "ĒĪŌŪ ēīōū", "Zoë José"]) assert.ok(textPolys(f, word).length >= word.replace(" ", "").length, `${id} ${word}`);
    // The macron is its own mark above the letter.
    assert.ok(textPolys(f, "ā").length > textPolys(f, "a").length, id);
    // A decomposed macron is the same word.
    assert.deepEqual(textPolys(f, "a\u0304"), textPolys(f, "ā"));
  }
  assert.throws(() => textPolys(font, "  "), /Type a number/);
  assert.throws(() => textPolys(font, "x".repeat(15)), /14 letters/);
  assert.throws(() => textPolys(font, "50 🎉"), /can't draw/);
});

test("every picture fits the page and fills a sensible share of it", () => {
  for (const id of Object.keys(FIGURES)) {
    const polys = fitPolys(figurePolys(id), 0.8);
    assert.ok(polys.flat().every((v) => v >= 0 && v <= 1), id);
    const mask = coverageWindow(pixelEdges(polys, 400, 500), 0, 0, 400, 500);
    const share = mask.reduce((a, b) => a + b, 0) / 255 / mask.length;
    assert.ok(share > 0.08 && share < 0.85, `${id} ${share}`);
  }
  // Both main islands of New Zealand are there, the North above the South.
  const [north, south] = figurePolys("nz");
  const top = (p) => Math.min(...p.filter((_, i) => i % 2));
  assert.ok(top(north) < top(south));
  assert.throws(() => figurePolys("moon"), /shapes/);
});

test("small tiles follow the edge, favourites get large ones inside, outside tiles are blank", () => {
  const { tiling, hidden, inside, spots } = planShape(look, 50, 40, allowedSizes(118, 1, 200), 4);
  assert.equal(tiling.per, 2);
  for (let i = 0; i < tiling.count; i++) {
    if (inside[i] > 0.02 && inside[i] < 0.98) assert.equal(tiling.sizes[i], 1, `tile ${i} crosses the edge`);
    if (hidden[i]) assert.ok(inside[i] < 0.01);
    if (inside[i] > 0.01) assert.equal(hidden[i], 0);
  }
  assert.equal(spots.length, 4);
  for (const i of spots) {
    assert.equal(tiling.sizes[i], 4);
    assert.ok(inside[i] > 0.999);
  }
  const ghost = planShape({ ...look, outside: "ghost" }, 50, 40);
  assert.equal(ghost.hidden.reduce((a, b) => a + b, 0), 0);
  assert.deepEqual(hiddenTiles(look, tiling), hidden);
});

/** A library of made-up colours, matched into the 50. */
function solved(tilesCount, outside = "white", pinned = []) {
  const l = { ...look, outside };
  const plan = planShape(l, 50, 40, { small: true, large: true }, pinned.length);
  const labs = Float32Array.from({ length: tilesCount * 48 }, (_, i) => (i % 3 === 0 ? 20 + ((Math.floor(i / 48) * 37) % 70) : ((Math.floor(i / 48) * 11) % 40) - 20));
  const result = solveMatch({
    tilesCount, labs, groupIdx: new Int32Array(tilesCount), groupCounts: Int32Array.of(tilesCount),
    cellLabs: shapeCellLabs(plan.inside, labs, 48), totalCells: plan.tiling.count, cols: 50, rows: 40,
    tiling: plan.tiling, weights: plan.weights, hidden: plan.hidden,
    pinned: plan.spots.map((cell, i) => [cell, pinned[i]]), options: { noTouch: true, meanOnly: true },
  });
  return { ...plan, ...result, labs, look: l };
}

test("no photo sits next to itself, edge or corner, and blank tiles use none up", () => {
  for (const tilesCount of [30, 120]) {
    const { tiling, assigned, hidden, usageCount, spots } = solved(tilesCount, "white", [7, 3]);
    for (let v = 0; v < tiling.urows; v++) {
      for (let u = 0; u < tiling.ucols; u++) {
        const a = tiling.owner[v * tiling.ucols + u];
        for (const [du, dv] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
          const [x, y] = [u + du, v + dv];
          if (x < 0 || x >= tiling.ucols || y >= tiling.urows) continue;
          const b = tiling.owner[y * tiling.ucols + x];
          if (a !== b && !hidden[a] && !hidden[b]) assert.notEqual(assigned[a], assigned[b], `${tilesCount} photos: tiles ${a} and ${b}`);
        }
      }
    }
    assert.deepEqual(spots.map((i) => assigned[i]), [7, 3]);
    const shown = tiling.count - hidden.reduce((a, b) => a + b, 0);
    assert.equal(usageCount.reduce((a, b) => a + b), shown);
    // A blank tile borrows a photo that shows, so files carry nothing extra.
    const visible = new Set(assigned.filter((_, i) => !hidden[i]));
    assert.ok(assigned.every((t) => visible.has(t)));
    const { numberAt, photos } = photoIndex(tiling, assigned, hidden);
    assert.equal(photos.length, visible.size);
    assert.ok(numberAt.every((n, i) => (n === 0) === Boolean(hidden[i])));
  }
});

test("the shape reads: dark photos inside, light ones in the faint surround", () => {
  const { assigned, inside, labs } = solved(120, "ghost");
  const mean = (want) => {
    const picked = [...assigned.keys()].filter((i) => want(inside[i]));
    return picked.reduce((n, i) => n + labs[assigned[i] * 48], 0) / picked.length;
  };
  assert.ok(mean((s) => s > 0.99) + 10 < mean((s) => s < 0.01));
});

test("painting: outside is white, soft or faint; inside is kept, tinted or graded", () => {
  const half = [[0, 0, 0.5, 0, 0.5, 1, 0, 1]];
  const paint = (changes) => {
    const data = new Uint8ClampedArray([40, 120, 200, 255, 40, 120, 200, 255]);
    paintShape(data, { polys: half.map((p) => [...p]), mode: "natural", colours: ["#ff0000"], outside: "white", soft: "#f3e9d7", ...changes }, 0, 0, 2, 1, 2, 1);
    return [[...data.slice(0, 3)], [...data.slice(4, 7)]];
  };
  assert.deepEqual(paint({}), [[40, 120, 200], [255, 255, 255]]);
  assert.deepEqual(paint({ outside: "soft" })[1], [243, 233, 215]);
  assert.ok(paint({ outside: "ghost" })[1].every((v) => v > 200 && v < 255));
  const [red] = paint({ mode: "tint" });
  assert.ok(red[0] > red[1] && red[0] > red[2]);
  const graded = paint({ mode: "gradient", colours: ["#ff0000", "#0000ff"], polys: [[0, 0, 1, 0, 1, 1, 0, 1]] });
  assert.ok(graded[0][0] > graded[1][0] && graded[1][2] > graded[0][2]);
});

test("print and wall sizes are the same as for a portrait", () => {
  assert.deepEqual([size.widthPx, size.heightPx], [5906, 4724]);
  const edges = cellEdges(size.widthPx, 100);
  assert.deepEqual([edges[0], edges.at(-1)], [0, 5906]);
  const wall = planWall({ layout: "3x1", panel: "a3", gapCm: 2, edgeCm: 1.5 }, { width: 3, height: 1 });
  assert.ok(wall.panels.every((p) => (p.widthPx === 3508 && p.heightPx === 4961) || (p.widthPx === 4961 && p.heightPx === 3508)));
  // One wide word across the wall: each panel is painted as its window of the whole.
  const across = makeLook(fifty, textPolys(font, "WHĀNAU"), wall.widthPx / wall.heightPx);
  const p = wall.panels[1];
  const edgesAll = pixelEdges(across.polys, wall.widthPx, wall.heightPx);
  const y = p.y + Math.floor(p.heightPx / 2);
  assert.deepEqual(coverageWindow(edgesAll, p.x, y, 50, 1), coverageWindow(edgesAll, 0, y, wall.widthPx, 1).slice(p.x, p.x + 50));
});

test("an uploaded look is checked, and a change of shape makes old files stale", () => {
  assert.deepEqual(checkLook(look), look);
  for (const bad of [null, { ...look, polys: [] }, { ...look, polys: [[0, 0, 1, 1]] }, { ...look, polys: [[0, 0, 9, 0, 1, 1]] }, { ...look, mode: "x" }, { ...look, soft: "red" }, { ...look, colours: ["url(x)"] }]) {
    assert.equal(checkLook(bad), null);
  }
  const inputs = { size, sizeOk: true, crop: { cx: 0.5, cy: 0.5, zoom: 1 }, borderStyle: "none", solvedId: 1 };
  assert.notEqual(exportKey({ ...inputs, shapeKey: "50" }), exportKey({ ...inputs, shapeKey: "60" }));
  assert.equal(shapePolys({ kind: "figure", figure: "star" }).length, 1);
  assert.equal(evenTiling(2, 2).count, 4);
});
