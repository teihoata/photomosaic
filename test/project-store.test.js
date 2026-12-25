import { test } from "node:test";
import assert from "node:assert/strict";
import { BUDGET, FORMAT, OLDEST, createProjectStore, restore, serialise, tileKey, withinBudget } from "../web/js/project-store.js";
import { evenTiling, mixedTiling } from "../web/js/tiling.js";
import { fakeIndexedDB } from "./fake-idb.js";

const blob = (bytes, fill = "a") => new Blob([fill.repeat(bytes)]);
const tile = (n, bytes = 10, usedAt = 0) => ({
  blob: blob(bytes), thumb: {}, dhashLo: n, dhashHi: 0, lab: new Float32Array(27).fill(n), group: "Trip", name: `${n}.jpg`, album: false, usedAt,
});
const settings = { preset: "a4", detail: 16, caption: "For Mum", crop: { cx: 0.4, cy: 0.5, zoom: 2 } };

function project({ tiles = [tile(1), tile(2), tile(3)], isDemo = false } = {}) {
  const solved = { cols: 2, rows: 2, tiling: evenTiling(2, 2), assigned: Int32Array.from([0, 1, 1, 0]) };
  const pins = new Map([[3, { tile: tiles[0], tried: new Set([tiles[1]]) }]]);
  const target = { key: "target-1", name: "me.jpg", blob: blob(20) };
  return { target, tiles, solved, pins, settings, album: { link: "https://photos.app.goo.gl/abc", title: "Trip" }, isDemo };
}

test("a project comes back as it was: tiles, mosaic, swaps, caption and album", () => {
  const before = project();
  const { record, blobs } = serialise(before, { now: 1000 });
  assert.equal(record.version, FORMAT);
  assert.ok(!JSON.stringify(record).includes("thumb"), "only compressed photos are kept");
  const after = restore(structuredClone(record), blobs);
  assert.deepEqual(after.settings, settings);
  assert.deepEqual(after.album, before.album);
  assert.equal(after.target.name, "me.jpg");
  assert.equal(after.target.blob, before.target.blob);
  assert.deepEqual(after.tiles.map((t) => t.name), ["1.jpg", "2.jpg", "3.jpg"]);
  assert.deepEqual(after.tiles[1].lab, before.tiles[1].lab);
  assert.deepEqual([...after.solved.assigned], [0, 1, 1, 0]);
  const pin = after.pins.get(3);
  assert.equal(pin.tile, after.tiles[0]);
  assert.deepEqual([...pin.tried], [after.tiles[1]]);
});

test("mixed tile sizes come back as they were, and a save from before them still opens", () => {
  const before = project();
  const tiling = mixedTiling(4, 4, Float32Array.from({ length: 16 }, (_, i) => (i < 4 ? 1 : 0)), "faces");
  before.solved = { cols: 4, rows: 4, tiling, assigned: Int32Array.from({ length: tiling.count }, (_, i) => i % 3) };
  before.target.faces = [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4, features: [] }];
  const { record, blobs } = serialise(before, { now: 1 });
  const after = restore(structuredClone(record), blobs);
  assert.deepEqual(after.solved.tiling, tiling);
  assert.deepEqual(after.solved.assigned, before.solved.assigned);
  assert.deepEqual(after.target.faces, before.target.faces);
  assert.equal(restore({ ...record, solved: { ...record.solved, tiling: { per: 2, cells: [0, 0, 4] } } }, blobs).solved, null);

  const old = structuredClone(serialise(project(), { now: 1 }).record);
  old.version = 1;
  delete old.solved.tiling;
  delete old.target.faces;
  const opened = restore(old, serialise(project(), { now: 1 }).blobs);
  assert.deepEqual(opened.solved.tiling, evenTiling(2, 2));
  assert.equal(opened.target.faces, undefined);
});

test("over budget, the oldest unused photos go first", () => {
  const tiles = [tile(1, 10, 50), tile(2, 10, 0), tile(3, 10, 90), tile(4, 10, 0)];
  assert.deepEqual([...withinBudget(tiles, 0, 40)].sort(), [0, 1, 2, 3]);
  assert.deepEqual([...withinBudget(tiles, 0, 30)].sort(), [0, 2, 3], "the older of the two never used goes");
  assert.deepEqual([...withinBudget(tiles, 0, 20)].sort(), [0, 2]);
  assert.deepEqual([...withinBudget(tiles, 15, 30)].sort(), [2], "the main photo counts too");
  assert.equal(BUDGET, 150 * 1024 * 1024);
});

test("photos in the mosaic count as used now, and unused ones are left out to fit", () => {
  const p = project();
  const { record } = serialise(p, { now: 500, budget: 40 });
  assert.deepEqual(record.tiles.map((t) => t.name), ["1.jpg", "2.jpg"]);
  assert.deepEqual(record.tiles.map((t) => t.usedAt), [500, 500]);
  assert.equal(record.solved.cells.length, 4);
});

test("a mosaic whose tiles didn't all fit is matched again, with no broken swaps", () => {
  const { record, blobs } = serialise(project(), { now: 500, budget: 30 });
  const after = restore(record, blobs);
  assert.equal(after.tiles.length, 1);
  assert.equal(after.solved, null);
  assert.ok([...after.pins.values()].every((pin) => after.tiles.includes(pin.tile)));
});

test("another format, a missing main photo or no tiles is not restored", () => {
  const { record, blobs } = serialise(project(), { now: 1 });
  assert.equal(restore({ ...record, version: OLDEST - 1 }, blobs), null);
  assert.equal(restore(record, new Map([...blobs].filter(([k]) => k !== "target-1"))), null);
  assert.equal(restore(record, new Map([["target-1", blobs.get("target-1")]])), null);
  assert.equal(restore(undefined, blobs), null);
});

test("saved and loaded through the store, one transaction a save", async () => {
  const idb = fakeIndexedDB();
  const store = createProjectStore(idb);
  assert.equal(await store.peek(), null);
  const p = project();
  assert.equal(await store.save(serialise(p, { now: 7 })), true);
  assert.equal(idb.transactions.length, 1);
  assert.deepEqual(await store.peek(), { savedAt: 7, isDemo: false, photos: 3 });
  const after = await createProjectStore(idb).load();
  assert.deepEqual(after.tiles.map((t) => t.key), p.tiles.map(tileKey));

  // Dropping a photo removes its blob; adding one stores it.
  const next = project({ tiles: [p.tiles[0], p.tiles[1], tile(9)] });
  await store.save(serialise(next, { now: 8 }));
  assert.deepEqual([...idb.stores.get("blobs").keys()].sort(), ["target-1", ...next.tiles.map(tileKey)].sort());
});

test("two tabs: the last save wins whole, even when they share photos", async () => {
  const idb = fakeIndexedDB();
  const [one, two] = [createProjectStore(idb), createProjectStore(idb)];
  const a = project();
  const b = project({ tiles: [tile(4), tile(5), tile(6)] });
  await one.save(serialise(a, { now: 1 }));
  await two.peek(); // both tabs open, so the saves really do queue in this order
  await Promise.all([two.save(serialise(b, { now: 2 })), one.save(serialise(a, { now: 3 }))]);
  const after = await one.load();
  assert.equal(after.savedAt, 3);
  assert.equal(after.tiles.length, 3);
  assert.equal(idb.stores.get("blobs").size, 4);
});

test("forget really deletes the photos", async () => {
  const idb = fakeIndexedDB();
  const store = createProjectStore(idb);
  await store.save(serialise(project()));
  await store.forget();
  assert.equal(idb.stores.get("project").size, 0);
  assert.equal(idb.stores.get("blobs").size, 0);
  assert.equal(await store.load(), null);
});

test("the demo never replaces someone's own saved mosaic", async () => {
  const store = createProjectStore(fakeIndexedDB());
  await store.save(serialise(project(), { now: 1 }));
  assert.equal(await store.save(serialise(project({ isDemo: true }), { now: 2 })), false);
  assert.equal((await store.peek()).savedAt, 1);
  await store.forget();
  assert.equal(await store.save(serialise(project({ isDemo: true }), { now: 3 })), true);
  assert.equal(await store.save(serialise(project(), { now: 4 })), true);
});

test("an older save is thrown away, a newer one is left alone", async () => {
  const idb = fakeIndexedDB();
  const store = createProjectStore(idb);
  await store.save(serialise(project()));
  idb.stores.get("project").get("current").version = OLDEST - 1;
  assert.equal(await store.peek(), null);
  assert.equal(idb.stores.get("project").size, 0);
  assert.equal(idb.stores.get("blobs").size, 0);

  await store.save(serialise(project()));
  idb.stores.get("project").get("current").version = FORMAT + 1;
  assert.equal(await store.peek(), null);
  assert.equal(await store.save(serialise(project())), false);
  assert.equal(idb.stores.get("project").get("current").version, FORMAT + 1);
});

test("a full or refused store rejects and leaves the last save as it was", async () => {
  const idb = fakeIndexedDB({ quota: 60 });
  const store = createProjectStore(idb);
  await store.save(serialise(project(), { now: 1 }));
  const bigger = project({ tiles: [tile(1, 100), tile(2), tile(3)] });
  await assert.rejects(store.save(serialise(bigger, { now: 2 })), { name: "QuotaExceededError" });
  assert.equal((await store.peek()).savedAt, 1);
  await assert.rejects(createProjectStore(null).peek(), /no storage/);
});

test("where Blobs are refused the bytes are kept, one transaction a save, and come back as Blobs", async () => {
  const idb = fakeIndexedDB({ refusesBlobs: true });
  const store = createProjectStore(idb);
  const p = project();
  p.target.blob = new Blob(["me"], { type: "image/jpeg" });
  assert.equal(await store.save(serialise(p, { now: 1 })), true);
  assert.equal(await store.save(serialise(p, { now: 2 })), true);
  assert.equal(idb.transactions.length, 2);
  const after = await createProjectStore(idb).load();
  assert.equal(after.savedAt, 2);
  assert.equal(after.target.blob.type, "image/jpeg");
  assert.equal(await after.target.blob.text(), "me");
  assert.equal(await after.tiles[0].blob.text(), await p.tiles[0].blob.text());
});

test("a save holding both Blobs and bytes opens", async () => {
  const idb = fakeIndexedDB();
  const store = createProjectStore(idb);
  const p = project();
  await store.save(serialise(p, { now: 1 }));
  const key = tileKey(p.tiles[0]);
  const blob = idb.stores.get("blobs").get(key);
  idb.stores.get("blobs").set(key, { type: blob.type, bytes: await blob.arrayBuffer() });
  const after = await store.load();
  assert.ok(after.tiles.every((t) => t.blob instanceof Blob));
  assert.equal(await after.tiles[0].blob.text(), await blob.text());
});

test("saves land in the order they were asked for, even when one has to be retried", async () => {
  const idb = fakeIndexedDB({ refusesBlobs: true });
  const store = createProjectStore(idb);
  const big = project({ tiles: [tile(1, 100_000), tile(2), tile(3)] });
  await Promise.all([store.save(serialise(big, { now: 1 })), store.save(serialise(project(), { now: 2 }))]);
  assert.equal((await store.peek()).savedAt, 2);
});

test("a wall piece's set-up is saved with the rest, and a save without one still opens", () => {
  const before = project();
  before.settings = { ...settings, wallOn: true, wallChoice: { layout: "3x3", panel: "50x70", turn: "auto", gapCm: 2, edgeCm: 1.5 }, wallDetail: 60 };
  const { record, blobs } = serialise(before, { now: 1 });
  assert.deepEqual(restore(structuredClone(record), blobs).settings, before.settings);
  assert.equal(record.version, FORMAT, "older saves and pages are not shut out");
  const old = serialise(project(), { now: 1 });
  assert.equal(restore(old.record, old.blobs).settings.wallOn, undefined);
});
