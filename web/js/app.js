/**
 * Mosaic web app. Decoding, tile prep, matching, blending and export all run in
 * this tab, and files from this device never leave it. Only the optional Google
 * Photos album import uses the network (see album.js).
 */
import { rgb3x3ToLabVector } from "./color.js";
import {
  makeCanvas, closeIfPossible, yieldToBrowser, decodeImage, drawCover,
  prepareTileImage, gradeTargetImageData, finishFullFrame,
} from "./imaging.js";
import { readZipEntries } from "./zip.js";
import { makeDemoData } from "./demo.js";
import {
  DEFAULT_GROUP, basename, dedupeTiles, findGroupNames, isHeic, isImageItem, isZipItem, runPool,
} from "./library.js";
import { PRESETS, DEFAULT_PRESET, gridFor, hasOrientation, resolveSize } from "./print-size.js";
import { AlbumError, MAX_ALBUM_PHOTOS, createAlbumClient, extractAlbumLink, resolveApiBase } from "./album.js";
import { renderOutputs } from "./export.js";

const TILE_PREP_PX = 200;
const PREVIEW_TARGET_WIDTH = 960;
const FEW_PHOTOS = 100;
const SOLVER_DEFAULTS = { seed: 42, minDist: 9, usageWeight: 2200, fairReuse: 4 };

const els = {};
for (const el of document.querySelectorAll("[id]")) els[el.id] = el;

const state = {
  target: null,
  targetVersion: 0,
  tiles: [],
  groupNames: [],
  groupCounts: [],
  tileVersion: 0,
  isDemo: false,
  preset: DEFAULT_PRESET,
  orientation: "auto",
  size: resolveSize({ preset: DEFAULT_PRESET }),
  sizeOk: true,
  detail: 40,
  blend: 0.44,
  tint: 0.45,
  framing: "center",
  fair: true,
  solved: null,
  solveActive: false,
  solveStopped: false,
  solveReq: 0,
  solveTimer: 0,
  worker: null,
  solveDoneSeq: 0,
  previewCache: null,
  showTarget: false,
  importing: null, // AbortController while photos are being added
  exporting: null, // AbortController while the full-size file is made
  totalDupes: 0,
  totalSkipped: 0,
  outputUrls: [],
  previewRaf: 0,
};

// --- Small helpers ---------------------------------------------------------
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const num = (n) => n.toLocaleString("en-NZ");
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const messageOf = (err) => (err && err.message ? err.message : String(err));
const isBusy = () => Boolean(state.importing || state.exporting);

function formatBytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function recomputeGroups() {
  const map = new Map();
  const names = [];
  const counts = [];
  for (const t of state.tiles) {
    let idx = map.get(t.group);
    if (idx === undefined) {
      idx = names.length;
      map.set(t.group, idx);
      names.push(t.group);
      counts.push(0);
    }
    counts[idx]++;
  }
  state.groupNames = names;
  state.groupCounts = counts;
}

function grid() {
  return gridFor(state.size, state.detail);
}

function currentSolveKey() {
  const { widthPx, heightPx } = state.size;
  return [state.detail, widthPx, heightPx, state.framing, state.fair ? 1 : 0, state.tileVersion, state.targetVersion].join("|");
}

function hasCurrentSolution() {
  return Boolean(state.solved && !state.solveActive && state.solved.key === currentSolveKey());
}

// --- Status, errors and buttons --------------------------------------------
function showError(el, message) {
  el.textContent = message;
  el.hidden = !message;
}

/** Announced to screen readers, so only used for real changes, not ticks. */
function setPreviewStatus(text) {
  els.previewStatus.textContent = text;
}

function showPrep(message, pct = null) {
  els.prepWrap.hidden = false;
  els.prepStatus.textContent = message;
  if (pct === null) els.prepProgress.removeAttribute("value");
  else els.prepProgress.value = pct;
}

/** The panel over the preview: what's missing, or matching progress. */
function showPlaceholder(text, { pct = null, action = "" } = {}) {
  els.previewPlaceholder.hidden = false;
  els.placeholderText.textContent = text;
  els.solveProgress.hidden = pct === null;
  if (pct !== null) els.solveProgress.value = pct;
  els.solveBtn.hidden = !action;
  els.solveBtn.textContent = action;
}

function nextStepText() {
  if (!state.target && state.tiles.length === 0) return "Choose your main photo to begin, or try the demo.";
  if (!state.target) return "Now choose your main photo.";
  return "Now add the photos that will become the tiles.";
}

function refreshPlaceholder() {
  if (state.target && state.tiles.length > 0) return;
  showPlaceholder(nextStepText());
  setPreviewStatus("");
}

function refreshButtons() {
  const busy = isBusy();
  for (const el of document.querySelectorAll("[data-lock]")) el.disabled = busy;
  els.clearLibBtn.disabled = busy || state.tiles.length === 0;
  els.cancelPrepBtn.disabled = !state.importing || state.importing.signal.aborted;
  els.cancelExportBtn.disabled = !state.exporting || state.exporting.signal.aborted;
  els.showTargetBtn.disabled = busy || !hasCurrentSolution();
  els.showTargetBtn.textContent = state.showTarget ? "Show mosaic" : "Show original";
  els.exportBtn.disabled = busy || !state.sizeOk || !hasCurrentSolution();
  els.exportHint.hidden = !els.exportBtn.disabled || busy;
  els.exportHint.textContent = !state.sizeOk
    ? "Fix the custom size above first."
    : state.target && state.tiles.length > 0
      ? "Ready once the preview has finished."
      : nextStepText();
  els.step1.classList.toggle("done", Boolean(state.target));
  els.step2.classList.toggle("done", state.tiles.length > 0);
  els.studio.classList.toggle("empty", !state.target && state.tiles.length === 0);
}

function updateLibraryStats() {
  const total = state.tiles.length;
  els.libraryStats.hidden = total === 0;
  if (total === 0) return;
  let html = `<span class="stat-total">${plural(total, "photo")} ready</span>`;
  if (state.groupNames.length > 1) {
    html += state.groupNames
      .map((g, i) => `<span class="chip">${escapeHtml(g === DEFAULT_GROUP ? "Your photos" : g)} <b>${num(state.groupCounts[i])}</b></span>`)
      .join("");
  }
  const notes = [];
  if (state.totalDupes > 0) notes.push(`${plural(state.totalDupes, "duplicate")} removed`);
  if (state.totalSkipped > 0) notes.push(`${plural(state.totalSkipped, "file")} skipped`);
  if (total < FEW_PHOTOS) notes.push("Photos will repeat a lot. 200 or more looks best.");
  if (notes.length) html += `<span class="stat-note">${notes.join(" · ")}</span>`;
  els.libraryStats.innerHTML = html;
}

// --- Size and tuning -------------------------------------------------------
function updateControlLabels() {
  const { cols, rows, total } = grid();
  const { widthCm, widthPx } = state.size;
  const each = widthCm ? `${(widthCm / cols).toFixed(1)} cm each` : `${Math.round(widthPx / cols)} px each`;
  els.detailOut.textContent = String(state.detail);
  els.tilesHint.textContent =
    `${cols} × ${rows} = ${num(total)} tiles, ${each}.` +
    (widthPx / cols > TILE_PREP_PX * 1.3 ? " Tiles this big will look a little soft." : "");
  els.blendOut.textContent = `${Math.round(state.blend * 100)}%`;
  els.tintOut.textContent = `${Math.round(state.tint * 100)}%`;
  els.sizeHint.textContent = state.size.detail;
  els.previewFrame.style.setProperty("--ratio", String(state.size.widthPx / state.size.heightPx));
}

/** Re-read the size controls. Keeps the last good size while a custom one is invalid. */
function applySize() {
  const custom = state.preset === "custom";
  els.customSize.hidden = !custom;
  els.dpiField.hidden = els.customUnit.value === "px";
  els.orientationField.hidden = !hasOrientation(state.preset);
  const before = currentSolveKey();
  try {
    state.size = resolveSize(
      {
        preset: state.preset,
        orientation: state.orientation,
        custom: { w: els.customW.value, h: els.customH.value, unit: els.customUnit.value, dpi: els.customDpi.value },
      },
      state.target
    );
    state.sizeOk = true;
    showError(els.sizeError, "");
  } catch (err) {
    state.sizeOk = false;
    showError(els.sizeError, messageOf(err));
  }
  updateControlLabels();
  if (currentSolveKey() !== before) scheduleSolve();
  refreshButtons();
}

// --- Main photo ------------------------------------------------------------
function drawTargetThumb() {
  const c = els.targetThumb;
  c.hidden = !state.target;
  if (!state.target) return;
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  drawCover(ctx, state.target.bitmap, state.target.width, state.target.height, 0, 0, c.width, c.height, "center");
}

function setTarget(target) {
  if (state.target) state.target.close();
  state.target = target;
  state.targetVersion++;
  state.previewCache = null;
  state.showTarget = false;
  els.targetName.textContent = target ? target.name : "Drop a photo here, or click to choose";
  els.targetMeta.textContent = target
    ? `${num(target.width)} × ${num(target.height)} px. Click to change it.`
    : "One clear face or a simple scene works best";
  drawTargetThumb();
}

async function setTargetFile(file, { demo = false } = {}) {
  if (!file || (isBusy() && !demo)) return;
  showError(els.targetError, "");
  let decoded;
  try {
    decoded = await decodeImage(file);
  } catch {
    showError(
      els.targetError,
      isHeic(file.name)
        ? "This browser can't open HEIC photos. Save it as a JPEG first, or open this page in Safari."
        : "Couldn't open that file as a photo. Try a JPEG, PNG or WebP."
    );
    return;
  }
  if (!demo) clearDemo();
  setTarget({
    name: file.name || "Main photo",
    bitmap: decoded.drawable,
    width: decoded.width,
    height: decoded.height,
    close: decoded.close,
  });
  applySize();
  refreshPlaceholder();
  scheduleSolve();
}

// --- Adding photos ---------------------------------------------------------
async function walkEntry(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ file, path: prefix ? `${prefix}${entry.name}` : entry.name });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const dirPrefix = prefix ? `${prefix}${entry.name}/` : `${entry.name}/`;
    while (true) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walkEntry(child, dirPrefix, out);
    }
  }
}

function collectDropTopLevel(dt) {
  const entries = [];
  const loose = [];
  if (dt.items && dt.items.length) {
    for (let i = 0; i < dt.items.length; i++) {
      const it = dt.items[i];
      if (it.kind !== "file") continue;
      let entry = null;
      try {
        if (typeof it.webkitGetAsEntry === "function") entry = it.webkitGetAsEntry();
      } catch {
        entry = null;
      }
      if (entry) {
        entries.push(entry);
      } else {
        const f = it.getAsFile();
        if (f) loose.push({ file: f, path: f.name });
      }
    }
  } else if (dt.files) {
    for (const f of dt.files) loose.push({ file: f, path: f.name });
  }
  return { entries, loose };
}

async function collectDropped({ entries, loose }) {
  const out = [...loose];
  for (const entry of entries) await walkEntry(entry, "", out);
  return out;
}

/**
 * Run one import with progress, cancel and error handling. `work` gets the
 * abort signal; whatever it throws is shown under the photo step.
 */
async function runImport(work) {
  if (isBusy()) return;
  const controller = new AbortController();
  state.importing = controller;
  showError(els.sourceError, "");
  els.importNote.hidden = true;
  setPreviewStatus("");
  refreshButtons();
  try {
    await work(controller.signal);
  } catch (err) {
    if (controller.signal.aborted) {
      setPreviewStatus("Stopped. No photos were added.");
    } else {
      console.error(err);
      showError(els.sourceError, messageOf(err));
      if (err instanceof AlbumError && !["empty", "invalid_link"].includes(err.code)) els.zipHelp.open = true;
    }
  } finally {
    state.importing = null;
    els.prepWrap.hidden = true;
    refreshButtons();
  }
}

/** Unpack ZIPs and drop anything that isn't a photo. */
async function expandItems(rawItems, signal) {
  const items = [];
  const problems = [];
  let skipped = 0;
  for (const item of rawItems) {
    signal.throwIfAborted();
    const path = item.path || item.file.name;
    if (isZipItem(item)) {
      showPrep(`Opening ${basename(path)}…`);
      await yieldToBrowser();
      try {
        const zip = await readZipEntries(item.file, path.replace(/\.zip$/i, ""));
        items.push(...zip.entries);
        skipped += zip.skipped;
        if (zip.entries.length === 0) problems.push(`${basename(path)} has no photos in it.`);
      } catch (err) {
        problems.push(`${basename(path)}: ${messageOf(err)}`);
      }
    } else if (isImageItem(item)) {
      items.push({ path, load: () => item.file });
    } else {
      skipped++;
    }
  }
  return { items, skipped, problems };
}

/** Decode, crop, index and dedupe photos, then add them to the library. */
async function indexItems(items, { signal, verb, concurrency = 4 }) {
  const groups = findGroupNames(items);
  const total = items.length;
  let failed = 0;
  let heic = 0;
  let firstError = null;
  const tick = (done) => {
    if (signal.aborted) return;
    showPrep(`${verb} ${num(done)} of ${num(total)}${failed ? ` · ${num(failed)} failed` : ""}`, (done / total) * 100);
  };
  tick(0);
  const prepared = await runPool(
    items,
    concurrency,
    async (item, i) => {
      const decoded = await decodeImage(await item.load());
      try {
        return { ...(await prepareTileImage(decoded, TILE_PREP_PX)), group: groups[i] };
      } finally {
        decoded.close();
      }
    },
    {
      signal,
      onDone: tick,
      onError: (err, item) => {
        failed++;
        firstError ??= err;
        if (isHeic(item.path)) heic++;
      },
    }
  );
  const ready = prepared.filter(Boolean);
  if (signal.aborted) {
    for (const tile of ready) closeIfPossible(tile.thumb);
    signal.throwIfAborted();
  }
  const { accepted, duplicates } = dedupeTiles(ready, state.tiles);
  for (const tile of duplicates) closeIfPossible(tile.thumb);
  state.tiles.push(...accepted);
  state.totalDupes += duplicates.length;
  state.tileVersion++;
  recomputeGroups();
  return { added: accepted.length, duplicates: duplicates.length, failed, heic, firstError };
}

function finishImport(result, { skipped = 0, notes = [] } = {}) {
  state.totalSkipped += skipped + result.failed;
  if (result.heic) {
    notes.push(`${plural(result.heic, "HEIC photo")} couldn't be opened by this browser. Use Safari, or import them with a Google Photos link.`);
  }
  if (result.added === 0 && result.duplicates > 0) notes.push("All of those photos were already here.");
  els.importNote.textContent = notes.join(" ");
  els.importNote.hidden = notes.length === 0;
  updateLibraryStats();
  refreshPlaceholder();
  if (state.target) scheduleSolve();
  else setPreviewStatus(`${plural(result.added, "photo")} added.`);
}

async function addFiles(rawItems, { demo = false } = {}) {
  if (!rawItems || rawItems.length === 0) return;
  await runImport(async (signal) => {
    showPrep("Checking files…");
    await yieldToBrowser();
    const { items, skipped, problems } = await expandItems(rawItems, signal);
    if (items.length === 0) throw new Error(problems.join(" ") || "No photos found there. Choose JPEG, PNG, WebP or ZIP files.");
    if (!demo) clearDemo();
    const result = await indexItems(items, { signal, verb: "Preparing photo" });
    if (result.added + result.duplicates === 0) {
      if (!result.heic) throw new Error("None of those files could be opened as photos.");
    }
    finishImport(result, { skipped, notes: problems });
  });
}

// --- Google Photos shared albums -------------------------------------------
let albumClient = null;
const albumReady = (async () => {
  const setting = window.MOSAIC_CONFIG && window.MOSAIC_CONFIG.albumApi;
  const base = resolveApiBase(setting, window.location.href);
  const client = base && createAlbumClient(base);
  if (client && (await client.check())) albumClient = client;
  els.albumForm.hidden = !albumClient;
  els.albumOff.hidden = Boolean(albumClient);
  els.zipHelp.open = !albumClient;
})();

async function addAlbum(text) {
  await albumReady;
  if (!albumClient) return;
  await runImport(async (signal) => {
    const link = extractAlbumLink(text);
    showPrep("Opening the album…");
    const onWait = (seconds) => showPrep(`Busy right now. Carrying on in ${seconds} seconds…`);
    const album = await albumClient.list(link, {
      signal,
      onWait,
      onProgress: (n) => showPrep(`Reading the album… ${plural(n, "photo")} found`),
    });
    clearDemo();
    const items = album.photos.map((photo) => ({
      path: "album.webp",
      group: album.title,
      load: () => albumClient.photo(photo, { signal, onWait }),
    }));
    const result = await indexItems(items, { signal, verb: "Loading photo", concurrency: 16 });
    if (result.added + result.duplicates === 0) throw result.firstError || new Error("None of the album's photos could be loaded.");
    const notes = result.added ? [`Loaded ${plural(result.added, "photo")} from “${album.title}”.`] : [];
    if (result.added && result.duplicates) notes.push(`${plural(result.duplicates, "duplicate")} left out.`);
    if (album.videos) notes.push(`${plural(album.videos, "video")} left out.`);
    if (result.failed) notes.push(`${plural(result.failed, "photo")} couldn't be loaded. Import the album again to retry.`);
    if (album.truncated) notes.push(`Only the first ${num(MAX_ALBUM_PHOTOS)} were used.`);
    els.albumLink.value = "";
    finishImport(result, { notes });
  });
}

// --- Clearing and demo -----------------------------------------------------
function clearLibrary() {
  stopSolve();
  for (const t of state.tiles) closeIfPossible(t.thumb);
  state.tiles = [];
  state.tileVersion++;
  recomputeGroups();
  state.solved = null;
  state.previewCache = null;
  state.showTarget = false;
  state.totalDupes = 0;
  state.totalSkipped = 0;
  state.isDemo = false;
  els.previewMeta.textContent = "";
  els.importNote.hidden = true;
  updateLibraryStats();
  refreshPlaceholder();
  refreshButtons();
}

/** The person's first own photo replaces the demo, so the two never mix. */
function clearDemo() {
  if (!state.isDemo) return;
  clearLibrary();
  setTarget(null);
  clearOutputs();
  applySize();
}

async function runDemo() {
  if (isBusy()) return;
  if (!state.isDemo && (state.target || state.tiles.length > 0)) {
    if (!window.confirm("Replace your main photo and photos with the demo?")) return;
  }
  clearLibrary();
  setTarget(null);
  let demo = null;
  await runImport(async (signal) => {
    demo = await makeDemoData((done, total) => {
      signal.throwIfAborted();
      showPrep(`Drawing demo photo ${done} of ${total}`, (done / total) * 100);
    });
  });
  if (!demo) return;
  await setTargetFile(demo.targetFile, { demo: true });
  state.isDemo = true;
  els.stage.scrollIntoView({ block: "nearest" });
  await addFiles(demo.sourceItems, { demo: true });
}

// --- Matching --------------------------------------------------------------
function buildCellLabs(cols, rows) {
  const bw = cols * 3;
  const bh = rows * 3;
  const canvas = makeCanvas(bw, bh);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  drawCover(ctx, state.target.bitmap, state.target.width, state.target.height, 0, 0, bw, bh, state.framing);
  const img = ctx.getImageData(0, 0, bw, bh);
  gradeTargetImageData(img.data);
  const data = img.data;
  const cellLabs = new Float32Array(cols * rows * 27);
  const raw = new Array(27);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let ptr = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const px = ((r * 3 + sy) * bw + (c * 3 + sx)) * 4;
          raw[ptr++] = data[px];
          raw[ptr++] = data[px + 1];
          raw[ptr++] = data[px + 2];
        }
      }
      const vec = rgb3x3ToLabVector(raw);
      const base = (r * cols + c) * 27;
      for (let i = 0; i < 27; i++) cellLabs[base + i] = vec[i];
    }
  }
  canvas.width = 0;
  canvas.height = 0;
  return cellLabs;
}

function terminateWorker() {
  if (state.worker) state.worker.terminate();
  state.worker = null;
}

function stopSolve() {
  clearTimeout(state.solveTimer);
  state.solveReq++;
  terminateWorker();
  state.solveActive = false;
}

function scheduleSolve(delay = 0) {
  stopSolve();
  state.solveStopped = false;
  if (state.target && state.tiles.length > 0) {
    state.solveActive = true;
    showPlaceholder("Matching photos…", { pct: 0, action: "Cancel" });
    setPreviewStatus("Matching photos…");
    state.solveTimer = setTimeout(runSolve, delay);
  }
  refreshButtons();
}

function cancelSolve() {
  stopSolve();
  state.solveStopped = true;
  showPlaceholder("Matching stopped.", { action: "Match again" });
  setPreviewStatus("Matching stopped.");
  refreshButtons();
}

function solveFailed(message) {
  stopSolve();
  state.solveStopped = true;
  showPlaceholder(message, { action: "Try again" });
  setPreviewStatus(message);
  refreshButtons();
}

function runSolve() {
  const reqId = ++state.solveReq;
  const { cols, rows, total: totalCells } = grid();
  const solveKey = currentSolveKey();
  const tileCount = state.tiles.length;
  let worker;
  try {
    const cellLabs = buildCellLabs(cols, rows);
    const labs = new Float32Array(tileCount * 27);
    const groupMap = new Map(state.groupNames.map((g, i) => [g, i]));
    const groupIdx = new Int32Array(tileCount);
    state.tiles.forEach((tile, t) => {
      labs.set(tile.lab, t * 27);
      groupIdx[t] = groupMap.get(tile.group);
    });
    const groupCounts = Int32Array.from(state.groupCounts);
    worker = new Worker(new URL("./solver-worker.js", import.meta.url), { type: "module" });
    state.worker = worker;
    worker.postMessage(
      {
        tilesCount: tileCount, labs, groupIdx, groupCounts, cellLabs, totalCells, cols, rows,
        options: { ...SOLVER_DEFAULTS, fair: state.fair },
      },
      [labs.buffer, groupIdx.buffer, groupCounts.buffer, cellLabs.buffer]
    );
  } catch (err) {
    solveFailed(`Couldn't start matching: ${messageOf(err)}`);
    return;
  }

  worker.onmessage = ({ data: msg }) => {
    if (reqId !== state.solveReq) return;
    if (msg.type === "progress") {
      const pct = Math.round((msg.step / msg.total) * 100);
      showPlaceholder(`Matching ${num(totalCells)} tiles… ${pct}%`, { pct, action: "Cancel" });
    } else if (msg.type === "result") {
      terminateWorker();
      state.solveActive = false;
      state.solved = {
        id: ++state.solveDoneSeq,
        key: solveKey,
        cols,
        rows,
        totalCells,
        assigned: msg.assigned,
        uniqueUsed: msg.uniqueUsed,
        maxReuse: msg.maxReuse,
      };
      state.previewCache = null;
      renderPreview();
    } else {
      solveFailed(`Couldn't match the photos: ${msg.message}`);
    }
  };
  worker.onerror = () => {
    if (reqId === state.solveReq) solveFailed("Matching stopped unexpectedly.");
  };
}

// --- Preview ---------------------------------------------------------------
function requestPreviewRender() {
  if (state.previewRaf || !hasCurrentSolution()) return;
  state.previewRaf = requestAnimationFrame(() => {
    state.previewRaf = 0;
    renderPreview();
  });
}

function buildPreviewFrame({ id, cols, rows, assigned }) {
  const tilePx = Math.max(6, Math.round(PREVIEW_TARGET_WIDTH / cols));
  const W = cols * tilePx;
  const H = rows * tilePx;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  for (let i = 0; i < assigned.length; i++) {
    ctx.drawImage(state.tiles[assigned[i]].thumb, (i % cols) * tilePx, Math.floor(i / cols) * tilePx, tilePx, tilePx);
  }
  const baseClean = ctx.getImageData(0, 0, W, H);
  ctx.imageSmoothingQuality = "high";
  drawCover(ctx, state.target.bitmap, state.target.width, state.target.height, 0, 0, W, H, state.framing);
  const gradedTargetData = ctx.getImageData(0, 0, W, H);
  gradeTargetImageData(gradedTargetData.data);
  canvas.width = 0;
  canvas.height = 0;
  return { solvedId: id, W, H, cols, rows, tilePx, baseClean, gradedTargetData };
}

function renderPreview() {
  if (!hasCurrentSolution()) return;
  const { solved } = state;
  if (!state.previewCache || state.previewCache.solvedId !== solved.id) state.previewCache = buildPreviewFrame(solved);
  const frame = state.previewCache;
  const { W, H } = frame;
  const display = els.previewCanvas;
  if (display.width !== W || display.height !== H) {
    display.width = W;
    display.height = H;
  }
  const ctx = display.getContext("2d");
  if (state.showTarget) {
    ctx.putImageData(frame.gradedTargetData, 0, 0);
  } else {
    const out = new Uint8ClampedArray(frame.baseClean.data);
    finishFullFrame(out, frame.gradedTargetData.data, W, H, frame.cols, frame.rows, frame.tilePx, state.blend, state.tint);
    ctx.putImageData(new ImageData(out, W, H), 0, 0);
  }
  els.previewPlaceholder.hidden = true;
  display.setAttribute("aria-label", state.showTarget ? "Your main photo, cropped to the chosen size" : `Mosaic preview, ${solved.cols} by ${solved.rows} tiles`);
  els.previewMeta.textContent = `${solved.cols} × ${solved.rows} tiles`;
  els.previewCaption.innerHTML = state.showTarget ? "<i>Your main photo</i>, cropped to fit." : `<i>Your mosaic</i>, ${escapeHtml(state.size.label)}.`;
  setPreviewStatus(`Preview ready. ${num(solved.uniqueUsed)} of ${plural(state.tiles.length, "photo")} used, up to ${num(solved.maxReuse)} times each.`);
  refreshButtons();
}

// --- Export ----------------------------------------------------------------
function clearOutputs() {
  for (const url of state.outputUrls) URL.revokeObjectURL(url);
  state.outputUrls = [];
  els.outputs.hidden = true;
  els.outputs.replaceChildren();
}

function showOutputs(list) {
  const links = document.createElement("div");
  links.className = "downloads";
  for (const item of list) {
    const url = URL.createObjectURL(item.blob);
    state.outputUrls.push(url);
    if (item.kind === "preview") {
      const fig = document.createElement("figure");
      fig.className = "output-figure";
      const img = document.createElement("img");
      img.src = url;
      img.alt = "The finished mosaic";
      fig.append(img);
      els.outputs.append(fig);
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = item.filename;
    a.className = item.kind === "print" ? "download primary" : "download";
    const label = document.createElement("span");
    label.className = "dl-label";
    label.textContent = item.label;
    const meta = document.createElement("span");
    meta.className = "dl-meta";
    meta.textContent = `${item.filename} · ${formatBytes(item.blob.size)}`;
    a.append(label, meta);
    links.append(a);
  }
  els.outputs.append(links);
  els.outputs.hidden = false;
}

async function exportFiles() {
  if (isBusy() || !state.sizeOk || !hasCurrentSolution()) return;
  if (!state.previewCache) renderPreview();
  const controller = new AbortController();
  state.exporting = controller;
  clearOutputs();
  showError(els.exportError, "");
  els.exportWrap.hidden = false;
  els.cancelExportBtn.hidden = false;
  refreshButtons();
  const onProgress = (text, pct) => {
    els.exportStatus.textContent = text;
    els.exportProgress.value = pct;
  };
  try {
    const files = await renderOutputs({
      target: state.target,
      framing: state.framing,
      tiles: state.tiles,
      solved: state.solved,
      size: state.size,
      blend: state.blend,
      tint: state.tint,
      frame: state.previewCache,
      signal: controller.signal,
      onProgress,
    });
    showOutputs(files);
    onProgress("Done. Your files are ready below.", 100);
    setPreviewStatus("Your files are ready to download.");
    els.cancelExportBtn.hidden = true;
  } catch (err) {
    els.exportWrap.hidden = true;
    if (!controller.signal.aborted) {
      console.error(err);
      showError(els.exportError, `${messageOf(err)} Try a smaller size or a lower DPI, close other tabs, or use a computer.`);
    }
  } finally {
    state.exporting = null;
    refreshButtons();
  }
}

// --- Event wiring ----------------------------------------------------------
function wireDropZone(el, onDrop) {
  for (const ev of ["dragenter", "dragover"]) {
    el.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      el.classList.add("dragging");
    });
  }
  for (const ev of ["dragleave", "dragend"]) {
    el.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove("dragging");
    });
  }
  el.addEventListener("drop", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove("dragging");
    try {
      await onDrop(e);
    } catch (err) {
      console.error(err);
      showError(els.sourceError, `Couldn't read the dropped files: ${messageOf(err)}`);
    }
  });
}

function wirePicker(openers, input) {
  const open = () => {
    if (!isBusy()) input.click();
  };
  for (const el of openers) {
    el.addEventListener("click", open);
    if (el.tagName === "BUTTON") continue; // buttons already answer to the keyboard
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      open();
    });
  }
}

function wireFiles(input, onFiles) {
  input.addEventListener("change", () => {
    const items = Array.from(input.files, (file) => ({ file, path: file.webkitRelativePath || file.name }));
    input.value = "";
    if (items.length) onFiles(items);
  });
}

function wireRange(input, key, onChange) {
  input.addEventListener("input", () => {
    state[key] = Number(input.value);
    updateControlLabels();
    onChange();
  });
}

function wireUi() {
  wirePicker([els.targetBox], els.targetInput);
  wireFiles(els.targetInput, (items) => setTargetFile(items[0].file));
  wireDropZone(els.targetBox, async (e) => {
    if (isBusy()) return;
    const items = await collectDropped(collectDropTopLevel(e.dataTransfer));
    const first = items.find(isImageItem) || items[0];
    if (first) await setTargetFile(first.file);
  });

  wirePicker([els.sourceBox, els.choosePhotosBtn], els.sourceInput);
  wirePicker([els.chooseFolderBtn], els.folderInput);
  wireFiles(els.sourceInput, addFiles);
  wireFiles(els.folderInput, addFiles);
  wireDropZone(els.sourceBox, async (e) => {
    if (isBusy()) return;
    await addFiles(await collectDropped(collectDropTopLevel(e.dataTransfer)));
  });
  // A file dropped beside a drop zone would otherwise replace the page.
  for (const type of ["dragover", "drop"]) window.addEventListener(type, (e) => e.preventDefault());

  els.albumForm.addEventListener("submit", (e) => {
    e.preventDefault();
    addAlbum(els.albumLink.value);
  });
  els.demoBtn.addEventListener("click", runDemo);
  els.clearLibBtn.addEventListener("click", clearLibrary);
  els.cancelPrepBtn.addEventListener("click", () => {
    if (!state.importing) return;
    state.importing.abort();
    els.prepStatus.textContent = "Stopping…";
    refreshButtons();
  });
  els.solveBtn.addEventListener("click", () => (state.solveStopped ? scheduleSolve() : cancelSolve()));

  els.presetSelect.addEventListener("change", () => {
    state.preset = els.presetSelect.value;
    applySize();
  });
  els.orientationSelect.addEventListener("change", () => {
    state.orientation = els.orientationSelect.value;
    applySize();
  });
  for (const el of [els.customW, els.customH, els.customUnit, els.customDpi]) el.addEventListener("change", applySize);

  wireRange(els.detailRange, "detail", () => scheduleSolve(180));
  wireRange(els.blendRange, "blend", requestPreviewRender);
  wireRange(els.tintRange, "tint", requestPreviewRender);
  els.framingSelect.addEventListener("change", () => {
    state.framing = els.framingSelect.value;
    scheduleSolve();
  });
  els.fairCheck.addEventListener("change", () => {
    state.fair = els.fairCheck.checked;
    scheduleSolve();
  });
  els.showTargetBtn.addEventListener("click", () => {
    state.showTarget = !state.showTarget;
    renderPreview();
  });
  els.exportBtn.addEventListener("click", exportFiles);
  els.cancelExportBtn.addEventListener("click", () => {
    if (!state.exporting) return;
    state.exporting.abort();
    refreshButtons();
  });

  // Last resort: say so rather than leaving a page that quietly stopped.
  const crashed = () => {
    els.crash.hidden = false;
  };
  window.addEventListener("error", (e) => e.error && crashed());
  window.addEventListener("unhandledrejection", crashed);
}

// --- Boot ------------------------------------------------------------------
function fillPresets() {
  for (const group of ["Print", "Screen"]) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = group;
    for (const p of PRESETS) if (p.group === group) optgroup.append(new Option(p.label, p.id));
    els.presetSelect.append(optgroup);
  }
  els.presetSelect.append(new Option("Custom size…", "custom"));
  els.presetSelect.value = state.preset;
}

if (typeof Worker === "function" && typeof createImageBitmap === "function" && typeof AbortSignal.timeout === "function") {
  fillPresets();
  wireUi();
  applySize();
  refreshPlaceholder();
  els.unsupported.hidden = true;
} else {
  els.studio.hidden = true;
}
