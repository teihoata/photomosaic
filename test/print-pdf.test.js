import { test } from "node:test";
import assert from "node:assert/strict";
import { MM, encodeText, jpegInfo } from "../web/js/pdf.js";
import { columnName, photoIndex, sections, tileRef } from "../web/js/photo-key.js";
import { artPdf, frameFor, guidePdf, keyPdf, pdfNames, printDimensions } from "../web/js/print-pdf.js";
import { PHONE_CANVAS_PIXELS, PRESETS, atDpi, fitDpi, resolveSize } from "../web/js/print-size.js";
import { evenTiling, mixedTiling } from "../web/js/tiling.js";

/** Only the headers are read, so the picture data can be anything. */
function fakeJpeg(width, height, body = 5000) {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3];
  return new Blob([new Uint8Array(head), new Uint8Array(body).fill(7), new Uint8Array([0xff, 0xd9])], { type: "image/jpeg" });
}

/** Read a PDF the way a strict reader does: from the xref table, checking every offset and length. */
async function parsePdf(blob) {
  const text = Buffer.from(await blob.arrayBuffer()).toString("latin1"); // one character per byte
  assert.ok(text.startsWith("%PDF-1.6\n"));
  assert.ok(text.endsWith("%%EOF\n"));
  const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)[1]);
  const table = /^xref\n0 (\d+)\n/.exec(text.slice(xref));
  assert.ok(table, "startxref points at the xref table");
  const count = Number(table[1]);
  const entries = text.slice(xref + table[0].length, xref + table[0].length + count * 20);
  const objects = new Map();
  for (let id = 1; id < count; id++) {
    const entry = entries.slice(id * 20, id * 20 + 20);
    assert.match(entry, /^\d{10} 00000 n \n$/);
    const at = Number(entry.slice(0, 10));
    assert.ok(text.startsWith(`${id} 0 obj\n`, at), `object ${id} is at its xref offset`);
    const body = at + `${id} 0 obj\n`.length;
    const stream = /^(<<(?:(?!endobj).)*?\/Length (\d+) >>)\nstream\n/s.exec(text.slice(body, body + 2000));
    if (stream) {
      const start = body + stream[0].length;
      const length = Number(stream[2]);
      assert.ok(text.startsWith("\nendstream\nendobj\n", start + length), `object ${id} has the right /Length`);
      objects.set(id, { dict: stream[1], start, length, data: text.slice(start, start + length) });
    } else {
      objects.set(id, { dict: text.slice(body, text.indexOf("\nendobj", body)) });
    }
  }
  assert.match(text.slice(xref), new RegExp(`/Size ${count} /Root \\d+ 0 R`));
  const all = [...objects.values()];
  const box = (dict, name) => new RegExp(`/${name} \\[([^\\]]+)\\]`).exec(dict)[1].split(" ").map(Number);
  const pages = all
    .filter((o) => /\/Type \/Page /.test(o.dict))
    .map(({ dict }) => ({
      dict,
      media: box(dict, "MediaBox"),
      trim: box(dict, "TrimBox"),
      bleed: box(dict, "BleedBox"),
      content: objects.get(Number(/\/Contents (\d+) 0 R/.exec(dict)[1])).data,
      unit: Number(/\/UserUnit (\d+)/.exec(dict)?.[1] ?? 1),
    }));
  assert.equal(Number(/\/Type \/Pages[^\n]*\/Count (\d+)/.exec(text)[1]), pages.length);
  const images = all.filter((o) => /\/Subtype \/Image/.test(o.dict));
  return { text, pages, images };
}

const titleOf = (text) => {
  const hex = /\/Title <FEFF([0-9A-F]*)>/.exec(text)[1];
  return String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((h) => parseInt(h, 16)));
};

const mmOf = ([x0, y0, x1, y1], unit = 1) => [((x1 - x0) * unit) / MM, ((y1 - y0) * unit) / MM];
const near = (actual, expected, what) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 0.1, `${what}: ${actual} should be ${expected} mm`));

const sizes = {
  "40 × 50 cm": [resolveSize({ preset: "40x50" }), 400, 500],
  "A4 landscape": [resolveSize({ preset: "a4", orientation: "landscape" }), 297, 210],
  A3: [resolveSize({ preset: "a3" }), 297, 420],
  "16 × 20 in": [resolveSize({ preset: "16x20in" }), 406.4, 508],
  "30 × 30 cm": [resolveSize({ preset: "30x30" }), 300, 300],
  "iPhone's lower DPI": [atDpi(resolveSize({ preset: "40x50" }), fitDpi(resolveSize({ preset: "40x50" }), PHONE_CANVAS_PIXELS)), 400, 500],
  "phone wallpaper": [resolveSize({ preset: "phone" }), (1290 / 300) * 25.4, (2796 / 300) * 25.4],
  "desktop wallpaper": [resolveSize({ preset: "desktop" }), (2560 / 300) * 25.4, (1440 / 300) * 25.4],
  "custom inches": [resolveSize({ preset: "custom", custom: { w: 8, h: 10, unit: "in", dpi: 200 } }), 203.2, 254],
  "wider than PDF's page limit": [resolveSize({ preset: "custom", custom: { w: 540, h: 100, unit: "cm", dpi: 72 } }), 5400, 1000],
};

test("every size in the picker is covered", () => {
  assert.equal(PRESETS.length, 7);
});

for (const [name, [size, w, h]] of Object.entries(sizes)) {
  for (const bleed of [false, true]) {
    test(`print PDF, ${name}, ${bleed ? "with bleed and marks" : "exact size"}`, async () => {
      const jpeg = fakeJpeg(size.widthPx, size.heightPx);
      const pdf = await parsePdf(await artPdf({ jpeg, size, title: "Nana’s 70th · Whānau", bleed, marks: bleed }));
      assert.equal(pdf.pages.length, 1);
      const [page] = pdf.pages;
      const extra = bleed ? 6 : 0;
      near(mmOf(page.trim, page.unit), [w, h], "TrimBox");
      near(mmOf(page.bleed, page.unit), [w + extra, h + extra], "BleedBox");
      near(mmOf(page.media, page.unit), bleed ? [w + 16, h + 16] : [w, h], "MediaBox");
      for (const b of [page.media, page.trim, page.bleed]) assert.ok(b.every((v) => v >= 0 && v <= 14400));

      assert.equal(pdf.images.length, 1);
      const [image] = pdf.images;
      assert.match(image.dict, new RegExp(`/Width ${size.widthPx} /Height ${size.heightPx} /ColorSpace /DeviceRGB`));
      assert.match(image.dict, /\/Filter \/DCTDecode/);
      assert.equal(image.length, jpeg.size);
      assert.deepEqual(Buffer.from(image.data, "latin1"), Buffer.from(await jpeg.arrayBuffer()));

      assert.equal(page.content.match(/ Do /g).length, bleed ? 9 : 1);
      assert.equal(page.content.match(/ l S/g)?.length ?? 0, bleed ? 8 : 0);
      assert.ok(!/\/Font/.test(pdf.text), "nothing for a print shop to embed");
      assert.equal(titleOf(pdf.text), "Nana’s 70th · Whānau");
    });
  }
}

test("the JPEG is referenced, not read into memory", async () => {
  const jpeg = fakeJpeg(4724, 5906, 3_000_000);
  jpeg.arrayBuffer = () => assert.fail("read the whole image");
  const out = await artPdf({ jpeg, size: resolveSize({ preset: "40x50" }), title: "t" });
  assert.ok(out.size > jpeg.size);
});

test("the print guide is one A4 page with the facts to order by", async () => {
  const size = resolveSize({ preset: "40x50" });
  const pdf = await parsePdf(await guidePdf({ preview: fakeJpeg(1120, 1400), size, title: "Nana", printName: "x_print.pdf", date: new Date(2026, 11, 24) }));
  assert.equal(pdf.pages.length, 1);
  near(mmOf(pdf.pages[0].media), [210, 297], "A4");
  const words = pdf.pages[0].content;
  for (const bit of ["40 \\327 50 cm", "15.7 \\327 19.7 in", "300 DPI", "42.4", "Lustre", "Ordering checklist", "actual size", "24/12/2026"]) {
    assert.ok(words.includes(bit), bit);
  }
});

test("frames and file names", () => {
  assert.match(frameFor(printDimensions(resolveSize({ preset: "40x50", orientation: "landscape" }))), /42\.4 × 52\.4 × 3 cm/);
  assert.match(frameFor(printDimensions(resolveSize({ preset: "a3" }))), /A3 frame/);
  assert.deepEqual(pdfNames("mosaic_A4_300dpi.jpg", { bleed: true }), {
    print: "mosaic_A4_300dpi_print_bleed.pdf",
    guide: "mosaic_A4_300dpi_print-guide.pdf",
    key: "mosaic_A4_300dpi_photo-key.pdf",
  });
});

test("grid references name every size of tile", () => {
  assert.deepEqual([0, 25, 26, 27, 52].map(columnName), ["A", "Z", "AA", "AB", "BA"]);
  const scores = new Float32Array(16).fill(0);
  for (const i of [0, 1]) scores[i] = 1;
  const tiling = mixedTiling(4, 4, scores, "faces");
  const refs = Array.from({ length: tiling.count }, (_, i) => tileRef(tiling, i));
  for (const ref of ["A1a", "A1b", "A1c", "A1d", "B1a", "C1–D2", "A3–B4"]) assert.ok(refs.includes(ref), `${ref} in ${refs}`);
  assert.equal(new Set(refs).size, tiling.count);
});

test("the photo index counts every use", () => {
  const tiling = evenTiling(3, 2);
  const { photos, numberAt } = photoIndex(tiling, [5, 2, 5, 2, 5, 9]);
  assert.deepEqual(photos.map((p) => [p.number, p.tile, p.uses, p.refs.join()]), [
    [1, 5, 3, "A1,C1,B2"],
    [2, 2, 2, "B1,A2"],
    [3, 9, 1, "C2"],
  ]);
  assert.deepEqual([...numberAt], [1, 2, 1, 2, 1, 3]);
});

test("map pages cover the whole grid once", () => {
  for (const [cols, rows] of [[40, 50], [72, 40], [16, 16], [40, 87]]) {
    const cells = sections(cols, rows).reduce((n, s) => n + (s.c1 - s.c0) * (s.r1 - s.r0), 0);
    assert.equal(cells, cols * rows);
  }
});

test("the photo key holds maps and every photo, however often it repeats", async () => {
  const tiling = mixedTiling(40, 50, Float32Array.from({ length: 2000 }, (_, i) => (i % 7 ? 0.05 : 0.9)), "faces");
  const tiles = Array.from({ length: 90 }, (_, i) => ({ blob: fakeJpeg(200, 200, 300), name: `IMG_${i} (copy).jpg` }));
  tiles[0] = { blob: tiles[0].blob, album: true, group: "Whānau 🎉" };
  // Photo 0 fills half the mosaic, so its list runs over several columns.
  const assigned = Int32Array.from({ length: tiling.count }, (_, i) => (i % 2 ? i % 90 : 0));
  let last = 0;
  const pdf = await parsePdf(
    await keyPdf({ preview: fakeJpeg(1120, 1400), inner: { x: 0, y: 0, w: 1, h: 1 }, tiles, tiling, assigned, title: "Nana", onProgress: (done) => (last = done) })
  );
  const used = new Set(assigned).size;
  assert.equal(pdf.images.length, used + 1);
  assert.ok(last > 0);
  assert.ok(pdf.pages.length > 1 + sections(40, 50).length);
  const words = pdf.pages.map((p) => p.content).join("\n");
  assert.ok(words.includes("continued"));
  for (let n = 1; n <= used; n++) assert.ok(words.includes(`(#${n} \\267 used`), `photo ${n}`);
  for (const page of pdf.pages) for (const y of page.content.matchAll(/ ([-\d.]+) Td/g)) assert.ok(Number(y[1]) > 0, "text stays on the page");
});

test("page text keeps macrons and survives letters it can't draw", () => {
  assert.deepEqual(encodeText("ā·é"), [1, 183, 233]);
  assert.deepEqual(encodeText("ő🎉"), [111, 63]);
});

test("a JPEG's size is read from its header", async () => {
  assert.deepEqual(await jpegInfo(fakeJpeg(4724, 5906)), { width: 4724, height: 5906, components: 3 });
  await assert.rejects(jpegInfo(new Blob(["no"])), /not a JPEG/);
});
