import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowedSizes, evenTiling, hitTile, mixedTiling, packTiling, sizeCounts, stepTile, tileRect, tilesIn, unpackTiling, usualCell,
} from "../web/js/tiling.js";
import { PROBE, detectFaces, facesInCrop, scoreDetail } from "../web/js/detail-map.js";
import { cellEdges } from "../web/js/print-size.js";
import { FIT, hitCell } from "../web/js/viewer.js";
import { nextBestTile, solveMatch } from "../web/js/match.js";
import { facePicture } from "./face-scene.js";

const scoresFor = (cols, rows, look) => scoreDetail(facePicture(cols * PROBE, rows * PROBE, look), cols, rows);

test("tiles cover the print exactly at any size: no gap, no overlap, no crossed band", () => {
  for (const [cols, rows] of [[40, 50], [41, 51], [16, 20], [128, 72], [17, 1]]) {
    const { scores } = scoresFor(cols, rows);
    for (const mode of ["even", "balanced", "faces"]) {
      const t = mixedTiling(cols, rows, scores, mode);
      for (const [W, H] of [[4724, 5906], [1290, 2796]]) {
        const [xs, ys] = [cellEdges(W, t.ucols), cellEdges(H, t.urows)];
        let area = 0;
        for (let i = 0; i < t.count; i++) {
          const w = xs[t.xs[i] + t.sizes[i]] - xs[t.xs[i]];
          const h = ys[t.ys[i] + t.sizes[i]] - ys[t.ys[i]];
          assert.ok(w > 0 && h > 0);
          area += w * h;
          assert.equal(Math.floor(t.ys[i] / t.band), Math.floor((t.ys[i] + t.sizes[i] - 1) / t.band), "inside one band");
        }
        assert.equal(area, W * H, `${cols} x ${rows} ${mode}`);
      }
      assert.ok(t.owner.every((i) => i >= 0 && i < t.count));
    }
  }
});

test("small tiles go to the face and large ones to the plain background, on any skin", () => {
  for (const look of [{}, { skin: [104, 68, 50], hair: [22, 18, 18] }, { skin: [246, 214, 196], hair: [200, 170, 110] }]) {
    const { scores, faces } = scoresFor(40, 50, look);
    assert.equal(faces.length, 1);
    const balanced = mixedTiling(40, 50, scores, "balanced");
    const sizeAt = (t, x, y) => t.sizes[hitTile(t, FIT, x, y)];
    for (const x of [0.42, 0.58]) assert.equal(sizeAt(balanced, x, 0.42), 1, "eyes");
    assert.equal(sizeAt(balanced, 0.5, 0.573), 1, "mouth");
    assert.equal(sizeAt(balanced, 0.06, 0.06), 4, "background");
    const small = (mode) => new Map(sizeCounts(mixedTiling(40, 50, scores, mode))).get(1) ?? 0;
    assert.ok(small("faces") > small("balanced") && small("balanced") > 0);
  }
});

test("a plain skin-coloured wall is not taken for a face", () => {
  const wall = new Uint8ClampedArray(20 * PROBE * 25 * PROBE * 4);
  for (let i = 0; i < wall.length; i += 4) wall.set([214, 170, 140, 255], i);
  const { scores, faces } = scoreDetail(wall, 20, 25);
  assert.equal(faces.length, 0);
  assert.ok(scores.every((s) => s === 0));
});

test("the browser's own face finder is used where there is one, and never breaks the page", async () => {
  class Works {
    async detect() {
      return [{ boundingBox: { x: 100, y: 50, width: 200, height: 100 }, landmarks: [{ type: "eye", locations: [{ x: 150, y: 80 }] }] }];
    }
  }
  const [face] = await detectFaces({}, 400, 200, { Detector: Works });
  assert.deepEqual(face, { x: 0.25, y: 0.25, w: 0.5, h: 0.5, features: [{ x: 0.375, y: 0.4 }] });
  assert.deepEqual(await detectFaces({}, 1, 1, { Detector: undefined }), []);
  assert.deepEqual(await detectFaces({}, 1, 1, { Detector: class { detect() { return Promise.reject(new Error("no")); } } }), []);
  assert.deepEqual(await detectFaces({}, 1, 1, { Detector: class { detect() { return new Promise(() => {}); } }, timeoutMs: 5 }), []);
  // Zoomed into the right half, the face moves with the crop; one outside it is gone.
  const crop = { x: 200, y: 0, w: 200, h: 200 };
  const [seen] = facesInCrop([face], crop, 400, 200);
  assert.deepEqual([seen.x, seen.w], [-0.5, 1]);
  assert.equal(facesInCrop([{ x: 0, y: 0, w: 0.2, h: 0.2 }], crop, 400, 200).length, 0);
});

test("sizes that would be specks or a blur are not offered", () => {
  assert.deepEqual(allowedSizes(118, 1, 200), { small: true, large: true }); // 40 x 50 cm, 40 across
  assert.deepEqual(allowedSizes(34, 0.29, 200), { small: false, large: false }); // A4, 72 across
  assert.deepEqual(allowedSizes(295, 2.5, 200), { small: true, large: false }); // 40 x 50 cm, 16 across
  assert.deepEqual(allowedSizes(32, null, 200), { small: true, large: true }); // phone wallpaper
  const { scores } = scoresFor(20, 25);
  assert.equal(mixedTiling(20, 25, scores, "faces", { small: false, large: false }).per, 1);
  assert.ok(mixedTiling(20, 25, scores, "faces", { small: true, large: false }).sizes.every((s) => s < 4));
});

test("taps and arrow keys find mixed tiles", () => {
  const t = mixedTiling(40, 50, scoresFor(40, 50).scores, "balanced");
  const inner = { x: 0.1, y: 0.05, w: 0.8, h: 0.8 };
  for (let i = 0; i < t.count; i++) {
    const r = tileRect(t, i, inner);
    assert.equal(hitTile(t, FIT, r.x + r.w / 2, r.y + r.h / 2, inner), i);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const next = stepTile(t, i, dx, dy);
      const edge = dx > 0 ? t.xs[i] + t.sizes[i] === t.ucols : dx < 0 ? t.xs[i] === 0 : dy > 0 ? t.ys[i] + t.sizes[i] === t.urows : t.ys[i] === 0;
      assert.equal(next === i, edge);
    }
  }
  assert.equal(hitTile(t, FIT, 0.02, 0.5, inner), -1);
  const even = evenTiling(12, 9);
  assert.equal(hitTile(even, FIT, 0.6, 0.6), hitCell(FIT, 0.6, 0.6, 12, 9));
  assert.equal(usualCell(even, 50), 50);
  assert.deepEqual(tilesIn(even, 1, 2, 0, 1), [1, 2, 13, 14]);
});

test("a tiling is saved small and comes back whole, or not at all", () => {
  const t = mixedTiling(20, 25, scoresFor(20, 25).scores, "faces");
  assert.deepEqual(unpackTiling(20, 25, structuredClone(packTiling(t))), t);
  assert.deepEqual(unpackTiling(20, 25, packTiling(evenTiling(20, 25))), evenTiling(20, 25));
  const packed = packTiling(t);
  assert.equal(unpackTiling(20, 25, { ...packed, cells: packed.cells.slice(3) }), null, "a gap");
  assert.equal(unpackTiling(20, 25, { ...packed, cells: [...packed.cells, 0, 0, 1] }), null, "an overlap");
  assert.equal(unpackTiling(21, 25, packed), null, "another grid");
});

test("the solver fills mixed tiles, keeps swaps, shares groups and ends its progress", () => {
  const { scores } = scoresFor(20, 25);
  const tiling = mixedTiling(20, 25, scores, "balanced");
  const tilesCount = 60;
  const ramp = (count) => Float32Array.from({ length: count * 48 }, (_, i) => (Math.floor(i / 48) * 100) / count);
  const input = {
    tilesCount, labs: ramp(tilesCount), cellLabs: ramp(tiling.count), totalCells: tiling.count, cols: 20, rows: 25, tiling,
    groupIdx: Int32Array.from({ length: tilesCount }, (_, i) => (i < 20 ? 0 : 1)), groupCounts: Int32Array.of(20, 40),
    weights: Float32Array.from({ length: tiling.count }, (_, i) => scores[usualCell(tiling, i)]), options: { fair: true },
    pinned: [[0, 59], [tiling.count - 1, 59]],
  };
  const steps = [];
  const { assigned, usageCount } = solveMatch(input, (step, total) => steps.push(step / total));
  assert.ok(assigned.every((t) => t >= 0 && t < tilesCount));
  assert.equal(assigned[0], 59);
  assert.equal(assigned[tiling.count - 1], 59);
  const counted = new Int32Array(tilesCount);
  for (const t of assigned) counted[t]++;
  assert.deepEqual(counted, usageCount, "trading places never changes the counts");
  assert.equal(steps.at(-1), 1);
  assert.ok(steps.every((s, i) => i === 0 || s >= steps[i - 1]));
  assert.deepEqual(solveMatch(input).assigned, assigned, "same answer twice");
  const next = nextBestTile({ ...input, assigned, excluded: [assigned[9]] }, 9);
  assert.ok(next >= 0 && next !== assigned[9]);
});
