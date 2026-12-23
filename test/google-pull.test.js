import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { downloadPhotos, fileName, listAlbum } from "../scripts/google-pull.mjs";
import { SHORT, fakeGoogle, item } from "./helpers.js";

test("every page of an album is read, and videos are left out and counted", async () => {
  const google = fakeGoogle({ pages: [{ items: [item("a"), item("v", { video: true })], next: "p2" }, { items: [item("b")] }] });
  const { urls, videos } = await listAlbum(SHORT, { fetchImpl: google.fetch });
  assert.deepEqual(urls, [item("a"), item("b")].map((i) => i[1][0]));
  assert.equal(videos, 1);
  assert.equal(google.calls.filter((c) => new URL(c.url).hostname === "photos.app.goo.gl").length, 1);
});

test("a link that isn't a shared album is refused before anything is fetched", async () => {
  const google = fakeGoogle();
  await assert.rejects(listAlbum("https://evil.example/share/x", { fetchImpl: google.fetch }), /Only Google Photos shared albums/);
  await assert.rejects(listAlbum("https://photos.google.com/share/x", { fetchImpl: google.fetch }), /isn't a Google Photos shared album link/);
  assert.equal(google.calls.length, 0);
});

test("files keep their old names, and the first failure says its HTTP status", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [had, fresh, gone] = ["a", "b", "c"].map((n) => item(n)[1][0]);
  assert.equal(fileName(had), `gp_${crypto.createHash("sha1").update(had).digest("hex").slice(0, 14)}.jpg`);
  fs.writeFileSync(path.join(dir, fileName(had)), "kept");
  const fetchImpl = async (url) => (url.startsWith(gone) ? new Response("", { status: 403 }) : new Response(Buffer.alloc(2048)));
  const result = await downloadPhotos([had, fresh, gone], dir, { fetchImpl });
  assert.deepEqual(result, { downloaded: 1, skipped: 1, failed: 1, firstFailure: "HTTP 403" });
  assert.ok(fs.existsSync(path.join(dir, fileName(fresh))));
});
