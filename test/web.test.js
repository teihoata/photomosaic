import { test } from "node:test";
import assert from "node:assert/strict";
import { PHONE_CANVAS_PIXELS, atDpi, cellEdges, detectOrientation, fitDpi, gridFor, resolveSize } from "../web/js/print-size.js";
import { dedupeTiles, findGroupNames, runPool } from "../web/js/library.js";
import { readZipEntries } from "../web/js/zip.js";
import { nextBestTile, solveMatch } from "../web/js/match.js";
import { FIT, cellRect, hitCell, maxScale, panBy, reveal, visibleCells, zoomAt } from "../web/js/viewer.js";
import { wheelZooms } from "../web/js/gestures.js";
import { CENTRED, clampCrop, cropRect, dragCrop, zoomCrop } from "../web/js/crop.js";
import { fitCaption, pageLayout } from "../web/js/layout.js";
import { drawCover } from "../web/js/imaging.js";
import { setJpegDpi } from "../web/js/jpeg-dpi.js";
import { createAlbumClient, extractAlbumLink, pickSize, resolveApiBase } from "../web/js/album.js";
import { exportKey, outputsAreStale } from "../web/js/outputs.js";
import { createServer } from "../server/src/node.js";
import { SHARE, SHORT, fakeGoogle, item, makeZip } from "./helpers.js";

test("presets have the right pixels, and the default is unchanged", () => {
  const px = (preset, photo) => {
    const s = resolveSize({ preset }, photo);
    return [s.widthPx, s.heightPx, s.dpi];
  };
  assert.deepEqual(px("40x50"), [4724, 5906, 300]);
  assert.equal(resolveSize({ preset: "40x50" }).filename, "mosaic_40x50cm_300dpi.jpg");
  assert.deepEqual(px("a4"), [2480, 3508, 300]);
  assert.deepEqual(px("a3"), [3508, 4961, 300]);
  assert.deepEqual(px("16x20in"), [4800, 6000, 300]);
  assert.deepEqual(px("30x30"), [3543, 3543, 300]);
  assert.deepEqual(px("phone", { width: 4000, height: 3000 }), [1290, 2796, null]);
  assert.deepEqual(px("desktop", { width: 3000, height: 4000 }), [2560, 1440, null]);
});

test("orientation follows the main photo unless chosen", () => {
  const wide = { width: 4000, height: 3000 };
  assert.equal(detectOrientation(wide), "landscape");
  assert.equal(detectOrientation({ width: 1000, height: 1000 }), "portrait");
  assert.equal(resolveSize({ preset: "a4" }, wide).widthPx, 3508);
  assert.equal(resolveSize({ preset: "a4", orientation: "portrait" }, wide).widthPx, 2480);
  assert.equal(resolveSize({ preset: "a4", orientation: "landscape" }).widthPx, 3508);
});

test("custom sizes are used as typed and refused when impossible", () => {
  const custom = (w, h, unit, dpi) => resolveSize({ preset: "custom", custom: { w, h, unit, dpi } });
  assert.deepEqual([custom("60", "40", "cm", "150").widthPx, custom("60", "40", "cm", "150").heightPx], [3543, 2362]);
  assert.equal(custom(8, 10, "in", 300).widthPx, 2400);
  assert.equal(custom(1080, 1080, "px").dpi, null);
  for (const bad of [["", 40, "cm", 300], [-5, 40, "cm", 300], [60, 40, "cm", 5000], [500, 500, "cm", 300], [1, 1, "cm", 100], [10, 10, "furlong", 300]]) {
    assert.throws(() => custom(...bad), RangeError, String(bad));
  }
});

test("the grid keeps tiles square-ish and cells cover the page exactly", () => {
  assert.deepEqual(gridFor(resolveSize({ preset: "40x50" }), 40), { cols: 40, rows: 50, total: 2000 });
  assert.deepEqual(gridFor(resolveSize({ preset: "40x50", orientation: "landscape" }), 40), { cols: 50, rows: 40, total: 2000 });
  const edges = cellEdges(4724, 40);
  assert.equal(edges[0], 0);
  assert.equal(edges.at(-1), 4724);
  assert.ok(edges.slice(1).every((e, i) => e - edges[i] >= 118 && e - edges[i] <= 119));
});

test("groups come from folders, or from the album", () => {
  assert.deepEqual(findGroupNames([{ path: "All/mum/1.jpg" }, { path: "All/dad/2.jpg" }, { path: "All/3.jpg" }]), ["mum", "dad", "default"]);
  assert.deepEqual(findGroupNames([{ path: "1.jpg" }, { path: "x/2.jpg" }]), ["default", "x"]);
  assert.deepEqual(findGroupNames([{ path: "album.webp", group: "Trip" }]), ["Trip"]);
});

test("near-copies are dropped, within an import and against the library", () => {
  const tile = (lo, hi = 0) => ({ dhashLo: lo, dhashHi: hi });
  const { accepted, duplicates } = dedupeTiles([tile(0xffff), tile(0xfffe), tile(0xff000000), tile(1, 1)], [tile(0)]);
  assert.deepEqual(accepted.map((t) => t.dhashLo), [0xffff, 0xff000000]);
  assert.equal(duplicates.length, 2);
});

test("the work pool keeps order, survives failures and stops when cancelled", async () => {
  const failed = [];
  const out = await runPool([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error("x"); return n * 10; }, { onError: (_, n) => failed.push(n) });
  assert.deepEqual(out, [10, null, 30]);
  assert.deepEqual(failed, [2]);
  const stop = new AbortController();
  let started = 0;
  await runPool(Array(50).fill(0), 2, async () => { if (++started === 4) stop.abort(); }, { signal: stop.signal });
  assert.ok(started < 8);
});

test("ZIPs: stored and deflated photos are read, other files left out", async () => {
  const zip = makeZip([
    { name: "Album/a.jpg", data: "stored photo" },
    { name: "Album/b.PNG", data: "deflated photo ".repeat(50), deflate: true },
    { name: "Album/c.jpg", data: "secret", flags: 1 },
    { name: "Album/notes.json", data: "{}" },
    { name: "__MACOSX/Album/a.jpg", data: "x" },
    { name: "Album/.hidden.jpg", data: "x" },
  ]);
  const { entries, skipped } = await readZipEntries(zip, "Download");
  assert.deepEqual(entries.map((e) => e.path), ["Download/Album/a.jpg", "Download/Album/b.PNG"]);
  assert.equal(skipped, 1);
  assert.equal(await (await entries[0].load()).text(), "stored photo");
  const second = await entries[1].load();
  assert.equal(await second.text(), "deflated photo ".repeat(50));
  assert.equal(second.type, "image/png");
  await assert.rejects(readZipEntries(zip.slice(0, zip.size - 30)), /incomplete/);
});

test("solver fills every cell, spreads repeats and gives the same answer twice", () => {
  const tilesCount = 30;
  const cols = 12;
  const rows = 10;
  const totalCells = cols * rows;
  const labs = Float32Array.from({ length: tilesCount * 27 }, (_, i) => (Math.floor(i / 27) * 100) / tilesCount);
  const cellLabs = Float32Array.from({ length: totalCells * 27 }, (_, i) => (Math.floor(i / 27) * 100) / totalCells);
  const groupIdx = Int32Array.from({ length: tilesCount }, (_, i) => (i < 5 ? 0 : 1));
  const input = { tilesCount, labs, cellLabs, groupIdx, groupCounts: Int32Array.of(5, 25), totalCells, cols, rows, options: { fair: true } };
  const progress = [];
  const a = solveMatch(input, (step) => progress.push(step));
  assert.ok(a.assigned.every((t) => t >= 0 && t < tilesCount));
  assert.equal(a.usageCount.reduce((x, y) => x + y), totalCells);
  assert.ok(a.maxReuse <= a.effectiveReuse);
  assert.equal(progress.at(-1), totalCells);
  assert.deepEqual(solveMatch(input).assigned, a.assigned);
  for (let i = 1; i < totalCells; i++) if (i % cols) assert.notEqual(a.assigned[i], a.assigned[i - 1]);
  assert.throws(() => solveMatch({ ...input, tilesCount: 0 }), /No usable photos/);
});

test("DPI is written into the JPEG header", async () => {
  const jfif = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9);
  const out = new Uint8Array(await (await setJpegDpi(new Blob([jfif]), 300)).arrayBuffer());
  assert.deepEqual([...out.slice(13, 18)], [1, 1, 44, 1, 44]);
  assert.equal(out.length, jfif.length);
});

test("links are found inside a shared message, and private addresses explained", () => {
  assert.equal(extractAlbumLink(`Have a look! ${SHORT}.`), SHORT);
  assert.equal(extractAlbumLink("photos.app.goo.gl/TestAlbum1234567"), SHORT);
  assert.throws(() => extractAlbumLink("https://photos.google.com/u/0/album/AF1Qabc"), { code: "private_album" });
  assert.throws(() => extractAlbumLink("https://www.dropbox.com/x"), { code: "invalid_link" });
  assert.throws(() => extractAlbumLink("  "), { code: "empty" });
});

test("the proxy address comes from the site setting", () => {
  const page = "https://mosaic.example/index.html";
  assert.equal(resolveApiBase("auto", page), "https://mosaic.example/api");
  assert.equal(resolveApiBase(undefined, page), "https://mosaic.example/api");
  assert.equal(resolveApiBase("https://x.workers.dev/", page), "https://x.workers.dev/api");
  assert.equal(resolveApiBase("off", page), null);
  assert.equal(resolveApiBase("http://elsewhere.example", page), null);
  assert.equal(resolveApiBase("auto", "file:///home/me/index.html"), null);
});

test("downloads are as small as a tile allows", () => {
  assert.equal(pickSize({ w: 4000, h: 3000 }), 320);
  assert.equal(pickSize({ w: 1000, h: 1000 }), 256);
  assert.equal(pickSize({ w: 9000, h: 1000 }), 800);
});

async function withServer(options, run) {
  const server = createServer(options);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

test("browser client and real server together: list pages, download, dedupe ids", async () => {
  const google = fakeGoogle({
    title: "Summer",
    pages: [{ items: [item("a"), item("b"), item("v", { video: true })], next: "p2" }, { items: [item("b"), item("c")] }],
  });
  await withServer({ fetchImpl: google.fetch, staticDir: "web" }, async (origin) => {
    const client = createAlbumClient(resolveApiBase("auto", `${origin}/`));
    assert.equal(await client.check(), true);
    const counts = [];
    const album = await client.list(SHORT, { onProgress: (n) => counts.push(n) });
    assert.equal(album.title, "Summer");
    assert.equal(album.photos.length, 3);
    assert.equal(album.videos, 1);
    assert.deepEqual(counts, [2, 3]);
    assert.equal(await (await client.photo(album.photos[0])).text(), "img");
    assert.equal((await client.list(SHORT, { max: 1 })).truncated, true);

    const page = await fetch(`${origin}/`);
    assert.match(await page.text(), /<title>Mosaic/);
    for (const name of ["newsreader", "newsreader-italic", "spline-sans-mono"]) {
      const font = await fetch(`${origin}/fonts/${name}.woff2`);
      assert.equal(font.status, 200, name);
      assert.equal(font.headers.get("content-type"), "font/woff2");
    }
    for (const path of ["/../package.json", "/%2e%2e/package.json", "/..%2fpackage.json", "/.git/config", "/nope.html"]) {
      assert.equal((await fetch(origin + path)).status, 404, path);
    }
  });
});

test("client waits when rate limited, gives up politely, and cancels", async () => {
  const waits = [];
  await withServer({ fetchImpl: fakeGoogle().fetch, limits: { album: 1, image: 1 } }, async (origin) => {
    const client = createAlbumClient(`${origin}/api`, { sleep: async (ms) => waits.push(ms) });
    await client.list(SHARE);
    await assert.rejects(client.list(SHARE), { code: "rate_limited" });
    assert.equal(waits.length, 2);
    await assert.rejects(client.list(SHARE, { signal: AbortSignal.abort() }), { name: "AbortError" });
  });
  const html = async () => new Response("<html>not the proxy</html>");
  assert.equal(await createAlbumClient("https://static.example/api", { fetchImpl: html }).check(), false);
});

test("empty and video-only albums are explained", async () => {
  const listing = (items) => withServer({ fetchImpl: fakeGoogle({ pages: [{ items }] }).fetch }, (o) => createAlbumClient(`${o}/api`).list(SHARE));
  await assert.rejects(listing([]), /no photos in it yet/);
  await assert.rejects(listing([item("v", { video: true })]), /only has videos/);
});

function greys(tilesCount, cols, rows) {
  const totalCells = cols * rows;
  return {
    tilesCount, totalCells, cols, rows,
    labs: Float32Array.from({ length: tilesCount * 27 }, (_, i) => (Math.floor(i / 27) * 100) / tilesCount),
    cellLabs: Float32Array.from({ length: totalCells * 27 }, (_, i) => (Math.floor(i / 27) * 100) / totalCells),
    groupIdx: Int32Array.from({ length: tilesCount }, (_, i) => (i < 5 ? 0 : 1)),
    groupCounts: Int32Array.of(5, tilesCount - 5),
    options: { fair: true },
  };
}

test("solver leaves excluded photos out and keeps pinned cells", () => {
  const input = greys(30, 12, 10);
  const plain = solveMatch(input);
  assert.deepEqual(solveMatch({ ...input, excluded: [], pinned: [] }).assigned, plain.assigned);
  const { assigned, usageCount } = solveMatch({ ...input, excluded: [0, 1, 2, 3, 4, 7], pinned: [[0, 29], [119, 29], [1, 7]] });
  assert.ok(assigned.every((t) => t > 4 && t !== 7));
  assert.equal(assigned[0], 29);
  assert.equal(assigned[119], 29);
  assert.equal(usageCount.reduce((a, b) => a + b), 120);
  assert.throws(() => solveMatch({ ...input, excluded: [...Array(30).keys()] }), /No usable photos/);
});

test("the next-best photo for a cell skips the excluded ones", () => {
  const input = greys(30, 12, 10);
  const { assigned, usageCount } = solveMatch(input);
  const args = { ...input, assigned, usageCount };
  const first = nextBestTile({ ...args, excluded: [assigned[50]] }, 50);
  assert.notEqual(first, assigned[50]);
  const second = nextBestTile({ ...args, excluded: [assigned[50], first] }, 50);
  assert.ok(second >= 0 && second !== first && second !== assigned[50]);
  assert.equal(nextBestTile({ ...args, excluded: [...Array(30).keys()] }, 50), -1);
});

test("zooming keeps the point under the finger, and never leaves the page", () => {
  const max = maxScale(40);
  const view = zoomAt(FIT, 4, 0.25, 0.75, max);
  assert.equal(view.scale, 4);
  assert.equal(view.x + 0.25 / 4, 0.25);
  assert.equal(view.y + 0.75 / 4, 0.75);
  assert.deepEqual(panBy(view, 99, 99, max), { scale: 4, x: 0, y: 0 });
  assert.deepEqual(panBy(view, -99, -99, max), { scale: 4, x: 0.75, y: 0.75 });
  assert.deepEqual(zoomAt(view, 0.01, 0.5, 0.5, max), FIT);
  assert.equal(zoomAt(FIT, 1000, 0, 0, max).scale, max);
});

test("a plain wheel scrolls the page; Ctrl/Cmd or a pinch zooms", () => {
  assert.equal(wheelZooms({ ctrlKey: false, metaKey: false, deltaY: -120 }), false);
  assert.equal(wheelZooms({ ctrlKey: false, metaKey: false, deltaY: 120 }), false);
  assert.equal(wheelZooms({ ctrlKey: true, metaKey: false, deltaY: 120 }), true);
  assert.equal(wheelZooms({ ctrlKey: false, metaKey: true, deltaY: -120 }), true);
  assert.equal(wheelZooms({ ctrlKey: true, metaKey: true }), true);
});

test("taps find the right cell, zoomed or inside a border", () => {
  assert.equal(hitCell(FIT, 0, 0, 40, 50), 0);
  assert.equal(hitCell(FIT, 0.999, 0.999, 40, 50), 1999);
  assert.equal(hitCell(FIT, 1, 0.5, 40, 50), -1);
  assert.equal(hitCell({ scale: 4, x: 0.5, y: 0.5 }, 0, 0, 40, 50), 25 * 40 + 20);
  const inner = { x: 0.1, y: 0.1, w: 0.8, h: 0.7 };
  assert.equal(hitCell(FIT, 0.05, 0.5, 10, 10, inner), -1);
  assert.equal(hitCell(FIT, 0.5, 0.9, 10, 10, inner), -1);
  assert.equal(hitCell(FIT, 0.11, 0.11, 10, 10, inner), 0);
  const r = cellRect(57, 10, 10, inner);
  assert.equal(hitCell(FIT, r.x + r.w / 2, r.y + r.h / 2, 10, 10, inner), 57);
});

test("only the cells in view are drawn, and a keyboard move scrolls to its cell", () => {
  assert.deepEqual(visibleCells(FIT, 40, 50), { c0: 0, c1: 39, r0: 0, r1: 49 });
  assert.deepEqual(visibleCells({ scale: 4, x: 0.5, y: 0 }, 40, 40), { c0: 20, c1: 29, r0: 0, r1: 9 });
  const moved = reveal({ scale: 4, x: 0, y: 0 }, cellRect(39, 40, 40), 12);
  assert.deepEqual([moved.x, moved.y], [0.75, 0]);
});

test("a crop never shows an empty edge", () => {
  assert.deepEqual(cropRect(4000, 3000, 1, CENTRED), { x: 500, y: 0, w: 3000, h: 3000 });
  for (const crop of [{ cx: -5, cy: 9, zoom: 0.1 }, { cx: 2, cy: -1, zoom: 99 }, { cx: 0.9, cy: 0.1, zoom: 2.5 }]) {
    for (const aspect of [0.46, 0.8, 1, 1.78]) {
      const r = cropRect(4000, 3000, aspect, crop);
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 4000.001 && r.y + r.h <= 3000.001, `${aspect} ${JSON.stringify(r)}`);
      assert.ok(Math.abs(r.w / r.h - aspect) < 1e-9);
    }
  }
  assert.equal(clampCrop({ cx: 0.5, cy: 0.5, zoom: 99 }, 100, 100, 1).zoom, 4);
});

test("dragging and zooming the photo move the window the right way", () => {
  const right = dragCrop(CENTRED, 0.1, 0, 4000, 3000, 1);
  assert.ok(right.cx < 0.5 && right.cy === 0.5, "dragging the photo right shows more of its left");
  const zoomed = zoomCrop(CENTRED, 2, 0.25, 0.25, 4000, 3000, 1);
  const r = cropRect(4000, 3000, 1, zoomed);
  assert.deepEqual([r.x + r.w * 0.25, r.y + r.h * 0.25], [1250, 750]);
});

test("the old framing words still crop as before", () => {
  const drawn = (framing) => {
    let args;
    drawCover({ drawImage: (...a) => (args = a.slice(1, 5)) }, {}, 4000, 3000, 0, 0, 100, 100, framing);
    return args;
  };
  assert.deepEqual(drawn("start"), [0, 0, 3000, 3000]);
  assert.deepEqual(drawn("end"), [1000, 0, 3000, 3000]);
  assert.deepEqual(drawn("center"), drawn(CENTRED));
});

test("no border leaves the layout exactly as it was", () => {
  const size = resolveSize({ preset: "40x50" });
  const page = pageLayout(size, { style: "none", borderMm: 20 });
  assert.deepEqual(page.inner, { x: 0, y: 0, w: size.widthPx, h: size.heightPx });
  assert.equal(page.caption, null);
  assert.deepEqual(gridFor({ widthPx: page.inner.w, heightPx: page.inner.h }, 40), gridFor(size, 40));
});

test("border and caption sit on the page, on any size", () => {
  const a4 = resolveSize({ preset: "a4" });
  assert.deepEqual(pageLayout(a4, { style: "border", borderMm: 10 }).inner, { x: 118, y: 118, w: 2480 - 236, h: 3508 - 236 });
  const tiny = resolveSize({ preset: "custom", custom: { w: 300, h: 300, unit: "px" } });
  const phone = resolveSize({ preset: "phone" });
  for (const size of [a4, tiny, phone]) {
    const { inner, caption } = pageLayout(size, { style: "caption", borderMm: 30 });
    assert.ok(inner.w >= size.widthPx * 0.6 && inner.h >= size.heightPx * 0.6);
    assert.equal(caption.y, inner.y + inner.h);
    assert.ok(caption.y + caption.h <= size.heightPx && caption.x + caption.w <= size.widthPx);
    assert.ok(caption.h >= caption.fontSize * 0.65 * 1.2 * 2 - 1, "two small lines fit");
  }
});

test("long captions shrink, then wrap to two lines, then end in an ellipsis", () => {
  // Every character, emoji included, is half the font size wide.
  const measure = (text, size) => [...new Intl.Segmenter().segment(text)].length * size * 0.5;
  const fit = (text, width = 500) => fitCaption(text, width, 100, measure);
  assert.deepEqual(fit("  "), { fontSize: 100, lines: [] });
  assert.deepEqual(fit("For Mum"), { fontSize: 100, lines: ["For Mum"] });
  const shrunk = fit("For Mum, 70 yr");
  assert.ok(shrunk.fontSize < 100 && shrunk.fontSize >= 65 && shrunk.lines.length === 1);
  assert.deepEqual(fit("For Mum, seventy years"), { fontSize: 65, lines: ["For Mum,", "seventy years"] });
  const long = fit("word ".repeat(40));
  assert.equal(long.lines.length, 2);
  assert.ok(long.lines[1].endsWith("…"));
  assert.ok(long.lines.every((l) => measure(l, long.fontSize) <= 500));
  const emoji = fit("👨‍👩‍👧".repeat(60));
  assert.ok(emoji.lines.every((l) => !/\u200d(…|$)|^\u200d/u.test(l)), "families are not split");
  assert.equal(fit("Ma\u0304ori").lines[0], "M\u0101ori");
});

test("downloads go stale when the export would change, and only then", () => {
  const base = {
    size: resolveSize({ preset: "40x50" }), sizeOk: true, crop: CENTRED, detail: 40, focus: "balanced", blend: 0.44, tint: 0.45, fair: true,
    borderStyle: "none", borderMm: 10, caption: "", targetVersion: 1, tileVersion: 1, solvedId: 1,
  };
  const made = exportKey(base);
  const stale = (change) => outputsAreStale(made, { ...base, ...change });
  const changes = {
    blend: { blend: 0.2 }, tint: { tint: 0.1 }, "tile count": { detail: 41 }, "tile sizes": { focus: "faces" }, "fair share": { fair: false },
    size: { size: resolveSize({ preset: "a3" }) }, orientation: { size: resolveSize({ preset: "40x50", orientation: "landscape" }) },
    "custom size not valid": { sizeOk: false }, "new main photo": { targetVersion: 2 }, "photos added or removed": { tileVersion: 2 },
    "a tile swapped": { solvedId: 2 }, crop: { crop: { cx: 0.4, cy: 0.5, zoom: 1 } }, border: { borderStyle: "border" },
  };
  for (const [name, change] of Object.entries(changes)) assert.equal(stale(change), true, name);
  // Looking closer isn't part of the export, and neither is a caption or width with no border.
  assert.equal(stale({ view: { scale: 4, x: 0.2, y: 0.2 }, showTarget: true, cardCell: 7, cursor: 7 }), false);
  assert.equal(stale({ crop: { ...CENTRED }, caption: "hidden", borderMm: 20 }), false);
  assert.equal(outputsAreStale(null, base), false, "nothing on offer");
});

test("a print too big for a phone's canvas gets the largest DPI that fits", () => {
  const max = PHONE_CANVAS_PIXELS;
  for (const [preset, dpi] of [["40x50", 230], ["a3", 290], ["16x20in", 220]]) {
    const size = resolveSize({ preset });
    assert.ok(size.widthPx * size.heightPx > max, preset);
    assert.equal(fitDpi(size, max), dpi, preset);
    const smaller = atDpi(size, dpi);
    const bigger = atDpi(size, dpi + 10);
    assert.ok(smaller.widthPx * smaller.heightPx <= max && bigger.widthPx * bigger.heightPx > max, preset);
  }
  const smaller = atDpi(resolveSize({ preset: "40x50", orientation: "landscape" }), 230);
  assert.deepEqual([smaller.widthPx, smaller.heightPx], [4528, 3622]);
  assert.equal(smaller.detail, "50 × 40 cm at 230 DPI · 4528 × 3622 px");
  assert.equal(smaller.filename, "mosaic_40x50cm_landscape_230dpi.jpg");
  assert.equal(fitDpi(resolveSize({ preset: "a4" }), max), 300, "already fits");
  assert.equal(fitDpi(resolveSize({ preset: "phone" }), 1000), null, "pixel sizes have no DPI to lower");
  const a3 = resolveSize({ preset: "a3" });
  const at72 = atDpi(a3, 72);
  assert.equal(fitDpi(a3, at72.widthPx * at72.heightPx), 72, "72 is the floor");
  assert.equal(fitDpi(a3, at72.widthPx * at72.heightPx - 1), null, "never below 72");
});
