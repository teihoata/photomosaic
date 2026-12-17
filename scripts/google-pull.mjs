#!/usr/bin/env node
/**
 * Google Photos Shared Album Syncer
 *
 * Downloads all photos from a public Google Photos shared album link into
 * photos/google/, naming each file by a stable hash of its URL so re-running
 * only downloads newly added photos.
 *
 * Usage:
 *   node scripts/google-pull.mjs "https://photos.app.goo.gl/..."
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "photos", "google");

async function main() {
  const albumUrl = process.argv[2];
  if (!albumUrl) {
    console.error("Usage: node scripts/google-pull.mjs <shared-album-url>");
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log(`Fetching album: ${albumUrl}`);
  const res = await fetch(albumUrl, {
    redirect: "follow",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
    },
  });
  const html = await res.text();
  // Extract all gallery item URLs from page JSON, skipping og:image cover
  const ogMatch = html.match(/property="og:image" content="(https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_-]+)/);
  const ogUrl = ogMatch ? ogMatch[1] : "";
  const urls = [
    ...new Set(
      (html.match(/https:\/\/lh3\.googleusercontent\.com\/pw\/[A-Za-z0-9_-]+/g) || []).filter(
        (u) => u !== ogUrl
      )
    ),
  ];

  console.log(`Found ${urls.length} photos in shared album.`);

  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < urls.length) {
      const u = urls[cursor++];
      const id = crypto.createHash("sha1").update(u).digest("hex").slice(0, 14);
      const outPath = path.join(OUT_DIR, `gp_${id}.jpg`);
      if (fs.existsSync(outPath)) {
        skipped++;
        continue;
      }
      try {
        const r = await fetch(u + "=w800-no");
        if (!r.ok) throw new Error("HTTP " + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 1024) throw new Error("too small");
        await fs.promises.writeFile(outPath, buf);
        downloaded++;
      } catch {
        failed++;
      }
    }
  }

  await Promise.all(Array.from({ length: 10 }, () => worker()));
  console.log(
    `Google Photos sync complete: ${downloaded} new, ${skipped} already downloaded, ${failed} failed.`
  );
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
