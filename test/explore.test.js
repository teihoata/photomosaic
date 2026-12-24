import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CSP, EXPLORE_MODULES, MAX_FILE_BYTES, MIN_SIDE, QUALITIES, base64Bytes, buildHtml, buildManifest, bundleModules,
  dedupeAssigned, estimateBytes, exploreTitle, fitQuality,
} from "../web/js/explore-pack.js";
import { chooseGoal, hintCircle, tilesShowing, warmth } from "../web/js/explore-game.js";
import { evenTiling, unpackTiling } from "../web/js/tiling.js";
import { pageLayout } from "../web/js/layout.js";

const source = (name) => readFileSync(new URL(`../web/js/${name}`, import.meta.url), "utf8");
const script = () => bundleModules(EXPLORE_MODULES.map((name) => ({ name, source: source(name) })));
const jpeg = "data:image/jpeg;base64,AAAA";

function sample(overrides = {}) {
  const tiling = evenTiling(2, 2);
  const { cells } = dedupeAssigned([7, 3, 7, 7]);
  return buildManifest({
    title: "Nana", caption: "For Nana", page: pageLayout({ widthPx: 1000, heightPx: 1200, dpi: 300 }, { style: "caption" }),
    tiling, cells, photos: [{ thumb: jpeg, large: jpeg }, { thumb: jpeg }], blend: 0.44, tint: 0.45, ...overrides,
  });
}

test("a repeated photo is stored once", () => {
  assert.deepEqual(dedupeAssigned(Int32Array.from([5, 2, 5, 9, 2, 5])), { photos: [5, 2, 9], cells: [0, 1, 0, 2, 1, 0] });
});

test("the estimate counts base64 and each stored photo once", () => {
  assert.equal(base64Bytes(3000), 4000);
  assert.equal(estimateBytes({ photos: 10, thumbBytes: 3000, larges: 2, largeBytes: 30000, fixedBytes: 500 }), 500 + 40000 + 80000);
});

test("a file over the ceiling loses large copies first, then thumbnail size", () => {
  const best = QUALITIES.find((q) => q.id === "best");
  const sampled = { thumbBytes: 12000, largeBytes: 40000 };
  const fine = fitQuality(best, sampled, { photos: 100, originals: 100, fixedBytes: 1e6 });
  assert.deepEqual([fine.side, fine.large, fine.reduced, fine.fits], [200, 480, false, true]);
  const noLarge = fitQuality(best, sampled, { photos: 600, originals: 600, fixedBytes: 1e6 });
  assert.deepEqual([noLarge.side, noLarge.large, noLarge.fits], [200, 0, true]);
  const smaller = fitQuality(best, sampled, { photos: 4000, fixedBytes: 1e6 });
  assert.ok(smaller.side < 200 && smaller.side >= MIN_SIDE && smaller.bytes <= MAX_FILE_BYTES && smaller.reduced && smaller.fits);
  const hopeless = fitQuality(best, sampled, { photos: 100000, fixedBytes: 1e6 });
  assert.deepEqual([hopeless.side, hopeless.fits], [MIN_SIDE, false]);
});

test("the manifest places every tile, counts uses and carries the border and caption", () => {
  const m = sample();
  assert.deepEqual(m.cells, [0, 1, 0, 0]);
  assert.deepEqual(m.uses, [3, 1]);
  assert.deepEqual(m.photos, [{ t: jpeg, l: jpeg }, { t: jpeg }]);
  assert.equal(m.caption, "For Nana");
  assert.equal(m.page.style, "caption");
  assert.ok(m.page.inner.h < m.page.height && m.page.caption);
  assert.equal(unpackTiling(m.cols, m.rows, m.tiling)?.count ?? evenTiling(m.cols, m.rows).count, 4);
  assert.throws(() => sample({ cells: [0, 1] }), /Every tile/);
  assert.throws(() => sample({ cells: [0, 1, 2, 0] }), /isn't in the file/);
});

test("the viewer's modules bundle into one script that parses", () => {
  const out = script();
  assert.doesNotThrow(() => new Function(out));
  assert.ok(!/^\s*(import|export)\s/m.test(out));
  assert.throws(() => bundleModules([{ name: "a.js", source: 'import { x } from "./b.js";' }]), /needs b.js/);
});

test("the file makes no external requests", () => {
  const html = buildHtml({ manifest: sample({ title: "</title><script src=x>", caption: "</script><img src=https://example.com/a>" }), still: jpeg, target: jpeg, script: script() });
  assert.ok(html.includes(`content="${CSP}"`) && CSP.startsWith("default-src 'none'"));
  // Outside the data and the code, every address is inside the file.
  const markup = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  for (const [, address] of markup.matchAll(/\s(?:src|href|srcset|action|data|poster)="([^"]*)"/g)) assert.match(address, /^data:/);
  assert.ok(!/<(link|iframe|object|embed|base|form)\b/i.test(markup));
  assert.equal(html.match(/<script\b/g).length, 2, "the caption can't add a script");
  assert.ok(!/@import|url\(/i.test(html.match(/<style>([\s\S]*?)<\/style>/)[1]));
  const code = script();
  assert.ok(!/https?:\/\/|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|\bimport\s*\(/.test(code));
  const data = JSON.parse(html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1]);
  assert.equal(data.caption, "</script><img src=https://example.com/a>");
  assert.equal(data.target, jpeg);
});

test("the game asks for a new photo each time, hints around it and says how close", () => {
  assert.equal(chooseGoal(1, 0), 0);
  for (let previous = 0; previous < 4; previous++) {
    for (const r of [0, 0.34, 0.67, 0.999]) {
      const next = chooseGoal(4, previous, () => r);
      assert.ok(next !== previous && next >= 0 && next < 4);
    }
  }
  assert.deepEqual(tilesShowing([0, 1, 0], 0), [0, 2]);
  const aim = { x: 0.3, y: 0.7 };
  for (const level of [1, 2]) {
    for (const r of [0, 0.5, 0.999]) {
      const c = hintCircle(aim, level, 0.8, () => r);
      assert.ok(Math.hypot(c.x - aim.x, (c.y - aim.y) / 0.8) < c.r, "the photo is inside the circle");
    }
  }
  assert.ok(hintCircle(aim, 2, 1).r < hintCircle(aim, 1, 1).r);
  assert.deepEqual([0.01, 0.1, 0.3, 0.9].map(warmth), ["Very close!", "Warm.", "Getting cooler.", "Cold."]);
});

test("the main photo's file name can't reach the file", () => {
  assert.equal(exploreTitle(""), "Our family mosaic");
  assert.equal(exploreTitle("  "), "Our family mosaic");
  assert.equal(exploreTitle(" For Nana "), "For Nana");
  // The studio must take the title from that function, with nothing of the photo's name.
  const scene = source("app.js").match(/function exploreScene\(\) \{[\s\S]*?\n\}/)[0];
  assert.match(scene, /title: exploreTitle\(caption\),/);
  assert.ok(!/\.name\b/.test(scene), "no file name goes into the scene");
  const manifest = sample({ title: exploreTitle(""), caption: "" });
  assert.match(buildHtml({ manifest, still: jpeg, target: jpeg, script: "" }), /<title>Our family mosaic<\/title>/);
});
