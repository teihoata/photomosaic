#!/usr/bin/env node
/**
 * Google Photos Shared Album Syncer
 *
 * Downloads all photos (not videos) from a Google Photos shared album link into
 * photos/google/, naming each file by a stable hash of its URL so re-running
 * only downloads newly added photos. Reads the album the same way the relay does.
 *
 * Usage:
 *   node scripts/google-pull.mjs "https://photos.app.goo.gl/..."
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fetchAlbumPage } from "../server/src/google-photos.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "photos", "google");

/** Every page of a shared album: photo URLs, and how many videos were left out. */
export async function listAlbum(link, { fetchImpl = fetch } = {}) {
  const urls = new Set();
  const seen = new Set();
  let videos = 0;
  let next = null;
  let url = String(link).trim();
  do {
    seen.add(next);
    const page = await fetchAlbumPage(url, next, { fetchImpl });
    for (const photo of page.photos) urls.add(`https://lh3.googleusercontent.com/pw/${photo.id}`);
    videos += page.videos;
    url = page.url; // a short link only needs resolving once
    next = page.next;
  } while (next && !seen.has(next));
  return { urls: [...urls], videos };
}

export const fileName = (url) => `gp_${crypto.createHash("sha1").update(url).digest("hex").slice(0, 14)}.jpg`;

/** Fetch whatever isn't in `outDir` yet, ten at a time. */
export async function downloadPhotos(urls, outDir, { fetchImpl = fetch } = {}) {
  const result = { downloaded: 0, skipped: 0, failed: 0, firstFailure: null };
  let cursor = 0;

  async function worker() {
    while (cursor < urls.length) {
      const u = urls[cursor++];
      const outPath = path.join(outDir, fileName(u));
      if (fs.existsSync(outPath)) {
        result.skipped++;
        continue;
      }
      try {
        const r = await fetchImpl(u + "=w800-no");
        if (!r.ok) throw new Error("HTTP " + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 1024) throw new Error(`HTTP ${r.status}, but the file was too small`);
        await fs.promises.writeFile(outPath, buf);
        result.downloaded++;
      } catch (err) {
        result.failed++;
        result.firstFailure ??= err.message;
      }
    }
  }

  await Promise.all(Array.from({ length: 10 }, () => worker()));
  return result;
}

async function main() {
  const albumUrl = process.argv[2];
  if (!albumUrl) {
    console.error("Usage: node scripts/google-pull.mjs <shared-album-url>");
    process.exit(1);
  }

  console.log("Reading the album…");
  const { urls, videos } = await listAlbum(albumUrl);
  console.log(`Found ${urls.length} photos in shared album.${videos ? ` Skipped ${videos} video${videos === 1 ? "" : "s"}.` : ""}`);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { downloaded, skipped, failed, firstFailure } = await downloadPhotos(urls, OUT_DIR);
  console.log(`Google Photos sync complete: ${downloaded} new, ${skipped} already downloaded, ${failed} failed.`);
  if (firstFailure) console.log(`First failure: ${firstFailure}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("Error:", err.message);
    process.exit(1);
  });
}
