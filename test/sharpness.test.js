/**
 * Is the new mosaic really closer to the main photo? The old solver (frozen in
 * old-match.js) and the new one build the same made-up face from the same
 * made-up photos, finished with the same blend and tint, and are compared by
 * structural similarity (SSIM) over the face as seen from a normal distance.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { solveMatch as oldSolve } from "./old-match.js";
import { FACE, facePicture, meanChange, photoLibrary, renderMosaic, repeatGaps, shrink, ssim } from "./face-scene.js";
import { solveMatch } from "../web/js/match.js";
import { evenTiling, mixedTiling, usualCell } from "../web/js/tiling.js";
import { PROBE, scoreDetail } from "../web/js/detail-map.js";
import { SIG_LENGTH, SIG_SIDE, cellSignatures, signatureAt } from "../web/js/signature.js";
import { rgb3x3ToLabVector } from "../web/js/color.js";
import { gradeTargetImageData } from "../web/js/imaging.js";

const [cols, rows, side, photoCount] = [40, 50, 48, 300];
const LOOK = { blend: 0.44, tint: 0.45 };
const OPTIONS = { seed: 42, minDist: 9, usageWeight: 2200, fairReuse: 4, fair: true };
const photos = photoLibrary(photoCount, side);
const groups = { groupIdx: new Int32Array(photoCount), groupCounts: Int32Array.of(photoCount) };

const drawn = new Map();
/** The face at any size, drawn once. */
function picture(w, h, look) {
  const key = `${w}|${h}|${look.skin}`;
  if (!drawn.has(key)) drawn.set(key, shrink(facePicture(w * 2, h * 2, look), w * 2, h * 2, w, h));
  return drawn.get(key);
}
const graded = (w, h, look) => {
  const data = picture(w, h, look).slice();
  gradeTargetImageData(data);
  return data;
};

/** The old 3 x 3 signature of every square of a picture. */
function oldSignatures(data, W, across, down, size) {
  const small = shrink(data, W, down * size, across * 3, down * 3);
  const out = new Float32Array(across * down * 27);
  for (let i = 0; i < across * down; i++) {
    const raw = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) for (let ch = 0; ch < 3; ch++) raw.push(small[((Math.floor(i / across) * 3 + y) * across * 3 + (i % across) * 3 + x) * 4 + ch]);
    out.set(rgb3x3ToLabVector(raw), i * 27);
  }
  return out;
}

function measure(tiling, assigned, look) {
  const target = picture(cols * 24, rows * 24, look);
  const r = renderMosaic({ tiling, assigned, photos, side, target, unitPx: 24 / tiling.per, ...LOOK });
  const far = (data) => shrink(data, r.W, r.H, r.W / 6, r.H / 6);
  return {
    face: ssim(far(r.finished), far(r.graded), r.W / 6, r.H / 6, FACE),
    unblended: ssim(far(r.tinted), far(r.graded), r.W / 6, r.H / 6, FACE),
    whole: ssim(far(r.finished), far(r.graded), r.W / 6, r.H / 6, { x: 0, y: 0, w: 1, h: 1 }),
    tint: meanChange(r.mosaic, r.tinted, r.W, r.H, FACE),
    gap: repeatGaps(tiling, assigned)[0],
  };
}

function buildOld(look) {
  const labs = new Float32Array(photoCount * 27);
  photos.forEach((p, i) => labs.set(oldSignatures(p, side, 1, 1, side), i * 27));
  const cellLabs = oldSignatures(graded(cols * 24, rows * 24, look), cols * 24, cols, rows, 24);
  const { assigned } = oldSolve({ tilesCount: photoCount, labs, ...groups, cellLabs, totalCells: cols * rows, cols, rows, options: OPTIONS });
  return measure(evenTiling(cols, rows), assigned, look);
}

function buildNew(mode, look) {
  const { scores } = scoreDetail(picture(cols * PROBE, rows * PROBE, look), cols, rows);
  const tiling = mixedTiling(cols, rows, scores, mode);
  const labs = new Float32Array(photoCount * SIG_LENGTH);
  photos.forEach((p, i) => signatureAt(p, side, 0, 0, side, labs, i * SIG_LENGTH));
  const { assigned } = solveMatch({
    tilesCount: photoCount, labs, ...groups, cols, rows, tiling, totalCells: tiling.count, options: OPTIONS,
    cellLabs: cellSignatures(tiling, graded(tiling.ucols * SIG_SIDE, tiling.urows * SIG_SIDE, look)),
    weights: Float32Array.from({ length: tiling.count }, (_, i) => scores[usualCell(tiling, i)]),
  });
  return { ...measure(tiling, assigned, look), tiling };
}

const show = (m) => ["face", "unblended", "whole", "tint", "gap"].map((k) => `${k} ${m[k].toFixed(3)}`).join("  ");

for (const [name, look] of [["light skin", {}], ["dark skin", { skin: [104, 68, 50], hair: [22, 18, 18] }]]) {
  test(`the new solver draws a sharper face than the old one, with no more tint: ${name}`, (t) => {
    const before = buildOld(look);
    t.diagnostic(`old       ${show(before)}`);
    for (const mode of ["even", "balanced", "faces"]) {
      const after = buildNew(mode, look);
      t.diagnostic(`${mode.padEnd(9)} ${show(after)}`);
      assert.ok(after.face >= before.face + 0.05, `${mode}: face ${after.face} against ${before.face}`);
      assert.ok(after.unblended >= before.unblended + 0.05, `${mode}: the tiles alone, before any blend`);
      assert.ok(after.whole >= before.whole, `${mode}: the whole picture`);
      assert.ok(after.tint <= before.tint, `${mode}: tint ${after.tint} against ${before.tint}`);
      // A photo never sits beside itself: at least three of its own widths between copies.
      assert.ok(after.gap - 1 >= 3 / after.tiling.per, `${mode}: gap ${after.gap}`);
    }
  });
}
