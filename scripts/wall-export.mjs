/** A wall piece from the command line: one panel in memory at a time, then a ZIP with the hanging guide. */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { artPdf } from "../web/js/print-pdf.js";
import { cellEdges } from "../web/js/print-size.js";
import { hangingGuidePdf } from "../web/js/wall-guide.js";
import { panelPrintSize, wallNames } from "../web/js/wall-piece.js";
import { makeZip } from "../web/js/zip-write.js";

const TITLE = "Mosaic wall piece";
const PREVIEW_LONG_SIDE = 1800;

const mean = (rgb) => {
  const sum = [0, 0, 0];
  for (let i = 0; i < rgb.length; i += 3) for (let c = 0; c < 3; c++) sum[c] += rgb[i + c];
  return sum.map((s) => s / (rgb.length / 3));
};
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

/** The mean colour of the picture under each cell, from its 3 x 3 samples. */
function cellMeans(grid, cols, rows) {
  const out = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows * 3; r++) {
    for (let c = 0; c < cols * 3; c++) {
      const cell = Math.floor(r / 3) * cols + Math.floor(c / 3);
      for (let k = 0; k < 3; k++) out[cell * 3 + k] += grid[(r * cols * 3 + c) * 3 + k] / 9;
    }
  }
  return out;
}

/** One panel's part of the main photo at full size, without enlarging the rest of the wall. */
async function enlargePart({ data, info }, wall, { x, y, widthPx: w, heightPx: h }) {
  // A few pixels more than needed all round, so edges blend as they would in the whole.
  const span = (from, length, whole, source) => {
    const scale = whole / source;
    const start = Math.max(0, Math.floor(from / scale) - 4);
    const end = Math.min(source, Math.ceil((from + length) / scale) + 4);
    const size = Math.max(length, Math.round((end - start) * scale));
    return { start, length: end - start, size, offset: Math.min(size - length, Math.max(0, Math.round(from - start * scale))) };
  };
  const across = span(x, w, wall.widthPx, info.width);
  const down = span(y, h, wall.heightPx, info.height);
  return sharp(data, { raw: info })
    .extract({ left: across.start, top: down.start, width: across.length, height: down.length })
    .resize(across.size, down.size, { fit: "fill" })
    .extract({ left: across.offset, top: down.offset, width: w, height: h })
    .raw()
    .toBuffer();
}

export async function exportWall({ wall, targetPng, targetGrid, tiles, tilesDir, assigned, cols, rows, args, blendBuffers, outDir, root }) {
  const xs = cellEdges(wall.widthPx, cols);
  const ys = cellEdges(wall.heightPx, rows);
  const photo = await sharp(targetPng).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const largest = (edges) => Math.max(...edges.slice(1).map((e, i) => e - edges[i]));
  // Cells differ by a pixel; every photo is made to fit the largest, and the spare edge is left off.
  const side = Math.max(largest(xs), largest(ys));

  console.log("Loading the tile photos...");
  const photos = new Map();
  const used = [...new Set(assigned)];
  for (let i = 0; i < used.length; i += 64) {
    await Promise.all(
      used.slice(i, i + 64).map(async (t) => {
        const raw = await sharp(path.join(tilesDir, tiles[t].tileFile)).resize(side, side, { fit: "fill" }).removeAlpha().toColorspace("srgb").raw().toBuffer();
        photos.set(t, { raw, mean: mean(raw) });
      })
    );
  }
  const under = cellMeans(targetGrid, cols, rows);

  const withPdf = args.format !== "jpeg";
  const bleed = args.bleed && withPdf;
  const names = wallNames(wall, { bleed });
  const folder = path.join(outDir, names.zip.replace(/\.zip$/, ""));
  // Only our own files from an earlier run are cleared, so the ZIP and folder always match.
  fs.mkdirSync(folder, { recursive: true });
  for (const f of fs.readdirSync(folder)) if (/^(panel-\d_row-\d_col-\d.*\.(jpg|pdf)|hanging-guide\.pdf)$/.test(f)) fs.unlinkSync(path.join(folder, f));
  const files = [];
  const save = async (name, blob) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
    files.push({ name, blob: await fs.openAsBlob(file) });
  };

  const shrink = Math.min(1, PREVIEW_LONG_SIDE / Math.max(wall.widthPx, wall.heightPx));
  const previews = [];
  const shifted = new Uint8Array(768);
  for (const panel of wall.panels) {
    const { x, y, widthPx: w, heightPx: h } = panel;
    const mosaic = Buffer.allocUnsafe(w * h * 3);
    for (let r = 0; r < rows; r++) {
      const [y0, y1] = [Math.max(ys[r], y), Math.min(ys[r + 1], y + h)];
      if (y0 >= y1) continue;
      for (let c = 0; c < cols; c++) {
        const [x0, x1] = [Math.max(xs[c], x), Math.min(xs[c + 1], x + w)];
        if (x0 >= x1) continue;
        const cell = r * cols + c;
        const tile = photos.get(assigned[cell]);
        // From the whole tile, so one cut by a gap has the same colour on both sides.
        // One look-up table per colour keeps 50 million pixels a panel quick.
        tile.mean.forEach((m, k) => {
          const shift = (under[cell * 3 + k] - m) * args.tileTint;
          for (let v = 0; v < 256; v++) shifted[k * 256 + v] = clamp(v + shift);
        });
        const { raw } = tile;
        for (let py = y0; py < y1; py++) {
          let from = ((py - ys[r]) * side + (x0 - xs[c])) * 3;
          let to = ((py - y) * w + (x0 - x)) * 3;
          for (let px = x0; px < x1; px++) {
            mosaic[to++] = shifted[raw[from++]];
            mosaic[to++] = shifted[256 + raw[from++]];
            mosaic[to++] = shifted[512 + raw[from++]];
          }
        }
      }
    }
    const target = await enlargePart(photo, wall, panel);
    const finished =
      args.blend > 0 ? blendBuffers(mosaic, target, args.blend, w, h, args.faceBoost, { x, y, width: wall.widthPx, height: wall.heightPx }) : mosaic;
    const image = sharp(finished, { raw: { width: w, height: h, channels: 3 } });
    const jpeg = await image.clone().withMetadata({ density: wall.dpi }).jpeg({ quality: 97, chromaSubsampling: "4:4:4" }).toBuffer();
    const blob = new Blob([jpeg], { type: "image/jpeg" });
    if (args.format !== "pdf") await save(names.jpeg(panel), blob);
    if (withPdf) {
      const title = `${TITLE}, panel ${panel.number} (row ${panel.row + 1}, column ${panel.col + 1})`;
      await save(names.pdf(panel), await artPdf({ jpeg: blob, size: panelPrintSize(panel), title, bleed, marks: bleed }));
    }
    previews.push({
      input: await image.clone().resize(Math.round(w * shrink), Math.round(h * shrink), { fit: "fill" }).png().toBuffer(),
      left: Math.round(x * shrink),
      top: Math.round(y * shrink),
    });
    console.log(`  Panel ${panel.number} of ${wall.panels.length} (row ${panel.row + 1}, column ${panel.col + 1}) done`);
  }

  // The guide's picture, with the gaps left as bare wall.
  const preview = await sharp({
    create: { width: Math.ceil(wall.widthPx * shrink) + 1, height: Math.ceil(wall.heightPx * shrink) + 1, channels: 3, background: "#e6dfd2" },
  })
    .composite(previews)
    .jpeg({ quality: 90 })
    .toBuffer();
  fs.writeFileSync(path.join(outDir, "wall_preview.jpg"), preview);
  await save(names.guide, await hangingGuidePdf({ wall, preview: new Blob([preview]), title: TITLE, names, bleed }));

  const zipPath = path.join(outDir, names.zip);
  const zip = await makeZip(files);
  await fs.promises.writeFile(zipPath, zip.stream());
  console.log("\nDone! Generated files:");
  console.log(`  Everything  : ${path.relative(root, zipPath)} (${(zip.size / 1024 / 1024).toFixed(0)} MB)`);
  console.log(`  Same, loose : ${path.relative(root, folder)}/`);
  console.log(`  Web preview : ${path.relative(root, path.join(outDir, "wall_preview.jpg"))}`);
}
