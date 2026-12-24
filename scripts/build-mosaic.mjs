#!/usr/bin/env node
/**
 * Print-Ready Photomosaic Generator (40 x 50 cm @ 300 DPI default)
 *
 * Builds a high-resolution photomosaic of a target portrait using indexed
 * photo tiles from .cache/tiles-index.json.
 *
 * Features:
 * - Exact 40 x 50 cm @ 300 DPI output (4724 x 5906 px) with 300 DPI metadata
 * - 3x3 spatial CIELAB perceptual colour matching (matches edges & shading, not just averages)
 * - Randomized fill order so no region hogs the best tiles
 * - Minimum spatial distance + usage balancing so every photo shines without clustering
 * - Configurable subtle portrait blend (default 0.25 = 25%) + side-by-side comparison sheet
 *
 * Usage:
 *   npm run build
 *   node scripts/build-mosaic.mjs --target target/portrait.jpg --cols 40 --blend 0.25
 *   node scripts/build-mosaic.mjs --cols 48 --blend 0.20 --png
 *   node scripts/build-mosaic.mjs --wall 3x3 --panel 50x70 --gap 2 --bleed
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { rgb3x3ToLabVector, labVectorDistSq } from "./color.mjs";
import { exportWall } from "./wall-export.mjs";
import { LAYOUTS, PANEL_SIZES, WALL_DEFAULTS, photosNeeded, planWall, printedTiles, sharpDetail } from "../web/js/wall-piece.js";
import { evenTiling } from "../web/js/tiling.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TARGET_DIR = path.join(ROOT, "target");
const CACHE_DIR = path.join(ROOT, ".cache");
const TILES_DIR = path.join(CACHE_DIR, "tiles");
const INDEX_PATH = path.join(CACHE_DIR, "tiles-index.json");
const OUT_DIR = path.join(ROOT, "output");

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".tif", ".tiff"]);

function parseArgs(argv) {
  const args = {
    target: "",
    widthCm: 40,
    heightCm: 50,
    dpi: 300,
    cols: 40, // 40 x 50 = 2,000 tiles (1 cm / 118 px each at 300 DPI)
    blend: 0.44, // portrait blend level; higher values bring the target through more strongly
    faceBoost: 0, // optional smooth Gaussian clarity boost over --faces regions (e.g. 0.24)
    tileTint: 0.45, // 45% per-tile mean-colour calibration (preserves crisp photo contrast)
    minDist: 9, // avoid repeating same photo within 9 tiles
    usageWeight: 2200, // strongly encourage using thousands of unique photos
    groupBalanceWeight: 0, // penalize over-represented source groups (auto-enabled if groups exist)
    maxGroupShare: 0.28, // default hard cap per branch
    groupCaps: "", // optional explicit caps e.g. "source_a=0.18,source_b=0.10"
    maxReuse: 0, // 0 = unlimited, 1 = strictly zero repeats (every tile unique!)
    priorityGroups: "", // comma-separated groups guaranteed to be placed before others
    fair: true, // equal share per source group ("water-filling"), small groups limited by --fair-reuse
    fairReuse: 4, // max times any one photo may repeat when filling a small branch's share
    groupAlias: "", // comma-separated merge pairs e.g. "family_google=family"
    seed: 42,
    png: false,
    cropPosition: "attention", // attention | center | top | north
    wall: "", // a wall piece: one of the LAYOUTS in web/js/wall-piece.js, e.g. 3x3
    panel: WALL_DEFAULTS.panel,
    turn: WALL_DEFAULTS.turn, // auto | portrait | landscape
    gapCm: WALL_DEFAULTS.gapCm,
    edgeCm: WALL_DEFAULTS.edgeCm,
    bleed: false,
    format: "pdf", // pdf | jpeg | both
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--target" && argv[i + 1]) args.target = path.resolve(argv[++i]);
    else if (a === "--width-cm" && argv[i + 1]) args.widthCm = Number(argv[++i]) || 40;
    else if (a === "--height-cm" && argv[i + 1]) args.heightCm = Number(argv[++i]) || 50;
    else if (a === "--dpi" && argv[i + 1]) args.dpi = Number(argv[++i]) || 300;
    else if (a === "--cols" && argv[i + 1]) args.cols = args.colsAsked = Math.max(8, Number(argv[++i]) || 40);
    else if (a === "--blend" && argv[i + 1]) args.blend = Math.min(0.85, Math.max(0, Number(argv[++i])));
    else if (a === "--face-boost" && argv[i + 1]) args.faceBoost = Math.min(0.45, Math.max(0, Number(argv[++i])));
    else if (a === "--min-dist" && argv[i + 1]) args.minDist = Math.max(0, Number(argv[++i]));
    else if (a === "--usage-weight" && argv[i + 1]) args.usageWeight = Math.max(0, Number(argv[++i]));
    else if (a === "--group-balance" && argv[i + 1]) args.groupBalanceWeight = Math.max(0, Number(argv[++i]));
    else if (a === "--max-group-share" && argv[i + 1]) args.maxGroupShare = Math.min(1, Math.max(0.05, Number(argv[++i])));
    else if (a === "--group-caps" && argv[i + 1]) args.groupCaps = argv[++i];
    else if (a === "--max-reuse" && argv[i + 1]) args.maxReuse = Math.max(0, Number(argv[++i]));
    else if (a === "--priority-groups" && argv[i + 1]) args.priorityGroups = argv[++i];
    else if (a === "--tile-tint" && argv[i + 1]) args.tileTint = Math.min(0.8, Math.max(0, Number(argv[++i])));
    else if (a === "--seed" && argv[i + 1]) args.seed = Number(argv[++i]) || 42;
    else if (a === "--crop" && argv[i + 1]) args.cropPosition = argv[++i];
    else if (a === "--png") args.png = true;
    else if (a === "--wall") args.wall = argv[++i] ?? "missing";
    else if (a === "--panel" && argv[i + 1]) args.panel = argv[++i].toLowerCase();
    else if (a === "--turn" && argv[i + 1]) args.turn = argv[++i];
    else if (a === "--gap" && argv[i + 1]) args.gapCm = argv[++i];
    else if (a === "--frame-edge" && argv[i + 1]) args.edgeCm = argv[++i];
    else if (a === "--bleed") args.bleed = true;
    else if (a === "--format" && argv[i + 1]) args.format = argv[++i];
    else if (a === "--no-fair") args.fair = false;
    else if (a === "--faces" && argv[i + 1]) {
      FACE_REGIONS = argv[++i].split(";").filter(Boolean).map((f) => {
        const [cx, cy, rx, ry, w] = f.split(",").map(Number);
        return { cx, cy, rx, ry, w: Number.isFinite(w) ? w : 1 };
      });
    }
    else if (a === "--fair-reuse" && argv[i + 1]) args.fairReuse = Math.max(1, Number(argv[++i]));
    else if (a === "--group-alias" && argv[i + 1]) args.groupAlias = argv[++i];
  }
  return args;
}

function findTargetImage(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      throw new Error(`Target image not found: ${explicitPath}`);
    }
    return explicitPath;
  }
  if (!fs.existsSync(TARGET_DIR)) {
    throw new Error(`Target directory not found: ${TARGET_DIR}`);
  }
  const files = fs
    .readdirSync(TARGET_DIR)
    .filter((f) => !f.startsWith(".") && IMAGE_EXTS.has(path.extname(f).toLowerCase()))
    .sort();
  if (files.length === 0) {
    throw new Error(
      `No target portrait found in ${TARGET_DIR}.\nPlace a photo in target/ (e.g. target/portrait.jpg) and run again.`
    );
  }
  return path.join(TARGET_DIR, files[0]);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Face-clarity regions (normalized 0..1 in the cropped 4:5 portrait). Override with
// --faces "cx,cy,rx,ry[,weight];..." when using a different target photo.
// Optional normalized regions (cx, cy, rx, ry, weight in 0..1); use --faces to set.
let FACE_REGIONS = [];

/** `part` places the buffers in a larger picture, for a wall piece made one panel at a time. */
function blendBuffers(mosaicRgb, targetRgb, blend, width = 0, height = 0, faceBoost = 0, part = { x: 0, y: 0, width, height }) {
  const out = Buffer.allocUnsafe(mosaicRgb.length);
  // Smooth feathered ellipses around optional focus regions
  // (normalized 0..1 coordinates of the cropped portrait)
  const regions = FACE_REGIONS.map((f) => ({ ...f, peak: faceBoost * (f.w ?? 1) }));

  for (let i = 0, px = 0; i < mosaicRgb.length; i += 3, px++) {
    let localBlend = blend;
    if (faceBoost > 0 && width > 0 && height > 0) {
      const x = (part.x + (px % width)) / part.width;
      const y = (part.y + Math.floor(px / width)) / part.height;
      let extra = 0;
      for (let r = 0; r < regions.length; r++) {
        const reg = regions[r];
        const dx = (x - reg.cx) / reg.rx;
        const dy = (y - reg.cy) / reg.ry;
        const d2 = dx * dx + dy * dy;
        if (d2 < 4.0) {
          // Smooth Gaussian falloff — completely invisible transition
          const w = Math.exp(-0.55 * d2) * reg.peak;
          if (w > extra) extra = w;
        }
      }
      localBlend = Math.min(0.84, blend + extra);
    }

    const inv = 1 - localBlend;
    // As localBlend increases over faces, shift more toward crisp linear detail
    // so faces and fine features stay clear
    const linearShare = faceBoost > 0 ? Math.min(0.82, 0.45 + (localBlend - blend) * 1.4) : 0.45;
    const softShare = 1 - linearShare;

    for (let c = 0; c < 3; c++) {
      const m = mosaicRgb[i + c] / 255;
      const t = targetRgb[i + c] / 255;
      const softLight =
        t < 0.5
          ? 2 * m * t + m * m * (1 - 2 * t)
          : 2 * m * (1 - t) + Math.sqrt(m) * (2 * t - 1);
      const linear = m * inv + t * localBlend;
      const combined = (m * inv + softLight * localBlend) * softShare + linear * linearShare;
      out[i + c] = Math.max(0, Math.min(255, Math.round(combined * 255)));
    }
  }
  return out;
}

/** The wall piece asked for, with the size and tile count to match, or null. */
async function wallPlan(args, targetPath) {
  if (!args.wall) return null;
  if (!LAYOUTS.some((l) => l.id === args.wall)) throw new Error(`--wall must be one of ${LAYOUTS.map((l) => l.id).join(", ")}.`);
  if (!PANEL_SIZES.some((p) => p.id === args.panel)) throw new Error(`--panel must be one of ${PANEL_SIZES.map((p) => p.id).join(", ")}.`);
  if (!["pdf", "jpeg", "both"].includes(args.format)) throw new Error("--format must be pdf, jpeg or both.");
  const { autoOrient } = await sharp(targetPath, { failOn: "none" }).metadata();
  const wall = planWall({ layout: args.wall, panel: args.panel, turn: args.turn, gapCm: args.gapCm, edgeCm: args.edgeCm }, autoOrient, args.dpi);
  args.widthCm = wall.widthCm;
  args.heightCm = wall.heightCm;
  if (!args.colsAsked) {
    const detail = sharpDetail(wall);
    args.cols = wall.widthPx <= wall.heightPx ? detail : Math.round((detail * wall.widthPx) / wall.heightPx);
  }
  return wall;
}

/** --text or --shape asks for a shape mosaic, made by shape-mosaic.mjs. */
async function shapeMain(argv) {
  if (!fs.existsSync(INDEX_PATH)) throw new Error(`Tile index not found at ${INDEX_PATH}.\nRun \`npm run prepare-tiles\` first.`);
  const { tiles } = JSON.parse(fs.readFileSync(INDEX_PATH, "utf8"));
  if (!tiles?.length) throw new Error("Tile index is empty. Add photos and run `npm run prepare-tiles`.");
  const { buildShape } = await import("./shape-mosaic.mjs");
  await buildShape(argv, { tiles, tilesDir: TILES_DIR, outDir: OUT_DIR, findTarget: findTargetImage });
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--text") || argv.includes("--shape")) return shapeMain(argv);
  const args = parseArgs(argv);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  if (!fs.existsSync(INDEX_PATH)) {
    throw new Error(
      `Tile index not found at ${INDEX_PATH}.\nRun \`npm run prepare-tiles\` first.`
    );
  }

  const targetPath = findTargetImage(args.target);
  const index = JSON.parse(fs.readFileSync(INDEX_PATH, "utf8"));
  const tiles = index.tiles;

  if (!tiles || tiles.length === 0) {
    throw new Error("Tile index is empty. Add photos and run `npm run prepare-tiles`.");
  }

  const wall = await wallPlan(args, targetPath);
  const targetWidthPx = wall ? wall.widthPx : Math.round((args.widthCm / 2.54) * args.dpi);
  const targetHeightPx = wall ? wall.heightPx : Math.round((args.heightCm / 2.54) * args.dpi);
  const cols = args.cols;
  const rows = Math.round((cols * args.heightCm) / args.widthCm);
  const totalCells = cols * rows;
  const tileRenderPx = Math.round(targetWidthPx / cols);
  const mosaicW = cols * tileRenderPx;
  const mosaicH = rows * tileRenderPx;

  console.log("=== Building Photomosaic ===\n");
  console.log(`Target portrait : ${path.relative(ROOT, targetPath)}`);
  console.log(`Available tiles : ${tiles.length} unique photos`);
  console.log(`Print size      : ${args.widthCm} x ${args.heightCm} cm @ ${args.dpi} DPI (${targetWidthPx} x ${targetHeightPx} px)`);
  console.log(`Mosaic grid     : ${cols} cols x ${rows} rows = ${totalCells} tiles (${(args.widthCm / cols).toFixed(2)} cm / ${tileRenderPx} px per tile)`);
  console.log(`Portrait blend  : ${Math.round(args.blend * 100)}%\n`);
  if (wall) {
    const { needed, repeats, level } = photosNeeded(printedTiles(wall, evenTiling(cols, rows)), tiles.length);
    console.log(`Wall piece      : ${wall.layoutLabel}, ${wall.panelLabel}, ${wall.gapCm} cm between frames`);
    console.log(`On the wall     : ${wall.outerWidthCm.toFixed(1)} x ${wall.outerHeightCm.toFixed(1)} cm, frames (${wall.edgeCm} cm edge) and gaps included`);
    if (level !== "good") console.log(`Note            : ${needed}+ photos look best at this size. With ${tiles.length}, each repeats about ${repeats} times.`);
    console.log("");
    // A small library still has to fill a large wall.
    args.fairReuse = Math.max(args.fairReuse, Math.ceil((totalCells / tiles.length) * 1.25));
  }

  // 1. Prepare target portrait cropped to exact mosaic aspect ratio
  const positionOption =
    args.cropPosition === "attention"
      ? sharp.strategy.attention
      : args.cropPosition;

  // A whole wall at full size would not fit in memory. The photo itself is
  // smaller than that anyway, so each panel enlarges its own part later.
  const fit = wall ? Math.min(1, 6000 / Math.max(mosaicW, mosaicH)) : 1;
  const targetAlignedPng = await sharp(targetPath, { failOn: "none" })
    .rotate()
    .resize(Math.round(mosaicW * fit), Math.round(mosaicH * fit), {
      fit: "cover",
      position: positionOption,
    })
    // Gentle clarity/contrast boost so highlights and facial features stay clear
    .linear(1.12, -12)
    .modulate({ saturation: 1.08 })
    .sharpen({ sigma: 1.2 })
    .removeAlpha()
    .toColorspace("srgb")
    .png()
    .toBuffer();

  // Sample target at (cols*3) x (rows*3) so every cell gets a 3x3 LAB vector
  const targetGridRaw = await sharp(targetAlignedPng)
    .resize(cols * 3, rows * 3, { fit: "fill" })
    .raw()
    .toBuffer();

  // Extract 3x3 LAB vectors for all cells
  const cellLabs = new Array(totalCells);
  const subBuf = Buffer.allocUnsafe(27);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ptr = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const pxIdx = ((r * 3 + sy) * (cols * 3) + (c * 3 + sx)) * 3;
          subBuf[ptr++] = targetGridRaw[pxIdx];
          subBuf[ptr++] = targetGridRaw[pxIdx + 1];
          subBuf[ptr++] = targetGridRaw[pxIdx + 2];
        }
      }
      cellLabs[r * cols + c] = rgb3x3ToLabVector(subBuf);
    }
  }

  // 2. Match tiles in randomized order with spatial anti-clumping + usage balance
  console.log("Matching tiles using 3x3 perceptual CIELAB colour space...");
  const rand = mulberry32(args.seed);
  const order = Array.from({ length: totalCells }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }

  const assigned = new Int32Array(totalCells).fill(-1);
  const usageCount = new Int32Array(tiles.length);
  const tilePositions = Array.from({ length: tiles.length }, () => []);
  const minDistSq = args.minDist * args.minDist;

  // Group-level balancing: cap large groups and give every source group a fair share
  const aliases = {};
  for (const pair of (args.groupAlias || "").split(",")) {
    const [k, v] = pair.split("=").map((s) => s && s.trim());
    if (k && v) aliases[k] = v;
  }
  for (const t of tiles) t.group = aliases[t.group] || t.group || "default";
  const groupNames = [...new Set(tiles.map((t) => t.group || "default"))];
  const hasMultipleGroups = groupNames.length > 1;
  const groupIndexByName = new Map(groupNames.map((g, idx) => [g, idx]));
  const tileGroupIdx = Int32Array.from(tiles, (t) =>
    groupIndexByName.get(t.group || "default")
  );
  const groupCounts = new Int32Array(groupNames.length);
  for (let t = 0; t < tiles.length; t++) groupCounts[tileGroupIdx[t]]++;

  // Parse optional explicit per-group caps (--group-caps "source_a=0.18,source_b=0.10,...")
  const explicitCaps = {};
  if (args.groupCaps) {
    for (const pair of args.groupCaps.split(",")) {
      const [k, v] = pair.split("=").map((s) => s.trim());
      if (k && Number(v) > 0) explicitCaps[k] = Number(v);
    }
  }

  // Compute balanced target share & hard cap per group
  const sqrtWeights = groupNames.map((_, idx) => Math.sqrt(groupCounts[idx]));
  const sumSqrt = sqrtWeights.reduce((a, b) => a + b, 0);
  const targetPerGroupArr = groupNames.map((name, idx) =>
    explicitCaps[name]
      ? explicitCaps[name] * totalCells
      : Math.min(totalCells * args.maxGroupShare, (sqrtWeights[idx] / sumSqrt) * totalCells)
  );
  const sumTarget = targetPerGroupArr.reduce((a, b) => a + b, 0);
  for (let i = 0; i < targetPerGroupArr.length; i++) {
    targetPerGroupArr[i] = (targetPerGroupArr[i] / sumTarget) * totalCells;
  }

  let maxTilesByGroup = groupNames.map((name) =>
    Math.ceil(totalCells * (explicitCaps[name] ?? args.maxGroupShare))
  );

  // Fair branch balance: every branch gets the same share, except branches too small
  // to fill it without repeating each photo more than --fair-reuse times.
  // (Water-filling: find level L with sum(min(capacity_i, L)) = totalCells.)
  if (args.fair && hasMultipleGroups && Object.keys(explicitCaps).length === 0) {
    const reuseLimit = args.maxReuse > 0 ? Math.min(args.maxReuse, args.fairReuse) : args.fairReuse;
    const caps = groupNames.map((_, idx) => groupCounts[idx] * reuseLimit);
    let lo = 0, hi = totalCells;
    for (let it = 0; it < 60; it++) {
      const mid = (lo + hi) / 2;
      const sum = caps.reduce((a, c) => a + Math.min(c, mid), 0);
      if (sum < totalCells) lo = mid; else hi = mid;
    }
    const fairTargets = caps.map((c) => Math.min(c, hi));
    for (let i = 0; i < fairTargets.length; i++) targetPerGroupArr[i] = fairTargets[i];
    maxTilesByGroup = fairTargets.map((t, i) => Math.min(caps[i], Math.ceil(t * 1.03) + 2));
    if (args.maxReuse === 0) args.maxReuse = args.fairReuse;
    console.log(`Fair branch balance on (max ${reuseLimit} repeats per photo).`);
  }

  const groupUsage = new Int32Array(groupNames.length);
  const effectiveGroupWeight =
    args.groupBalanceWeight > 0
      ? args.groupBalanceWeight
      : hasMultipleGroups
        ? 22000
        : 0;

  const prioritySet = new Set(
    args.priorityGroups
      ? args.priorityGroups.split(",").map((s) => s.trim()).filter(Boolean)
      : []
  );
  const tileIsPriority = Uint8Array.from(tiles, (t) =>
    prioritySet.has(t.group || "default") ? 1 : 0
  );

  // If priorityGroups + maxReuse=1 are set, guarantee every priority photo gets
  // its best-matching cell first, then fill the rest with non-priority photos (zero repeats!)
  if (args.maxReuse === 1 && prioritySet.size > 0) {
    const priorityIndices = [];
    for (let t = 0; t < tiles.length; t++) {
      if (tileIsPriority[t]) priorityIndices.push(t);
    }
    // Shuffle priority tiles so they claim best cells fairly across the whole image
    for (let i = priorityIndices.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [priorityIndices[i], priorityIndices[j]] = [priorityIndices[j], priorityIndices[i]];
    }
    // Assign each priority tile to its best available cell (up to totalCells)
    for (const t of priorityIndices) {
      if (usageCount[t] >= 1) continue;
      let bestCell = -1;
      let bestScore = Infinity;
      for (let c = 0; c < totalCells; c++) {
        if (assigned[c] !== -1) continue;
        const score = labVectorDistSq(cellLabs[c], tiles[t].lab);
        if (score < bestScore) {
          bestScore = score;
          bestCell = c;
        }
      }
      if (bestCell === -1) break;
      assigned[bestCell] = t;
      usageCount[t]++;
      groupUsage[tileGroupIdx[t]]++;
    }
  }

  for (let step = 0; step < order.length; step++) {
    const cellIdx = order[step];
    if (assigned[cellIdx] !== -1) continue;
    const row = Math.floor(cellIdx / cols);
    const col = cellIdx % cols;
    const cellLab = cellLabs[cellIdx];

    let bestTile = -1;
    let bestScore = Infinity;

    for (let t = 0; t < tiles.length; t++) {
      // Hard max-reuse cap (e.g. --max-reuse 1 => strictly zero repeats!)
      if (args.maxReuse > 0 && usageCount[t] >= args.maxReuse) {
        continue;
      }

      const gIdx = tileGroupIdx[t];
      // Hard cap so no branch exceeds its allowed share (skip cap if maxReuse=1 needs to fill)
      if (
        args.maxReuse !== 1 &&
        hasMultipleGroups &&
        groupUsage[gIdx] >= maxTilesByGroup[gIdx]
      ) {
        continue;
      }

      let score = labVectorDistSq(cellLab, tiles[t].lab);

      // Strong quadratic usage penalty so thousands of unique photos are used
      const u = usageCount[t];
      score += u * args.usageWeight + u * u * (args.usageWeight * 0.45);

      // Group balance so a large library doesn't crowd out smaller sources
      if (args.maxReuse !== 1 && effectiveGroupWeight > 0) {
        const ratio = groupUsage[gIdx] / Math.max(1, targetPerGroupArr[gIdx]);
        score += ratio * ratio * effectiveGroupWeight;
      }

      // Strong spatial anti-repeat penalty
      if (args.minDist > 0 && tilePositions[t].length > 0) {
        const positions = tilePositions[t];
        for (let p = 0; p < positions.length; p++) {
          const dr = positions[p][0] - row;
          const dc = positions[p][1] - col;
          const d2 = dr * dr + dc * dc;
          if (d2 <= minDistSq) {
            score += 180000 / Math.max(1, d2);
          }
        }
      }

      if (score < bestScore) {
        bestScore = score;
        bestTile = t;
      }
    }

    if (bestTile === -1) {
      throw new Error(
        `Not enough unique photos (${tiles.length}) for ${totalCells} cells with --max-reuse ${args.maxReuse}`
      );
    }

    assigned[cellIdx] = bestTile;
    usageCount[bestTile]++;
    groupUsage[tileGroupIdx[bestTile]]++;
    tilePositions[bestTile].push([row, col]);
  }

  const uniqueUsed = usageCount.filter((c) => c > 0).length;
  const maxReuse = Math.max(...usageCount);
  console.log(`Matched ${totalCells} cells using ${uniqueUsed} unique photos (max reuse: ${maxReuse}x).`);
  if (hasMultipleGroups) {
    console.log("Group balance:");
    groupNames.forEach((name, idx) => {
      const pct = ((groupUsage[idx] / totalCells) * 100).toFixed(1);
      console.log(`  - ${name}: ${groupUsage[idx]} tiles (${pct}%)`);
    });
  }
  console.log("");

  if (wall) {
    await exportWall({ wall, targetPng: targetAlignedPng, targetGrid: targetGridRaw, tiles, tilesDir: TILES_DIR, assigned, cols, rows, args, blendBuffers, outDir: OUT_DIR, root: ROOT });
    return;
  }

  // 3. Load and resize only the used tiles into memory once (super fast!)
  console.log("Rendering high-resolution 300 DPI mosaic canvas...");
  const tileRawCache = new Map();
  const usedTileIndices = [];
  for (let t = 0; t < tiles.length; t++) {
    if (usageCount[t] > 0) usedTileIndices.push(t);
  }

  await Promise.all(
    usedTileIndices.map(async (t) => {
      const tileFile = path.join(TILES_DIR, tiles[t].tileFile);
      const raw = await sharp(tileFile)
        .resize(tileRenderPx, tileRenderPx, { fit: "fill" })
        .removeAlpha()
        .toColorspace("srgb")
        .raw()
        .toBuffer();
      tileRawCache.set(t, raw);
    })
  );

  // Assemble full raw RGB mosaic buffer directly (much faster than thousands of composite calls)
  const mosaicRaw = Buffer.allocUnsafe(mosaicW * mosaicH * 3);
  const rowStride = mosaicW * 3;
  const tileRowBytes = tileRenderPx * 3;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tileBuf = tileRawCache.get(assigned[r * cols + c]);
      const baseDstY = r * tileRenderPx;
      const baseDstX = c * tileRenderPx * 3;
      for (let ty = 0; ty < tileRenderPx; ty++) {
        const srcOffset = ty * tileRowBytes;
        const dstOffset = (baseDstY + ty) * rowStride + baseDstX;
        tileBuf.copy(mosaicRaw, dstOffset, srcOffset, srcOffset + tileRowBytes);
      }
    }
  }

  // 4. Per-tile mean-colour calibration + subtle portrait blend
  const targetRaw = await sharp(targetAlignedPng).raw().toBuffer();

  // Calibrate each tile's average RGB slightly toward the cell's target RGB
  // (keeps each photo's internal sharpness and detail while helping the target portrait read)
  if (args.tileTint > 0) {
    const tint = args.tileTint;
    const tileArea = tileRenderPx * tileRenderPx;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let sumMR = 0, sumMG = 0, sumMB = 0;
        let sumTR = 0, sumTG = 0, sumTB = 0;
        const baseY = r * tileRenderPx;
        const baseX = c * tileRenderPx * 3;
        for (let ty = 0; ty < tileRenderPx; ty++) {
          const rowOff = (baseY + ty) * rowStride + baseX;
          for (let tx = 0; tx < tileRowBytes; tx += 3) {
            const idx = rowOff + tx;
            sumMR += mosaicRaw[idx];
            sumMG += mosaicRaw[idx + 1];
            sumMB += mosaicRaw[idx + 2];
            sumTR += targetRaw[idx];
            sumTG += targetRaw[idx + 1];
            sumTB += targetRaw[idx + 2];
          }
        }
        const dR = ((sumTR - sumMR) / tileArea) * tint;
        const dG = ((sumTG - sumMG) / tileArea) * tint;
        const dB = ((sumTB - sumMB) / tileArea) * tint;
        for (let ty = 0; ty < tileRenderPx; ty++) {
          const rowOff = (baseY + ty) * rowStride + baseX;
          for (let tx = 0; tx < tileRowBytes; tx += 3) {
            const idx = rowOff + tx;
            mosaicRaw[idx] = Math.max(0, Math.min(255, Math.round(mosaicRaw[idx] + dR)));
            mosaicRaw[idx + 1] = Math.max(0, Math.min(255, Math.round(mosaicRaw[idx + 1] + dG)));
            mosaicRaw[idx + 2] = Math.max(0, Math.min(255, Math.round(mosaicRaw[idx + 2] + dB)));
          }
        }
      }
    }
  }

  const blendedRaw =
    args.blend > 0
      ? blendBuffers(mosaicRaw, targetRaw, args.blend, mosaicW, mosaicH, args.faceBoost)
      : mosaicRaw;

  const baseImg = sharp(blendedRaw, {
    raw: { width: mosaicW, height: mosaicH, channels: 3 },
  });

  // Save print-ready JPEG (exact 40x50cm @ 300 DPI metadata)
  const printJpg = path.join(
    OUT_DIR,
    `mosaic_${args.widthCm}x${args.heightCm}cm_${args.dpi}dpi.jpg`
  );
  await baseImg
    .clone()
    .resize(targetWidthPx, targetHeightPx, { fit: "fill" })
    .withMetadata({ density: args.dpi })
    .jpeg({ quality: 97, chromaSubsampling: "4:4:4" })
    .toFile(printJpg);

  if (args.png) {
    const printPng = path.join(
      OUT_DIR,
      `mosaic_${args.widthCm}x${args.heightCm}cm_${args.dpi}dpi.png`
    );
    await baseImg
      .clone()
      .resize(targetWidthPx, targetHeightPx, { fit: "fill" })
      .withMetadata({ density: args.dpi })
      .png({ compressionLevel: 6 })
      .toFile(printPng);
  }

  // Save quick web preview (proper 4:5 aspect ratio!)
  const previewJpg = path.join(OUT_DIR, "preview_web.jpg");
  const previewH = 1400;
  const previewW = Math.round((previewH * args.widthCm) / args.heightCm);
  await baseImg
    .clone()
    .resize(previewW, previewH, { fit: "fill" })
    .jpeg({ quality: 92 })
    .toFile(previewJpg);

  // Save 1:1 print-scale close-up (8x8 tiles from upper-center face region)
  const cropSize = Math.min(mosaicW, mosaicH, tileRenderPx * 8);
  const cropLeft = Math.max(0, Math.floor((mosaicW - cropSize) / 2));
  const cropTop = Math.max(0, Math.floor((mosaicH - cropSize) * 0.35));
  const closeupJpg = path.join(OUT_DIR, "closeup_1to1.jpg");
  await sharp(blendedRaw, {
    raw: { width: mosaicW, height: mosaicH, channels: 3 },
  })
    .extract({ left: cropLeft, top: cropTop, width: cropSize, height: cropSize })
    .jpeg({ quality: 95 })
    .toFile(closeupJpg);

  // Save 4-panel blend comparison (35%, 44%, 52%, 60%)
  const blendLevels = [0.35, 0.44, 0.52, 0.60];
  const panelW = 500;
  const panelH = Math.round((panelW * args.heightCm) / args.widthCm);
  const panels = await Promise.all(
    blendLevels.map(async (b) => {
      const raw = b > 0 ? blendBuffers(mosaicRaw, targetRaw, b) : mosaicRaw;
      return sharp(raw, {
        raw: { width: mosaicW, height: mosaicH, channels: 3 },
      })
        .resize(panelW, panelH)
        .png()
        .toBuffer();
    })
  );

  const comparisonJpg = path.join(OUT_DIR, "blend_comparison_35_44_52_60.jpg");
  await sharp({
    create: {
      width: panelW * blendLevels.length,
      height: panelH,
      channels: 3,
      background: { r: 20, g: 20, b: 20 },
    },
  })
    .composite(
      panels.map((input, idx) => ({
        input,
        left: idx * panelW,
        top: 0,
      }))
    )
    .jpeg({ quality: 92 })
    .toFile(comparisonJpg);

  console.log("Done! Generated files:");
  console.log(`  Print-ready : ${path.relative(ROOT, printJpg)}`);
  console.log(`  Web preview : ${path.relative(ROOT, previewJpg)}`);
  console.log(`  1:1 closeup : ${path.relative(ROOT, closeupJpg)}`);
  console.log(`  Blend strip : ${path.relative(ROOT, comparisonJpg)} (35% | 44% | 52% | 60%)`);
}

main().catch((err) => {
  console.error("\nError:", err.message);
  process.exit(1);
});
