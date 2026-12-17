#!/usr/bin/env node
/**
 * Print-Ready Text & Gallery Framing Generator (40 x 50 cm @ 300 DPI)
 *
 * Generates two print-ready 40 x 50 cm @ 300 DPI (4724 x 5906 px) variants
 * from output/mosaic_40x50cm_300dpi.png:
 *   1. Gallery Border / Mat with text cleanly underneath (zero photos covered)
 *   2. Full-Bleed mosaic with subtle bottom vignette and white serif overlay
 *
 * Usage:
 *   node scripts/add-text.mjs "A portrait in pictures"
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "output");

const W = 4724; // 40.0 cm @ 300 DPI
const H = 5906; // 50.0 cm @ 300 DPI
const DPI = 300;

function escapeXml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function main() {
  const text = process.argv[2] || "A portrait in pictures";
  const safeText = escapeXml(text);
  const srcPath = fs.existsSync(path.join(OUT_DIR, "mosaic_40x50cm_300dpi.png"))
    ? path.join(OUT_DIR, "mosaic_40x50cm_300dpi.png")
    : path.join(OUT_DIR, "mosaic_40x50cm_300dpi.jpg");

  if (!fs.existsSync(srcPath)) {
    throw new Error(`Base mosaic not found at ${srcPath}`);
  }

  // =========================================================================
  // Variant 1: Gallery Border / Mat (40 x 50 cm @ 300 DPI, zero photos covered)
  // =========================================================================
  // Margins: ~1.8 cm (212 px) left/right/top, ~4.5 cm (532 px) bottom mat
  const sideMargin = 212;
  const topMargin = 212;
  const bottomMargin = 532;
  const innerW = W - sideMargin * 2; // 4300 px
  const innerH = H - topMargin - bottomMargin; // 5162 px

  const insetMosaic = await sharp(srcPath)
    .resize(innerW, innerH, { fit: "cover", position: "south" })
    .png()
    .toBuffer();

  // Subtle keyline + refined serif caption in bottom mat
  const textY = topMargin + innerH + Math.round(bottomMargin * 0.56);
  const framedSvg = Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${W}" height="${H}" fill="#faf8f4"/>
    <rect x="${sideMargin - 3}" y="${topMargin - 3}" width="${innerW + 6}" height="${innerH + 6}" fill="none" stroke="#d8d2c8" stroke-width="3"/>
    <text x="${W / 2}" y="${textY}"
      font-family="DejaVu Serif" font-style="italic" font-size="132"
      letter-spacing="4" fill="#2c2622" text-anchor="middle">${safeText}</text>
  </svg>`);

  const framedImg = sharp(framedSvg).composite([
    { input: insetMosaic, left: sideMargin, top: topMargin },
  ]);

  const framedJpg = path.join(OUT_DIR, "mosaic_40x50cm_300dpi_framed_text.jpg");
  const framedPng = path.join(OUT_DIR, "mosaic_40x50cm_300dpi_framed_text.png");
  const framedPreview = path.join(OUT_DIR, "preview_framed_text.jpg");

  await framedImg
    .clone()
    .withMetadata({ density: DPI })
    .jpeg({ quality: 97, chromaSubsampling: "4:4:4" })
    .toFile(framedJpg);

  await framedImg
    .clone()
    .withMetadata({ density: DPI })
    .png({ compressionLevel: 6 })
    .toFile(framedPng);

  await sharp(framedJpg)
    .resize(1120, 1400, { fit: "fill" })
    .jpeg({ quality: 92 })
    .toFile(framedPreview);

  // =========================================================================
  // Variant 2: Full-Bleed Mosaic + Soft Bottom Vignette + White Serif Overlay
  // =========================================================================
  const overlaySvg = Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#14100d" stop-opacity="0"/>
        <stop offset="45%" stop-color="#14100d" stop-opacity="0.38"/>
        <stop offset="100%" stop-color="#14100d" stop-opacity="0.72"/>
      </linearGradient>
      <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
        <feDropShadow dx="0" dy="6" stdDeviation="12" flood-color="#000000" flood-opacity="0.65"/>
      </filter>
    </defs>
    <rect x="0" y="${H - 820}" width="${W}" height="820" fill="url(#fade)"/>
    <text x="${W / 2}" y="${H - 220}"
      font-family="DejaVu Serif" font-style="italic" font-size="146"
      letter-spacing="4" fill="#fffdf9" text-anchor="middle" filter="url(#shadow)">${safeText}</text>
  </svg>`);

  const overlayImg = sharp(srcPath).composite([
    { input: overlaySvg, left: 0, top: 0 },
  ]);

  const overlayJpg = path.join(OUT_DIR, "mosaic_40x50cm_300dpi_overlay_text.jpg");
  const overlayPng = path.join(OUT_DIR, "mosaic_40x50cm_300dpi_overlay_text.png");
  const overlayPreview = path.join(OUT_DIR, "preview_overlay_text.jpg");

  await overlayImg
    .clone()
    .withMetadata({ density: DPI })
    .jpeg({ quality: 97, chromaSubsampling: "4:4:4" })
    .toFile(overlayJpg);

  await overlayImg
    .clone()
    .withMetadata({ density: DPI })
    .png({ compressionLevel: 6 })
    .toFile(overlayPng);

  await sharp(overlayJpg)
    .resize(1120, 1400, { fit: "fill" })
    .jpeg({ quality: 92 })
    .toFile(overlayPreview);

  console.log("Generated both text variants:");
  console.log(`  1. Gallery Border : ${path.relative(ROOT, framedJpg)} (+ .png, preview_framed_text.jpg)`);
  console.log(`  2. Bottom Overlay : ${path.relative(ROOT, overlayJpg)} (+ .png, preview_overlay_text.jpg)`);
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
