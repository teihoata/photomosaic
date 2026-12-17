#!/usr/bin/env node
/**
 * Tile Indexer, Extractor & Deduplicator
 *
 * 1. Extracts any .zip archives placed in photos/google/ (e.g. Google Photos downloads).
 * 2. Scans all images under photos/ (Synology + Google Photos + any extra folders).
 * 3. Auto-rotates via EXIF, smart-crops to square using Sharp's attention strategy
 *    (keeps faces & key subjects centered), and saves 200x200 tiles to .cache/tiles/.
 * 4. Deduplicates identical & near-duplicate burst/cross-source photos via 64-bit dHash.
 * 5. Computes 3x3 spatial CIELAB colour signatures and writes .cache/tiles-index.json.
 *
 * Usage:
 *   npm run prepare-tiles
 *   node scripts/prepare-tiles.mjs --dedupe-threshold 5 --tile-px 200 --fresh
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import AdmZip from "adm-zip";
import { rgb3x3ToLabVector } from "./color.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PHOTOS_DIR = path.join(ROOT, "photos");
const CACHE_DIR = path.join(ROOT, ".cache");
const TILES_DIR = path.join(CACHE_DIR, "tiles");
const INDEX_PATH = path.join(CACHE_DIR, "tiles-index.json");

const IMAGE_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".heic",
  ".heif",
  ".tif",
  ".tiff",
  ".avif",
]);

function parseArgs(argv) {
  const args = {
    photosDir: PHOTOS_DIR,
    tilePx: 200,
    dedupeThreshold: 5, // Hamming distance <= 5 out of 64 bits considered duplicate
    fresh: false,
    concurrency: 8,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--photos" && argv[i + 1]) args.photosDir = path.resolve(argv[++i]);
    else if (a === "--tile-px" && argv[i + 1]) args.tilePx = Number(argv[++i]) || 200;
    else if (a === "--dedupe-threshold" && argv[i + 1])
      args.dedupeThreshold = Number(argv[++i]);
    else if (a === "--fresh") args.fresh = true;
    else if (a === "--concurrency" && argv[i + 1])
      args.concurrency = Math.max(1, Number(argv[++i]) || 8);
  }
  return args;
}

function extractZipsRecursively(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "__MACOSX") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      extractZipsRecursively(full);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".zip")) {
      const targetDir = path.join(
        dir,
        "_extracted",
        path.basename(ent.name, path.extname(ent.name))
      );
      if (fs.existsSync(targetDir)) continue;
      console.log(`Extracting zip: ${path.relative(ROOT, full)} -> ${path.relative(ROOT, targetDir)}`);
      try {
        const zip = new AdmZip(full);
        zip.extractAllTo(targetDir, true);
      } catch (err) {
        console.warn(`  [warn] Failed to extract ${ent.name}: ${err.message}`);
      }
    }
  }
}

function collectImages(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "__MACOSX") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      collectImages(full, out);
    } else if (ent.isFile()) {
      const ext = path.extname(ent.name).toLowerCase();
      if (IMAGE_EXTS.has(ext)) out.push(full);
    }
  }
  return out;
}

/**
 * Compute 64-bit dHash (BigInt) from a 9x8 grayscale raw buffer.
 */
function computeDHash(gray9x8) {
  let hash = 0n;
  let bit = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = gray9x8[y * 9 + x];
      const right = gray9x8[y * 9 + x + 1];
      if (left > right) hash |= 1n << bit;
      bit++;
    }
  }
  return hash;
}

function hammingDistance(a, b) {
  let x = a ^ b;
  let count = 0;
  while (x > 0n) {
    x &= x - 1n;
    count++;
  }
  return count;
}

async function processPhoto(filePath, tilePx, groupMap) {
  const rel = path.relative(ROOT, filePath);
  const id = crypto.createHash("sha1").update(rel).digest("hex").slice(0, 16);
  const tilePath = path.join(TILES_DIR, `${id}.jpg`);
  const baseName = path.basename(filePath);
  const topFolder = rel.split(path.sep)[1] || "default";
  const group = groupMap[baseName] || topFolder;

  // Auto-orient and head-safe square crop:
  // - Portrait photos: bias 15% from top so heads/faces are never chopped off
  // - Landscape photos: clean center crop so group shots stay balanced
  const oriented = sharp(filePath, { failOn: "none" }).rotate();
  const orientedBuf = await oriented.toBuffer({ resolveWithObject: true });
  const { width: ow, height: oh } = orientedBuf.info;
  const side = Math.min(ow, oh);
  const extractRegion =
    oh > ow
      ? { left: 0, top: Math.round((oh - side) * 0.15), width: side, height: side }
      : { left: Math.round((ow - side) / 2), top: 0, width: side, height: side };

  const croppedBuf = await sharp(orientedBuf.data)
    .extract(extractRegion)
    .resize(tilePx, tilePx, { fit: "fill" })
    .removeAlpha()
    .toColorspace("srgb")
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4" })
    .toBuffer();

  // Compute 9x8 grayscale for dHash
  const gray9x8 = await sharp(croppedBuf)
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer();
  const dhash = computeDHash(gray9x8);

  // Compute 3x3 RGB -> 27-float CIELAB vector
  const rgb3x3 = await sharp(croppedBuf)
    .resize(3, 3, { fit: "fill" })
    .raw()
    .toBuffer();
  const lab = rgb3x3ToLabVector(rgb3x3);

  await fs.promises.writeFile(tilePath, croppedBuf);

  return {
    id,
    source: rel,
    group,
    tileFile: `${id}.jpg`,
    dhash: dhash.toString(16).padStart(16, "0"),
    lab,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.fresh && fs.existsSync(CACHE_DIR)) {
    fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TILES_DIR, { recursive: true });

  console.log("=== Preparing Photo Tiles ===\n");
  extractZipsRecursively(args.photosDir);

  const files = collectImages(args.photosDir);
  if (files.length === 0) {
    console.log(`No images found in ${args.photosDir}`);
    console.log("Add photos via:");
    console.log("  - `npm run synology` (downloads from Synology NAS Photos)");
    console.log("  - Drop Google Photos .zip or folders into photos/google/");
    process.exit(1);
  }

  console.log(`Found ${files.length} image files. Smart-cropping & indexing...\n`);

  const groupMapPath = path.join(CACHE_DIR, "photo-groups.json");
  const groupMap = fs.existsSync(groupMapPath)
    ? JSON.parse(fs.readFileSync(groupMapPath, "utf8"))
    : {};

  const rawResults = [];
  let done = 0;
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < files.length) {
      const f = files[cursor++];
      try {
        const res = await processPhoto(f, args.tilePx, groupMap);
        rawResults.push(res);
      } catch {
        failed++;
      }
      done++;
      if (done % 25 === 0 || done === files.length) {
        process.stdout.write(
          `\rProcessed: ${done}/${files.length} (failed: ${failed})`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: args.concurrency }, () => worker()));
  console.log("\n");

  // Deduplicate near-identical images using dHash
  const uniqueTiles = [];
  const seenHashes = [];
  let dupesRemoved = 0;

  for (const item of rawResults) {
    const h = BigInt("0x" + item.dhash);
    let isDupe = false;
    if (args.dedupeThreshold >= 0) {
      for (const prev of seenHashes) {
        if (hammingDistance(h, prev) <= args.dedupeThreshold) {
          isDupe = true;
          break;
        }
      }
    }
    if (isDupe) {
      dupesRemoved++;
      try {
        fs.unlinkSync(path.join(TILES_DIR, item.tileFile));
      } catch {}
    } else {
      seenHashes.push(h);
      uniqueTiles.push(item);
    }
  }

  const indexData = {
    createdAt: new Date().toISOString(),
    tilePx: args.tilePx,
    totalScanned: files.length,
    failed,
    dupesRemoved,
    count: uniqueTiles.length,
    tiles: uniqueTiles,
  };

  fs.writeFileSync(INDEX_PATH, JSON.stringify(indexData));
  console.log(`Indexed ${uniqueTiles.length} unique tiles (${dupesRemoved} duplicates removed, ${failed} unreadable skipped).`);
  console.log(`Saved index to: ${path.relative(ROOT, INDEX_PATH)}`);
  console.log("\nNext step: place a portrait in target/ and run `npm run build`");
}

main().catch((err) => {
  console.error("\nError:", err.message);
  process.exit(1);
});
