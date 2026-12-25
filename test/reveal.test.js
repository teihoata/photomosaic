import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FPS, LENGTHS, MARK_STRIP, SHAPES, STORED_PX, cameraAt, chooseClipType, defaultCell, endView, frameCount, levelFor,
  levelPlan, progressAt, startView, viewRect, countFrames, lostFrames,
} from "../web/js/reveal.js";
import { pageLayout } from "../web/js/layout.js";

const size = { widthPx: 4724, heightPx: 5906, dpi: 300 };
const page = pageLayout(size, { style: "caption" });
const [cols, rows] = [40, 48];
const inside = (a, b) => a.x >= b.x - 1e-6 && a.y >= b.y - 1e-6 && a.x + a.w <= b.x + b.w + 1e-6 && a.y + a.h <= b.y + b.h + 1e-6;

test("each length has its frames, counted not timed", () => {
  assert.deepEqual(LENGTHS.map(frameCount), [180, 210, 240]);
});

test("the default start is near the middle, a little high", () => {
  const cell = defaultCell(cols, rows);
  assert.equal(cell % cols, 20);
  assert.equal(Math.floor(cell / cols), 20);
});

test("the start is a handful of tiles, each at its stored size, on the mosaic", () => {
  for (const shape of Object.values(SHAPES)) {
    for (const cell of [0, defaultCell(cols, rows), cols * rows - 1]) {
      const start = startView(page, cols, rows, cell, shape);
      assert.ok(Math.abs((page.inner.w / cols) * (shape.width / start.w) - STORED_PX) < 1e-6);
      assert.ok(inside(viewRect(start, shape), page.inner));
    }
  }
});

test("the end frame is the whole page, with room below for the site's name", () => {
  const whole = { x: 0, y: 0, w: page.width, h: page.height };
  for (const shape of Object.values(SHAPES)) {
    for (const reserve of [0, MARK_STRIP]) {
      const rect = viewRect(endView(page, shape, reserve), shape);
      assert.ok(inside(whole, rect), "nothing of the page is cut off");
      assert.ok(rect.y + rect.h - page.height >= (reserve * rect.w) / shape.width - 1e-6);
      assert.ok(Math.abs(rect.w - page.width) < 1e-6 || Math.abs(rect.h - (reserve * rect.w) / shape.width - page.height) < 1e-6, "and no smaller than it has to be");
    }
  }
});

test("the pull-back starts still, only ever widens, and holds the last second", () => {
  const shape = SHAPES.portrait;
  const start = startView(page, cols, rows, defaultCell(cols, rows), shape);
  const end = endView(page, shape);
  for (const seconds of LENGTHS) {
    const total = frameCount(seconds);
    const views = Array.from({ length: total }, (_, i) => cameraAt(i, total, start, end));
    assert.deepEqual(views[0], start);
    for (const view of views.slice(-FPS)) assert.deepEqual(view, end);
    assert.notDeepEqual(views.at(-FPS - 5), end);
    for (let i = 1; i < total; i++) {
      assert.ok(views[i].w >= views[i - 1].w);
      assert.ok(inside(viewRect(views[i - 1], shape), viewRect(views[i], shape)), `frame ${i} keeps what was on screen`);
    }
    assert.equal(progressAt(0, total), 0);
    assert.equal(progressAt(total - 1, total), 1);
  }
});

test("every frame's sharp tiles were prepared", () => {
  for (const shape of Object.values(SHAPES)) {
    const start = startView(page, cols, rows, 0, shape);
    const end = endView(page, shape, MARK_STRIP);
    const plan = new Map(levelPlan(page, cols, rows, start, end, shape).map((p) => [p.px, p]));
    const w = page.inner.w / cols;
    const h = page.inner.h / rows;
    for (let i = 0; i < 210; i++) {
      const view = cameraAt(i, 210, start, end);
      const level = levelFor(w * (shape.width / view.w));
      if (!level) continue;
      const p = plan.get(level.px);
      const rect = viewRect(view, shape);
      // The part of the view that is over the mosaic.
      const x = Math.max(rect.x, page.inner.x);
      const y = Math.max(rect.y, page.inner.y);
      const seen = { x, y, w: Math.min(rect.x + rect.w, page.inner.x + page.inner.w) - x, h: Math.min(rect.y + rect.h, page.inner.y + page.inner.h) - y };
      assert.ok(inside(seen, { x: page.inner.x + p.c0 * w, y: page.inner.y + p.r0 * h, w: (p.c1 - p.c0 + 1) * w, h: (p.r1 - p.r0 + 1) * h }), `frame ${i}`);
    }
    assert.equal(levelFor(STORED_PX).px, STORED_PX);
    assert.equal(levelFor(20), null);
  }
});

test("MP4 where the browser can, WebM otherwise, nothing when neither", () => {
  assert.equal(chooseClipType(() => true).ext, "mp4");
  assert.match(chooseClipType(() => true).mimeType, /avc1/);
  assert.deepEqual(chooseClipType((t) => t === "video/mp4"), { mimeType: "video/mp4", ext: "mp4" });
  assert.deepEqual(chooseClipType((t) => t.startsWith("video/webm")), { mimeType: "video/webm;codecs=vp9", ext: "webm" });
  assert.equal(chooseClipType(() => false), null);
  assert.equal(chooseClipType(undefined), null);
});

/** A WebM as a recorder writes it: its Segment and Clusters don't say how long they are. */
function webm(frames) {
  const open = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  const block = [0xa3, 0x84, 0x81, 0, 0, 0x80];
  const cluster = [0x1f, 0x43, 0xb6, 0x75, ...open, 0xe7, 0x81, 0, ...Array(frames).fill(block).flat()];
  return new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, ...open, ...cluster, ...cluster]);
}

/** A fragmented MP4: two fragments of `frames` samples each. */
function mp4(frames) {
  const box = (type, ...inside) => {
    const body = inside.flat();
    return [0, 0, 0, body.length + 8, ...Buffer.from(type), ...body];
  };
  const fragment = box("moof", box("traf", box("trun", [0, 0, 0, 0, 0, 0, 0, frames])));
  return new Uint8Array([...box("ftyp", [0, 0, 0, 0]), ...fragment, ...box("mdat", [1, 2, 3]), ...fragment]);
}

test("the frames a recording kept are counted, and only a big loss is mentioned", () => {
  assert.equal(countFrames(webm(30)), 60);
  assert.equal(countFrames(mp4(30)), 60);
  assert.equal(countFrames(new Uint8Array([1, 2, 3])), null);
  assert.equal(lostFrames(120, 210), true);
  assert.equal(lostFrames(207, 210), false);
  assert.equal(lostFrames(null, 210), false);
});
