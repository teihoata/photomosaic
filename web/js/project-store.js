import { packTiling, unpackTiling } from "./tiling.js";

/**
 * One saved project per browser, in IndexedDB, so work survives a reload.
 * Nothing here leaves the device. serialise() and restore() are pure; the store
 * writes a whole save in one transaction, so two tabs can't leave half of each.
 */

/**
 * Bump when an older page couldn't read the record. Saves from OLDEST on are
 * still opened; anything before it is thrown away.
 * 2: mixed tile sizes (solved.tiling), the faces found, and finer tile signatures.
 */
export const FORMAT = 2;
export const OLDEST = 1;
/** Most bytes of photos kept: the main photo plus the tiles. */
export const BUDGET = 150 * 1024 * 1024;

const DB_NAME = "mosaic";
const PROJECT = "project";
const BLOBS = "blobs";
const CURRENT = "current";

export const tileKey = (tile) => `tile-${tile.dhashHi}-${tile.dhashLo}-${tile.blob.size}`;

/**
 * Which tiles fit in the budget. Tiles used in a mosaic most recently are kept
 * first, then the most recently added; the oldest unused go first.
 */
export function withinBudget(tiles, reserved, budget = BUDGET) {
  const order = tiles.map((tile, i) => i).sort((a, b) => (tiles[b].usedAt || 0) - (tiles[a].usedAt || 0) || b - a);
  const kept = new Set();
  let total = reserved;
  for (const i of order) {
    if (total + tiles[i].blob.size > budget) break;
    total += tiles[i].blob.size;
    kept.add(i);
  }
  return kept;
}

/**
 * @param {object} project what is on screen: target {key,name,blob,faces}, tiles,
 *   solved {cols,rows,tiling,assigned}|null, pins (Map cell -> {tile,tried}),
 *   settings, album, isDemo
 * @returns {{record:object, blobs:Map<string,Blob>}}
 */
export function serialise({ target, tiles, solved, pins, settings, album, isDemo }, { now = Date.now(), budget = BUDGET } = {}) {
  // Tiles in the mosaic on screen count as used now.
  if (solved) for (const i of solved.assigned) tiles[i].usedAt = now;
  const kept = withinBudget(tiles, target.blob.size, budget);
  const blobs = new Map([[target.key, target.blob]]);
  const saved = [];
  const keys = new Map();
  tiles.forEach((tile, i) => {
    if (!kept.has(i)) return;
    const key = tileKey(tile);
    keys.set(tile, key);
    blobs.set(key, tile.blob);
    const { group, name, album: fromAlbum, lab, dhashLo, dhashHi, usedAt = 0 } = tile;
    saved.push({ key, group, name, album: fromAlbum, lab, dhashLo, dhashHi, usedAt });
  });
  const cells = solved ? Array.from(solved.assigned, (i) => keys.get(tiles[i])) : null;
  const record = {
    version: FORMAT,
    savedAt: now,
    isDemo: Boolean(isDemo),
    settings: structuredClone(settings),
    album: album ? { link: album.link, title: album.title } : null,
    target: { key: target.key, name: target.name, faces: structuredClone(target.faces ?? []) },
    tiles: saved,
    // A mosaic with a tile that didn't fit is matched again instead.
    solved: cells && cells.every(Boolean) ? { cols: solved.cols, rows: solved.rows, tiling: packTiling(solved.tiling), cells } : null,
    pins: [...(pins || [])]
      .filter(([, pin]) => keys.has(pin.tile))
      .map(([cell, pin]) => ({ cell, key: keys.get(pin.tile), tried: [...pin.tried].map((t) => keys.get(t)).filter(Boolean) })),
  };
  return { record, blobs };
}

const usable = (record) =>
  Boolean(record && record.version >= OLDEST && record.version <= FORMAT && record.target && Array.isArray(record.tiles) && record.settings);

/** Back to live shapes, or null if the save can't be used. */
export function restore(record, blobs) {
  if (!usable(record)) return null;
  const photo = blobs.get(record.target.key);
  if (!photo) return null;
  const tiles = record.tiles.filter((t) => blobs.has(t.key)).map(({ key, ...tile }) => ({ ...tile, key, blob: blobs.get(key) }));
  // A Build it pattern needs only the main photo; a mosaic is nothing without its tiles.
  if (!tiles.length && !record.settings.build?.on) return null;
  const index = new Map(tiles.map((t, i) => [t.key, i]));
  let solved = null;
  const s = record.solved;
  const tiling = s && unpackTiling(s.cols, s.rows, s.tiling);
  if (tiling && s.cells.length === tiling.count && s.cells.every((key) => index.has(key))) {
    solved = { cols: s.cols, rows: s.rows, tiling, assigned: Int32Array.from(s.cells, (key) => index.get(key)) };
  }
  const pins = new Map(
    (record.pins || [])
      .filter((p) => index.has(p.key))
      .map((p) => [p.cell, { tile: tiles[index.get(p.key)], tried: new Set(p.tried.filter((k) => index.has(k)).map((k) => tiles[index.get(k)])) }])
  );
  return {
    savedAt: record.savedAt,
    isDemo: record.isDemo,
    settings: record.settings,
    album: record.album,
    target: { ...record.target, blob: photo },
    tiles,
    solved,
    pins,
  };
}

/*
 * Safari's private browsing won't keep a Blob in IndexedDB, but keeps its bytes.
 * Photos are stored as Blobs wherever that works, and always read back as Blobs.
 */
const asBytes = async ([key, blob]) => [key, { type: blob.type, bytes: await blob.arrayBuffer() }];
const asBlob = (kept) => (kept instanceof Blob ? kept : new Blob([kept.bytes], { type: kept.type }));

/** @param {IDBFactory} [idb] passed in by tests */
export function createProjectStore(idb = globalThis.indexedDB) {
  let opening = null;
  let bytesOnly = false; // set once a save of Blobs was refused and one of bytes worked
  let saved = Promise.resolve();

  const open = () =>
    (opening ??= new Promise((resolve, reject) => {
      if (!idb) return reject(new Error("This browser has no storage for saving."));
      const request = idb.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(PROJECT);
        request.result.createObjectStore(BLOBS);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch((err) => {
      opening = null;
      throw err;
    }));

  /** Run `work` inside one transaction; resolves with its holder once committed. */
  async function run(mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([PROJECT, BLOBS], mode);
      const out = {};
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Saving was stopped by the browser."));
      try {
        work(tx.objectStore(PROJECT), tx.objectStore(BLOBS), out);
      } catch (err) {
        // A value the browser refuses to store throws here, not on the transaction.
        try {
          tx.abort();
        } catch {
          /* already over */
        }
        reject(err);
      }
    });
  }

  const forget = () =>
    run("readwrite", (project, blobs) => {
      project.clear();
      blobs.clear();
    });

  /** One whole save, in one transaction. */
  async function write(record, blobs) {
    const out = await run("readwrite", (project, store, result) => {
      project.get(CURRENT).onsuccess = (e) => {
        const now = e.target.result;
        if (now && (now.version > record.version || (record.isDemo && usable(now) && !now.isDemo))) return;
        result.written = true;
        project.put(record, CURRENT);
        store.getAllKeys().onsuccess = (keys) => {
          const have = new Set(keys.target.result);
          for (const [key, blob] of blobs) if (!have.has(key)) store.put(blob, key);
          for (const key of have) if (!blobs.has(key)) store.delete(key);
        };
      };
    });
    return Boolean(out.written);
  }

  /** As Blobs, or where those are refused, the same save again as bytes. */
  async function writeEither(record, blobs) {
    if (!bytesOnly) {
      try {
        return await write(record, blobs);
      } catch (err) {
        if (err?.name === "QuotaExceededError") throw err;
      }
    }
    // Read before the transaction, which would close while waiting.
    const written = await write(record, new Map(await Promise.all([...blobs].map(asBytes))));
    bytesOnly = true;
    return written;
  }

  return {
    forget,

    /** Just enough to offer "carry on": no photos are read. */
    async peek() {
      const out = await run("readonly", (project, _, result) => {
        project.get(CURRENT).onsuccess = (e) => (result.record = e.target.result);
      });
      const { record } = out;
      if (!record) return null;
      if (usable(record)) return { savedAt: record.savedAt, isDemo: record.isDemo, photos: record.tiles.length, ...(record.settings.build?.on ? { building: true } : {}) };
      // An older or broken save goes; a newer one belongs to a newer page.
      if (!(record.version > FORMAT)) await forget();
      return null;
    },

    async load() {
      const out = await run("readonly", (project, blobs, result) => {
        result.blobs = new Map();
        project.get(CURRENT).onsuccess = (e) => {
          const record = (result.record = e.target.result);
          if (!usable(record)) return;
          for (const key of [record.target.key, ...record.tiles.map((t) => t.key)]) {
            blobs.get(key).onsuccess = (got) => got.target.result && result.blobs.set(key, asBlob(got.target.result));
          }
        };
      });
      return restore(out.record, out.blobs);
    },

    /**
     * Replace the saved project. Returns false without writing when that would
     * put the demo, or an older format, over someone's real work.
     */
    save({ record, blobs }) {
      // In turn, so a slower save can't land on top of a newer one.
      const next = saved.then(() => writeEither(record, blobs));
      saved = next.catch(() => {});
      return next;
    },
  };
}
