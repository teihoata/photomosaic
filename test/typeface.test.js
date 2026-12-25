import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CSP, buildHtml, buildManifest, dedupeAssigned, estimateBytes, fontCss } from "../web/js/explore-pack.js";
import { buildGiftHtml, cleanGift } from "../web/js/gift-pack.js";
import { CAPTION_FONT, pageLayout, whenFontReady } from "../web/js/layout.js";
import { evenTiling } from "../web/js/tiling.js";

const font = `data:font/woff2;base64,${readFileSync(new URL("../web/fonts/newsreader.woff2", import.meta.url)).toString("base64")}`;
const jpeg = "data:image/jpeg;base64,AAAA";
const manifest = () =>
  buildManifest({
    title: "x", caption: "Mā", page: pageLayout({ widthPx: 1000, heightPx: 1200, dpi: 300 }, { style: "caption" }),
    tiling: evenTiling(2, 2), cells: dedupeAssigned([4, 9, 4, 4]).cells, photos: [{ thumb: jpeg }, { thumb: jpeg }], blend: 0.4, tint: 0.4,
  });
const pages = {
  explorable: (extra) => buildHtml({ manifest: manifest(), still: jpeg, target: jpeg, script: "", ...extra }),
  gift: (extra) => buildGiftHtml({ manifest: manifest(), still: jpeg, target: jpeg, script: "", gift: cleanGift({}, { photos: 2, tiles: 4 }), lasts: "x", ...extra }),
};

test("captions lead with the studio's serif", () => {
  assert.match(CAPTION_FONT, /^"Newsreader",/);
});

test("saved files carry the typeface and its credit, and ask nothing of the internet", () => {
  for (const [name, make] of Object.entries(pages)) {
    const html = make({ font });
    const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
    assert.ok(style.includes(`url(${font})`), name);
    assert.ok(style.includes("SIL Open Font License") && style.includes("The Newsreader Project Authors"), name);
    for (const [, address] of style.matchAll(/url\(([^)]*)\)/g)) assert.match(address, /^data:/, name);
    assert.ok(!/system-ui|@import/.test(style), name);
    assert.ok(CSP.includes("font-src data:;") && html.includes(`content="${CSP}"`), name);
  }
});

test("the size estimate counts the typeface, which adds under 150 KB", () => {
  for (const [name, make] of Object.entries(pages)) {
    const added = Buffer.byteLength(make({ font })) - Buffer.byteLength(make({}));
    assert.equal(added, fontCss(font).length, name);
    assert.ok(added < 150_000, `${name} grew by ${added} bytes`);
    const sizes = { photos: 3, thumbBytes: 3000 };
    assert.equal(estimateBytes({ ...sizes, fixedBytes: 500 + added }) - estimateBytes({ ...sizes, fixedBytes: 500 }), added);
  }
});

test("without the typeface a file is still made", () => {
  assert.equal(fontCss(""), "");
  assert.ok(!pages.explorable({ font: "" }).includes("@font-face"));
});

test("a typeface that can't load doesn't stop the drawing", async () => {
  await whenFontReady(CAPTION_FONT, { load: () => Promise.reject(new Error("offline")) });
  await whenFontReady(CAPTION_FONT, undefined);
});
