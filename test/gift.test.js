import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CSP, buildManifest, bundleModules, dedupeAssigned } from "../web/js/explore-pack.js";
import {
  FILE_LASTS, GIFT_MODULES, MAX_MOMENTS, buildGiftHtml, cleanGift, giftDate, linkLasts, tileFor,
} from "../web/js/gift-pack.js";
import { flightCamera, settle, tileFlight } from "../web/js/gift-motion.js";
import { cardAddress, giftCardPdf } from "../web/js/gift-card.js";
import { qrMatrix } from "../web/js/qr.js";
import { evenTiling } from "../web/js/tiling.js";
import { pageLayout } from "../web/js/layout.js";

const source = (name) => readFileSync(new URL(`../web/js/${name}`, import.meta.url), "utf8");
const script = () => bundleModules(GIFT_MODULES.map((name) => ({ name, source: source(name) })));
const jpeg = "data:image/jpeg;base64,AAAA";

function page(gift, extra = {}) {
  const { cells } = dedupeAssigned([4, 9, 4, 4]);
  const manifest = buildManifest({
    title: "x", caption: "", page: pageLayout({ widthPx: 1000, heightPx: 1200, dpi: 300 }),
    tiling: evenTiling(2, 2), cells, photos: [{ thumb: jpeg }, { thumb: jpeg }], blend: 0.4, tint: 0.4,
  });
  return buildGiftHtml({ manifest, still: jpeg, target: jpeg, script: script(), gift: cleanGift(gift, { photos: 2, tiles: 4 }), lasts: FILE_LASTS, ...extra });
}

test("the maker's words and picks are trimmed to the limits", () => {
  const gift = cleanGift(
    {
      to: "  Nana\n Rose ", message: "one\r\ntwo\n\n\n\nthree " + "x".repeat(900), start: 99,
      moments: [{ photo: 1, caption: "c".repeat(200) }, { photo: 1 }, { photo: 7 }, { photo: -1 }, { photo: 0, extra: "no" }],
    },
    { photos: 3, tiles: 10 }
  );
  assert.equal(gift.to, "Nana Rose");
  assert.ok(gift.message.startsWith("one\ntwo\n\nthree"));
  assert.equal(gift.message.length, 600);
  assert.equal(gift.start, 5, "a tile that isn't there falls back to the middle");
  assert.deepEqual(gift.moments.map((m) => [m.photo, m.caption.length]), [[1, 80], [0, 0]]);
  const many = cleanGift({ moments: Array.from({ length: 30 }, (_, i) => ({ photo: i })) }, { photos: 30, tiles: 40 });
  assert.equal(many.moments.length, MAX_MOMENTS);
});

test("the reveal starts on the copy of the chosen photo nearest the middle", () => {
  const tiling = evenTiling(5, 5);
  const cells = new Array(25).fill(0);
  cells[0] = cells[12] = cells[24] = 1;
  assert.equal(tileFor(cells, 1, tiling), 12);
  assert.equal(tileFor(cells, 3, tiling), -1);
});

test("the gift page escapes every word and asks nothing of the internet", () => {
  const evil = '</script><img src=https://example.com/a onerror=alert(1)>"';
  const html = page({ to: evil, from: evil, message: evil, moments: [{ photo: 0, caption: evil }] });
  assert.ok(!html.includes("<img src=https://example.com"));
  assert.ok(html.includes(`content="${CSP}"`));
  assert.ok(html.includes('<meta name="referrer" content="no-referrer">') && html.includes('content="noindex, nofollow"'));
  assert.equal(html.match(/<script\b/g).length, 2);
  assert.match(html, /<title>A present for you<\/title>/, "no name in the tab title");
  const markup = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  for (const [, address] of markup.matchAll(/\s(?:src|href|action|poster)="([^"]*)"/g)) assert.match(address, /^data:/);
  const data = JSON.parse(html.match(/id="data">([\s\S]*?)<\/script>/)[1]);
  assert.equal(data.gift.moments[0].caption, evil);
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(/.test(script()));
  assert.doesNotThrow(() => new Function(script()));
  assert.ok(html.includes("__gift_runtime_js.startGift(document);"));
  assert.match(html, /<img id="still"[^>]* hidden>/, "the picture doesn't spoil the surprise");
  assert.ok(html.includes(FILE_LASTS));
});

test("nothing about payment is in the gift page", () => {
  assert.ok(!/stripe|NZ\$|unlock for|payment/i.test(page({ to: "Nana" })));
});

test("dates are dd/mm/yyyy at GMT+12", () => {
  assert.equal(giftDate(Date.UTC(2027, 0, 4, 11, 59)), "04/01/2027");
  assert.equal(giftDate(Date.UTC(2027, 0, 4, 12, 0)), "05/01/2027");
  assert.match(linkLasts(Date.UTC(2027, 0, 4)), /until 04\/01\/2027\. After that/);
});

test("the flight starts on the chosen tile and ends on the whole picture", () => {
  const start = { x: 30, y: 10, side: 1 };
  const first = flightCamera(0, start, 40, 50, 390, 844);
  assert.deepEqual([first.cx, first.cy], [30.5, 10.5]);
  assert.ok(first.scale * start.side > 300, "one tile fills the screen");
  const last = flightCamera(1, start, 40, 50, 390, 844);
  assert.ok(Math.abs(last.cx - 20) < 1e-9 && Math.abs(last.cy - 25) < 1e-9);
  assert.ok(last.scale * 40 <= 390 && last.scale * 50 <= 844);
  assert.equal(tileFlight(0, 0, 60), 1, "the chosen photo is there from the start");
  assert.equal(tileFlight(0, 40, 60), 0);
  assert.equal(tileFlight(1, 60, 60, 1), 1, "every tile has landed by the end");
  assert.ok(tileFlight(0.4, 5, 60) >= tileFlight(0.4, 50, 60), "near ones land first");
  assert.deepEqual([settle(0), settle(1)], [0, 1]);
});

test("a QR code has its finder patterns and grows with the address", () => {
  const small = qrMatrix("https://mosaic.marcusball.nz/g/AAAAAAAAAAAAAAAAAAAAAA");
  assert.equal(small.length, 33); // version 4
  for (const [x, y] of [[0, 0], [small.length - 7, 0], [0, small.length - 7]]) {
    assert.deepEqual(small[y].slice(x, x + 7), [1, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual(small[y + 1].slice(x, x + 7), [1, 0, 0, 0, 0, 0, 1]);
  }
  assert.ok(qrMatrix("x".repeat(400)).length > small.length);
  assert.throws(() => qrMatrix("x".repeat(900)), RangeError);
});

test("the card takes only web addresses, and prints with or without a code", async () => {
  assert.equal(cardAddress("  "), "");
  assert.equal(cardAddress("https://example.com/a"), "https://example.com/a");
  for (const bad of ["example.com", "javascript:alert(1)", "file:///etc/passwd", `https://x.nz/${"a".repeat(400)}`]) assert.equal(cardAddress(bad), null, bad);
  const read = async (args) => Buffer.from(await (await giftCardPdf(args)).arrayBuffer()).toString("latin1");
  const withCode = await read({ to: "Nana", address: "https://example.com/g/abc", lasts: "For a while." });
  assert.match(withCode, /\/MediaBox \[0 0 419\.5276 297\.6378\]/, "A6");
  assert.ok(withCode.includes("Scan to unwrap") && withCode.includes(" re f"));
  const without = await read({ to: "Nana" });
  assert.ok(!without.includes("Scan") && !without.includes(" re f") && without.includes("Open the file"));
});

test("every element the page's scripts look for is in the gift page", () => {
  const html = page({ to: "Nana", moments: [{ photo: 0 }] }).replace(/<script[\s\S]*?<\/script>/g, "");
  for (const file of ["explore-runtime.js", "gift-runtime.js"]) {
    const code = source(file);
    for (const [, id] of code.matchAll(/\$\("([A-Za-z]+)"\)/g)) {
      // "note" may be missing; the replay button is made by the script itself.
      if (id === "note" || id === "data" || code.includes(`.id = "${id}"`)) continue;
      assert.ok(html.includes(`id="${id}"`), `${file} needs #${id}`);
    }
  }
  assert.match(source("explore-runtime.js"), /if \(note\) note\.hidden = true;/);
});
