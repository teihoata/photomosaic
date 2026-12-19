/**
 * Mosaic web app: everything runs locally in the browser.
 * Photos never leave the device; JPEG/ZIP decoding, tile prep, matching,
 * blending and print export all happen in this tab.
 */
import { rgb3x3ToLabVector } from "./color.js";
import {
  IMAGE_EXTS,
  makeCanvas,
  canvasToBlob,
  closeIfPossible,
  yieldToBrowser,
  decodeImage,
  drawCover,
  hammingDistance64,
  prepareTileImage,
  gradeTargetImageData,
  finishCellData,
  finishFullFrame,
} from "./imaging.js";
import { readZipFiles } from "./zip.js";
import { setJpegDpi } from "./jpeg-dpi.js";
import { makeDemoData } from "./demo.js";

// --- Print specification ---------------------------------------------------
const WIDTH_CM = 40;
const HEIGHT_CM = 50;
const DPI = 300;
const TARGET_W = Math.round((WIDTH_CM / 2.54) * DPI); // 4724
const TARGET_H = Math.round((HEIGHT_CM / 2.54) * DPI); // 5906
const TILE_PREP_PX = 200;
const DEDUPE_THRESHOLD = 5;
const PREVIEW_TARGET_WIDTH = 960;
const SOLVER_DEFAULTS = { seed: 42, minDist: 9, usageWeight: 2200, fairReuse: 4 };

const $ = (id) => document.getElementById(id);

const els = {};
for (const id of [
  "targetInput", "chooseTargetBtn", "targetBox", "targetThumb", "targetName", "targetMeta",
  "sourceInput", "folderInput", "choosePhotosBtn", "chooseFolderBtn", "demoBtn", "clearLibBtn",
  "sourceBox", "prepWrap", "prepStatus", "prepProgress", "cancelPrepBtn", "libraryStats",
  "colsRange", "colsOut", "tilesHint", "blendRange", "blendOut", "tintRange", "tintOut",
  "framingSelect", "fairCheck", "previewCanvas", "previewPlaceholder", "previewCaption",
  "previewMeta", "previewStatus", "showTargetBtn", "exportBtn", "exportWrap", "exportStatus",
  "exportProgress", "exportError", "outputs",
]) {
  els[id] = $(id);
}

const state = {
  target: null,
  targetVersion: 0,
  tiles: [],
  groupNames: [],
  groupCounts: [],
  tileVersion: 0,
  cols: 40,
  blend: 0.44,
  tint: 0.45,
  framing: "center",
  fair: true,
  solved: null,
  solveActive: false,
  solveReq: 0,
  solveTimer: 0,
  worker: null,
  solveDoneSeq: 0,
  previewCache: null,
  showTarget: false,
  prep: { running: false, cancelled: false },
  totalDupes: 0,
  totalSkipped: 0,
  busyExport: false,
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

function basename(path) {
  const p = String(path || "").replace(/\\/g, "/");
  return p.split("/").filter(Boolean).pop() || "photo.jpg";
}

function extOf(path) {
  const b = basename(path);
  const i = b.lastIndexOf(".");
  return i >= 0 ? b.slice(i + 1).toLowerCase() : "";
}

function isZipItem(item) {
  const e = extOf(item.path || item.file.name);
  return e === "zip" || (item.file.type && /zip/i.test(item.file.type));
}

function isImageItem(item) {
  const e = extOf(item.path || item.file.name);
  return IMAGE_EXTS.has(e) || (item.file.type && item.file.type.startsWith("image/"));
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function findGroupNames(items) {
  const dirs = items.map((it) => {
    const p = String(it.path || it.file.name).replace(/\\/g, "/");
    const parts = p.split("/");
    parts.pop();
    return parts.filter(Boolean);
  });
  let stripRoot = null;
  if (dirs.length > 0 && dirs.every((d) => d.length > 0)) {
    const first = dirs[0][0];
    if (dirs.every((d) => d[0] === first)) stripRoot = first;
  }
  return items.map((it, idx) => {
    let d = dirs[idx];
    if (stripRoot !== null && d[0] === stripRoot) d = d.slice(1);
    return d.length > 0 ? d[0] : "default";
  });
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

function currentSolveKey() {
  return `${state.cols}|${state.framing}|${state.fair ? 1 : 0}|${state.tileVersion}|${state.targetVersion}`;
}

function currentRows() {
  return Math.round((state.cols * HEIGHT_CM) / WIDTH_CM);
}

function ensureInt32(v) {
  return v instanceof Int32Array ? v : new Int32Array(v);
}

// --- UI status helpers -----------------------------------------------------
function showPrep(message, pct) {
  els.prepWrap.hidden = false;
  els.prepStatus.textContent = message;
  if (pct != null && Number.isFinite(pct)) {
    els.prepProgress.value = Math.max(0, Math.min(100, pct));
  }
}

function showWorkingPlaceholder(text) {
  els.previewPlaceholder.hidden = false;
  const textEl = els.previewPlaceholder.querySelector(".placeholder-text");
  if (textEl) textEl.textContent = text;
}

function hidePlaceholder() {
  els.previewPlaceholder.hidden = true;
}

function updatePlaceholderNormal() {
  if (!state.target && state.tiles.length === 0) {
    showWorkingPlaceholder("Add a portrait and some photos, or try the demo.");
    return;
  }
  if (!state.target) {
    showWorkingPlaceholder("Add the portrait to recreate.");
    return;
  }
  if (state.tiles.length === 0) {
    showWorkingPlaceholder("Add family photos — or a folder / .zip — to build the mosaic.");
    return;
  }
  hidePlaceholder();
}

function updateControlLabels() {
  els.colsOut.textContent = String(state.cols);
  const rows = currentRows();
  const total = state.cols * rows;
  const cmPerTile = WIDTH_CM / state.cols;
  els.tilesHint.textContent = `${state.cols} × ${rows} = ${total.toLocaleString("en-NZ")} tiles (${cmPerTile.toFixed(2)} cm each at print size)`;
  els.blendOut.textContent = `${Math.round(state.blend * 100)}%`;
  els.tintOut.textContent = `${Math.round(state.tint * 100)}%`;
}

function setPreviewStatus(text) {
  els.previewStatus.textContent = text;
}

function canExport() {
  return (
    !state.busyExport &&
    !state.prep.running &&
    !state.solveActive &&
    state.target &&
    state.tiles.length > 0 &&
    state.solved &&
    state.solved.key === currentSolveKey()
  );
}

function refreshButtons() {
  const busyPrep = state.prep.running;
  const busyExp = state.busyExport;
  const lock = busyPrep || busyExp;

  els.chooseTargetBtn.disabled = lock;
  els.choosePhotosBtn.disabled = lock;
  els.chooseFolderBtn.disabled = lock;
  els.demoBtn.disabled = lock;
  els.clearLibBtn.disabled = lock || state.tiles.length === 0;
  els.cancelPrepBtn.hidden = !busyPrep;
  els.cancelPrepBtn.disabled = !busyPrep || state.prep.cancelled;

  els.colsRange.disabled = lock;
  els.blendRange.disabled = lock;
  els.tintRange.disabled = lock;
  els.framingSelect.disabled = lock;
  els.fairCheck.disabled = lock;

  els.showTargetBtn.disabled =
    !state.solved || state.solved.key !== currentSolveKey() || busyExp || busyPrep;
  els.showTargetBtn.textContent = state.showTarget ? "Show mosaic" : "Show target";
  els.showTargetBtn.setAttribute("aria-pressed", state.showTarget ? "true" : "false");

  els.exportBtn.disabled = !canExport();
}

function updateLibraryStats() {
  const total = state.tiles.length;
  if (total === 0) {
    els.libraryStats.hidden = true;
    els.libraryStats.innerHTML = "";
    return;
  }
  els.libraryStats.hidden = false;
  let html = `<span class="stat-total">${total.toLocaleString("en-NZ")} unique tile${total === 1 ? "" : "s"}</span>`;
  if (state.groupNames.length > 1) {
    html += state.groupNames
      .map(
        (g, i) =>
          `<span class="chip" title="${escapeHtml(g)}">${escapeHtml(g)} <b>${state.groupCounts[i].toLocaleString("en-NZ")}</b></span>`
      )
      .join("");
  }
  const notes = [];
  if (state.totalDupes > 0)
    notes.push(`${state.totalDupes.toLocaleString("en-NZ")} duplicate${state.totalDupes === 1 ? "" : "s"} removed`);
  if (state.totalSkipped > 0)
    notes.push(`${state.totalSkipped.toLocaleString("en-NZ")} unsupported or unreadable skipped`);
  if (notes.length) html += `<span class="stat-note">${notes.join(" · ")}</span>`;
  els.libraryStats.innerHTML = html;
}

// --- Target portrait -------------------------------------------------------
function drawTargetThumb() {
  const c = els.targetThumb;
  if (!state.target) {
    c.hidden = true;
    return;
  }
  c.hidden = false;
  c.width = 96;
  c.height = 120;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 96, 120);
  ctx.fillStyle = "#efe8da";
  ctx.fillRect(0, 0, 96, 120);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  drawCover(ctx, state.target.bitmap, state.target.width, state.target.height, 0, 0, 96, 120, "center");
}

function resetTarget() {
  if (state.target && typeof state.target.close === "function") {
    try {
      state.target.close();
    } catch {
      /* ignore */
    }
  }
  state.target = null;
  state.targetVersion++;
  state.previewCache = null;
  state.showTarget = false;
  els.targetThumb.hidden = true;
  els.targetName.textContent = "Choose the portrait to recreate";
  els.targetMeta.textContent = "JPEG, PNG or WebP — dropped here or picked below";
  els.previewMeta.textContent = "";
  els.previewCaption.innerHTML = "<i>Your mosaic</i>, preview.";
  els.previewStatus.textContent = "Add a portrait and some photos to begin.";
  updatePlaceholderNormal();
  updateLibraryStats();
  refreshButtons();
}

async function setTargetFile(file) {
  if (!file) return;
  try {
    const decoded = await decodeImage(file);
    if (state.target && typeof state.target.close === "function") {
      try {
        state.target.close();
      } catch {
        /* ignore */
      }
    }
    state.target = {
      name: file.name || "portrait",
      bitmap: decoded.drawable,
      width: decoded.width,
      height: decoded.height,
      close: decoded.close,
    };
    state.targetVersion++;
    state.previewCache = null;
    state.showTarget = false;
    els.showTargetBtn.setAttribute("aria-pressed", "false");
    els.showTargetBtn.textContent = "Show target";
    els.targetName.textContent = state.target.name;
    els.targetMeta.textContent = `${decoded.width.toLocaleString("en-NZ")} × ${decoded.height.toLocaleString("en-NZ")} px · ready`;
    drawTargetThumb();
    updatePlaceholderNormal();
    if (state.tiles.length > 0) {
      showWorkingPlaceholder("Preparing preview…");
      setPreviewStatus("Preparing preview…");
      scheduleSolve(0);
    } else {
      setPreviewStatus("Now add some photos to build the mosaic.");
    }
    refreshButtons();
  } catch (err) {
    console.error(err);
    els.targetName.textContent = "Couldn't open that portrait";
    els.targetMeta.textContent = "Try a JPEG, PNG or WebP image.";
    setPreviewStatus(`Couldn't open that portrait: ${err && err.message ? err.message : err}`);
  }
}

// --- Source files, folders and ZIPs ---------------------------------------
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

async function addSources(rawItems, { alreadyBusy = false } = {}) {
  if (state.busyExport) return;
  if (state.prep.running && !alreadyBusy) return;
  if (!rawItems || rawItems.length === 0) return;
  if (!alreadyBusy) {
    state.prep.running = true;
  }
  state.prep.cancelled = false;
  refreshButtons();
  try {
    showPrep("Checking files…", 0);
    await yieldToBrowser();
    const expanded = [];
    let skipped = 0;
    for (const item of rawItems) {
      if (state.prep.cancelled) break;
      if (isZipItem(item)) {
        const p = item.path || item.file.name;
        showPrep(`Extracting ${basename(p)}…`, 0);
        await yieldToBrowser();
        try {
          const entries = await readZipFiles(await item.file.arrayBuffer(), p.replace(/\.zip$/i, ""));
          expanded.push(...entries);
        } catch (err) {
          console.warn("Could not extract zip", p, err);
          skipped++;
        }
      } else if (isImageItem(item)) {
        expanded.push(item);
      } else {
        skipped++;
      }
    }
    if (state.prep.cancelled) {
      els.prepWrap.hidden = true;
      setPreviewStatus("Photo preparation cancelled.");
      return;
    }
    if (expanded.length === 0) {
      els.prepWrap.hidden = true;
      els.libraryStats.hidden = false;
      els.libraryStats.innerHTML = `<span class="stat-note">No supported photos or ZIP archives found.</span>`;
      refreshButtons();
      return;
    }

    const groups = findGroupNames(expanded);
    const total = expanded.length;
    let cursor = 0;
    let done = 0;
    let failed = 0;
    const results = new Array(total);
    const CONCURRENCY = 4;
    const updateProgress = () => {
      const pct = total ? (done / total) * 100 : 0;
      showPrep(
        `Preparing tiles… ${done.toLocaleString("en-NZ")} / ${total.toLocaleString("en-NZ")}${
          failed ? ` · ${failed.toLocaleString("en-NZ")} unreadable` : ""
        }`,
        pct
      );
    };
    updateProgress();

    async function worker() {
      while (true) {
        if (state.prep.cancelled) return;
        const idx = cursor++;
        if (idx >= total) return;
        const item = expanded[idx];
        let decoded = null;
        try {
          decoded = await decodeImage(item.file);
          const prepared = await prepareTileImage(decoded, TILE_PREP_PX);
          prepared.group = groups[idx] || "default";
          prepared.path = item.path || item.file.name || "photo.jpg";
          prepared.name = basename(prepared.path);
          results[idx] = prepared;
        } catch (err) {
          failed++;
          results[idx] = null;
        } finally {
          if (decoded) decoded.close();
        }
        done++;
        updateProgress();
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker())
    );

    if (state.prep.cancelled) {
      for (const p of results) if (p) closeIfPossible(p.thumb);
      els.prepWrap.hidden = true;
      setPreviewStatus("Photo preparation cancelled.");
      return;
    }

    // Deduplicate near-identical burst shots against existing tiles and each other.
    const seenLo = [];
    const seenHi = [];
    for (const t of state.tiles) {
      seenLo.push(t.dhashLo);
      seenHi.push(t.dhashHi);
    }
    let dupes = 0;
    const accepted = [];
    for (const p of results) {
      if (!p) continue;
      const lo = p.dhashLo;
      const hi = p.dhashHi;
      let isDupe = false;
      for (let i = 0; i < seenLo.length; i++) {
        if (hammingDistance64({ lo, hi }, { lo: seenLo[i], hi: seenHi[i] }) <= DEDUPE_THRESHOLD) {
          isDupe = true;
          break;
        }
      }
      if (isDupe) {
        dupes++;
        closeIfPossible(p.thumb);
        p.blob = null;
        continue;
      }
      seenLo.push(lo);
      seenHi.push(hi);
      accepted.push(p);
    }

    state.tiles.push(...accepted);
    state.totalDupes += dupes;
    state.totalSkipped += failed + skipped;
    state.tileVersion++;
    recomputeGroups();
    els.prepWrap.hidden = true;
    updateLibraryStats();
    updatePlaceholderNormal();

    if (state.target && state.tiles.length > 0) {
      showWorkingPlaceholder("Preparing preview…");
      setPreviewStatus("Preparing preview…");
      scheduleSolve(0);
    } else if (state.target) {
      setPreviewStatus("Add some photos to build the preview.");
    } else {
      setPreviewStatus("Now add the portrait to recreate.");
    }
  } catch (err) {
    console.error(err);
    els.prepWrap.hidden = true;
    setPreviewStatus(`Photo preparation failed: ${err && err.message ? err.message : err}`);
  } finally {
    state.prep.running = false;
    state.prep.cancelled = false;
    refreshButtons();
  }
}

function clearLibrary() {
  if (state.prep.running || state.busyExport) return;
  cancelPendingSolve();
  for (const t of state.tiles) closeIfPossible(t.thumb);
  state.tiles = [];
  state.groupNames = [];
  state.groupCounts = [];
  state.tileVersion++;
  state.solved = null;
  state.previewCache = null;
  state.totalDupes = 0;
  state.totalSkipped = 0;
  els.libraryStats.hidden = true;
  els.libraryStats.innerHTML = "";
  els.prepWrap.hidden = true;
  els.previewMeta.textContent = "";
  els.previewCaption.innerHTML = "<i>Your mosaic</i>, preview.";
  els.previewStatus.textContent = state.target
    ? "Add some photos to build a preview."
    : "Add a portrait and some photos to begin.";
  state.showTarget = false;
  updatePlaceholderNormal();
  updateControlLabels();
  refreshButtons();
}

function clearEverything() {
  clearLibrary();
  resetTarget();
}

// --- Demo ------------------------------------------------------------------
async function runDemo() {
  if (state.prep.running || state.busyExport) return;
  if (state.target || state.tiles.length > 0) {
    const ok = window.confirm("Replace the current portrait and photos with the built-in demo?");
    if (!ok) return;
  }
  clearEverything();
  state.prep.running = true;
  state.prep.cancelled = false;
  refreshButtons();
  try {
    showPrep("Drawing demo photos… 0 / 320", 0);
    const demo = await makeDemoData((done, total) => {
      showPrep(`Drawing demo photos… ${done} / ${total}`, (done / total) * 100);
    });
    state.prep.running = false;
    refreshButtons();
    await setTargetFile(demo.targetFile);
    await addSources(demo.sourceItems);
  } catch (err) {
    console.error(err);
    state.prep.running = false;
    els.prepWrap.hidden = true;
    setPreviewStatus(`Demo failed: ${err && err.message ? err.message : err}`);
    refreshButtons();
  }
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
  if (state.worker) {
    state.worker.terminate();
    state.worker = null;
  }
}

function cancelPendingSolve() {
  clearTimeout(state.solveTimer);
  state.solveTimer = 0;
  state.solveReq++;
  terminateWorker();
  state.solveActive = false;
}

function scheduleSolve(delay = 140) {
  clearTimeout(state.solveTimer);
  if (state.worker) {
    terminateWorker();
    state.solveReq++;
  }
  if (!state.target || state.tiles.length === 0) {
    refreshButtons();
    return;
  }
  state.solveActive = false;
  setPreviewStatus("Preparing preview…");
  refreshButtons();
  state.solveTimer = setTimeout(runSolve, delay);
}

function runSolve() {
  clearTimeout(state.solveTimer);
  state.solveTimer = 0;
  if (!state.target || state.tiles.length === 0) {
    state.solveActive = false;
    updatePlaceholderNormal();
    refreshButtons();
    return;
  }
  const reqId = ++state.solveReq;
  terminateWorker();
  state.solveActive = true;
  refreshButtons();

  const cols = state.cols;
  const rows = Math.round((cols * HEIGHT_CM) / WIDTH_CM);
  const totalCells = cols * rows;
  const solveKey = currentSolveKey();

  showWorkingPlaceholder("Matching tiles…");
  setPreviewStatus(`Matching ${totalCells.toLocaleString("en-NZ")} tiles…`);

  let cellLabs;
  try {
    cellLabs = buildCellLabs(cols, rows);
  } catch (err) {
    state.solveActive = false;
    setPreviewStatus(`Couldn't prepare the portrait: ${err && err.message ? err.message : err}`);
    refreshButtons();
    return;
  }

  const tileCount = state.tiles.length;
  const labs = new Float32Array(tileCount * 27);
  const groupNames = state.groupNames.length ? state.groupNames : ["default"];
  const groupMap = new Map(groupNames.map((g, i) => [g, i]));
  const groupIdx = new Int32Array(tileCount);
  const groupCounts = new Int32Array(groupNames.length);
  for (let t = 0; t < tileCount; t++) {
    const tile = state.tiles[t];
    labs.set(tile.lab, t * 27);
    let gi = groupMap.get(tile.group);
    if (gi === undefined) gi = 0;
    groupIdx[t] = gi;
    groupCounts[gi]++;
  }

  const payload = {
    tilesCount: tileCount,
    labs,
    groupIdx,
    groupCounts,
    cellLabs,
    totalCells,
    cols,
    rows,
    options: {
      seed: SOLVER_DEFAULTS.seed,
      minDist: SOLVER_DEFAULTS.minDist,
      usageWeight: SOLVER_DEFAULTS.usageWeight,
      fair: state.fair,
      fairReuse: SOLVER_DEFAULTS.fairReuse,
      maxGroupShare: 0.28,
    },
  };

  let worker;
  try {
    worker = new Worker(new URL("./solver-worker.js", import.meta.url), { type: "module" });
  } catch (err) {
    state.solveActive = false;
    setPreviewStatus(`Couldn't start the matching worker: ${err && err.message ? err.message : err}`);
    refreshButtons();
    return;
  }
  state.worker = worker;

  worker.onmessage = (ev) => {
    if (reqId !== state.solveReq) return;
    const msg = ev.data;
    if (msg.type === "progress") {
      if (solveKey === currentSolveKey()) {
        const pct = Math.round((msg.step / msg.total) * 100);
        setPreviewStatus(`Matching ${totalCells.toLocaleString("en-NZ")} tiles… ${pct}%`);
        showWorkingPlaceholder(`Matching tiles… ${pct}%`);
      }
      return;
    }
    if (msg.type === "result") {
      worker.terminate();
      if (state.worker === worker) state.worker = null;
      state.solveActive = false;
      if (solveKey !== currentSolveKey()) {
        refreshButtons();
        return;
      }
      state.solved = {
        id: ++state.solveDoneSeq,
        key: solveKey,
        cols,
        rows,
        totalCells,
        assigned: ensureInt32(msg.assigned),
        usageCount: ensureInt32(msg.usageCount),
        groupUsage: ensureInt32(msg.groupUsage),
        targetPerGroup:
          msg.targetPerGroup instanceof Float64Array
            ? msg.targetPerGroup
            : new Float64Array(msg.targetPerGroup),
        effectiveReuse: msg.effectiveReuse,
        uniqueUsed: msg.uniqueUsed,
        maxReuse: msg.maxReuse,
      };
      state.previewCache = null;
      renderPreview();
      refreshButtons();
      return;
    }
    if (msg.type === "error") {
      worker.terminate();
      if (state.worker === worker) state.worker = null;
      state.solveActive = false;
      showWorkingPlaceholder("Couldn't build the preview");
      setPreviewStatus(`Couldn't match tiles: ${msg.message}`);
      refreshButtons();
    }
  };
  worker.onerror = (err) => {
    if (reqId !== state.solveReq) return;
    terminateWorker();
    state.solveActive = false;
    setPreviewStatus(`Matching worker failed: ${err && err.message ? err.message : "unknown error"}`);
    refreshButtons();
  };

  worker.postMessage(payload, [labs.buffer, groupIdx.buffer, groupCounts.buffer, cellLabs.buffer]);
}

// --- Preview ---------------------------------------------------------------
function requestPreviewRender() {
  if (state.previewRaf) return;
  state.previewRaf = requestAnimationFrame(() => {
    state.previewRaf = 0;
    renderPreview();
  });
}

function renderPreview() {
  if (!state.target || state.tiles.length === 0) return;
  const solved = state.solved;
  if (!solved || solved.key !== currentSolveKey() || state.solveActive) return;

  const cols = solved.cols;
  const rows = solved.rows;
  const tilePx = Math.max(6, Math.round(PREVIEW_TARGET_WIDTH / cols));
  const W = cols * tilePx;
  const H = rows * tilePx;
  const key = `${solved.id}|${state.targetVersion}|${state.framing}|${cols}|${rows}|${tilePx}`;

  let cache = state.previewCache;
  if (!cache || cache.key !== key) {
    const baseCanvas = makeCanvas(W, H);
    const bctx = baseCanvas.getContext("2d", { willReadFrequently: true });
    bctx.imageSmoothingEnabled = true;
    bctx.imageSmoothingQuality = "low";
    bctx.fillStyle = "#141414";
    bctx.fillRect(0, 0, W, H);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const tile = state.tiles[solved.assigned[r * cols + c]];
        if (!tile) continue;
        bctx.drawImage(tile.thumb, c * tilePx, r * tilePx, tilePx, tilePx);
      }
    }
    const baseClean = bctx.getImageData(0, 0, W, H);
    baseCanvas.width = 0;
    baseCanvas.height = 0;

    const tc = makeCanvas(W, H);
    const tctx = tc.getContext("2d", { willReadFrequently: true });
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = "high";
    drawCover(
      tctx,
      state.target.bitmap,
      state.target.width,
      state.target.height,
      0,
      0,
      W,
      H,
      state.framing
    );
    const gradedTargetData = tctx.getImageData(0, 0, W, H);
    gradeTargetImageData(gradedTargetData.data);
    tc.width = 0;
    tc.height = 0;

    cache = { key, W, H, cols, rows, tilePx, baseClean, gradedTargetData, solvedId: solved.id };
    state.previewCache = cache;
  }

  const display = els.previewCanvas;
  if (display.width !== W || display.height !== H) {
    display.width = W;
    display.height = H;
  }
  const dctx = display.getContext("2d", { willReadFrequently: false });
  if (state.showTarget) {
    dctx.putImageData(cache.gradedTargetData, 0, 0);
  } else {
    const out = new Uint8ClampedArray(cache.baseClean.data);
    finishFullFrame(
      out,
      cache.gradedTargetData.data,
      cache.W,
      cache.H,
      cache.cols,
      cache.rows,
      cache.tilePx,
      state.blend,
      state.tint
    );
    dctx.putImageData(new ImageData(out, W, H), 0, 0);
  }

  hidePlaceholder();
  els.previewMeta.textContent = `${solved.cols} × ${solved.rows} tiles · ${solved.totalCells.toLocaleString("en-NZ")} in all`;
  els.previewCaption.innerHTML = state.showTarget
    ? "<i>Target portrait</i>, aligned and graded."
    : "<i>Your mosaic</i>, preview.";
  setPreviewStatus(
    `${solved.uniqueUsed.toLocaleString("en-NZ")} of ${state.tiles.length.toLocaleString("en-NZ")} photos used · up to ${solved.maxReuse}× each · blend ${Math.round(state.blend * 100)}%`
  );
  refreshButtons();
}

// --- Export ----------------------------------------------------------------
function clearOutputs() {
  for (const url of state.outputUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore */
    }
  }
  state.outputUrls = [];
  els.outputs.hidden = true;
  els.outputs.innerHTML = "";
}

function showOutputs(list) {
  els.outputs.hidden = false;
  els.outputs.innerHTML = "";
  const previewItem = list.find((x) => x.kind === "preview");
  if (previewItem) {
    const fig = document.createElement("figure");
    fig.className = "output-figure";
    const img = document.createElement("img");
    img.src = previewItem.url;
    img.alt = "Rendered photomosaic preview";
    fig.appendChild(img);
    const cap = document.createElement("figcaption");
    cap.textContent = "Rendered preview";
    fig.appendChild(cap);
    els.outputs.appendChild(fig);
  }
  const listEl = document.createElement("div");
  listEl.className = "downloads";
  for (const item of list) {
    const a = document.createElement("a");
    a.href = item.url;
    a.download = item.filename;
    a.className = item.primary ? "download primary" : "download";
    const label = document.createElement("span");
    label.className = "dl-label";
    label.textContent = item.label;
    const meta = document.createElement("span");
    meta.className = "dl-meta";
    meta.textContent = `${item.filename} · ${formatBytes(item.size)}`;
    a.appendChild(label);
    a.appendChild(meta);
    listEl.appendChild(a);
    state.outputUrls.push(item.url);
  }
  els.outputs.appendChild(listEl);
}

function makeOutput(blob, filename, label, kind = "download", primary = false) {
  const url = URL.createObjectURL(blob);
  return { url, blob, filename, label, kind, primary, size: blob.size };
}

async function buildComparisonStrip(cache, cols, rows, tintSnap, report) {
  if (!cache) return null;
  const panelW = 500;
  const panelH = Math.round((panelW * HEIGHT_CM) / WIDTH_CM);
  const levels = [0.35, 0.44, 0.52, 0.6];
  const strip = makeCanvas(panelW * levels.length, panelH);
  const sctx = strip.getContext("2d");
  sctx.fillStyle = "#141414";
  sctx.fillRect(0, 0, strip.width, strip.height);
  for (let i = 0; i < levels.length; i++) {
    if (report) await report(0.72 + (i / levels.length) * 0.2, `Building blend comparison… ${i + 1}/${levels.length}`);
    const out = new Uint8ClampedArray(cache.baseClean.data);
    finishFullFrame(
      out,
      cache.gradedTargetData.data,
      cache.W,
      cache.H,
      cache.cols,
      cache.rows,
      cache.tilePx,
      levels[i],
      tintSnap
    );
    const temp = makeCanvas(cache.W, cache.H);
    temp.getContext("2d").putImageData(new ImageData(out, cache.W, cache.H), 0, 0);
    sctx.drawImage(temp, 0, 0, cache.W, cache.H, i * panelW, 0, panelW, panelH);
    temp.width = 0;
    temp.height = 0;
    await yieldToBrowser();
  }
  const blob = await canvasToBlob(strip, "image/jpeg", 0.92);
  strip.width = 0;
  strip.height = 0;
  return blob;
}

async function exportPrint() {
  if (!canExport()) return;
  const solved = state.solved;
  const blendSnap = state.blend;
  const tintSnap = state.tint;
  const framingSnap = state.framing;
  const cols = solved.cols;
  const rows = solved.rows;
  const assigned = solved.assigned;

  state.busyExport = true;
  clearOutputs();
  els.exportError.hidden = true;
  els.exportError.textContent = "";
  els.exportWrap.hidden = false;
  refreshButtons();
  const started = performance.now();

  const setProgress = (text, pct) => {
    els.exportStatus.textContent = text;
    if (pct != null && Number.isFinite(pct)) {
      els.exportProgress.value = Math.max(0, Math.min(100, pct));
    }
  };

  try {
    setProgress("Aligning the portrait…", 2);
    await yieldToBrowser();

    if (!state.previewCache || state.previewCache.solvedId !== solved.id) {
      // Preview cache is only used for the optional comparison strip, but
      // make sure it exists for the current solved result.
      state.solved = solved;
      renderPreview();
    }
    const previewCache = state.previewCache ? { ...state.previewCache } : null;

    const tileRenderPx = Math.round(TARGET_W / cols);
    const mosaicW = cols * tileRenderPx;
    const mosaicH = rows * tileRenderPx;

    const targetCanvas = makeCanvas(mosaicW, mosaicH);
    const tctx = targetCanvas.getContext("2d", { willReadFrequently: true });
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = "high";
    drawCover(
      tctx,
      state.target.bitmap,
      state.target.width,
      state.target.height,
      0,
      0,
      mosaicW,
      mosaicH,
      framingSnap
    );

    const mosaicCanvas = makeCanvas(mosaicW, mosaicH);
    const mctx = mosaicCanvas.getContext("2d", { willReadFrequently: true });
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = "high";
    mctx.fillStyle = "#141414";
    mctx.fillRect(0, 0, mosaicW, mosaicH);

    // Draw each row of tiles, decoding tiles at the exact print tile size and
    // keeping a bounded LRU cache so reused photos are not decoded repeatedly.
    const CACHE_MAX = 320;
    const cache = new Map();
    const decodeTile = async (tile) => {
      try {
        return await createImageBitmap(tile.blob, {
          resizeWidth: tileRenderPx,
          resizeHeight: tileRenderPx,
          resizeQuality: "high",
        });
      } catch {
        return await createImageBitmap(tile.blob);
      }
    };
    const cacheGet = (idx) => {
      const bmp = cache.get(idx);
      if (bmp) {
        cache.delete(idx);
        cache.set(idx, bmp);
        return bmp;
      }
      return null;
    };
    const cachePut = (idx, bmp) => {
      cache.set(idx, bmp);
      while (cache.size > CACHE_MAX) {
        const first = cache.entries().next().value;
        cache.delete(first[0]);
        closeIfPossible(first[1]);
      }
    };

    for (let r = 0; r < rows; r++) {
      const missing = new Set();
      for (let c = 0; c < cols; c++) {
        const idx = assigned[r * cols + c];
        if (!cache.has(idx)) missing.add(idx);
      }
      if (missing.size > 0) {
        const decoded = await Promise.all(
          Array.from(missing, async (idx) => [idx, await decodeTile(state.tiles[idx])])
        );
        for (const [idx, bmp] of decoded) cachePut(idx, bmp);
      }
      const y = r * tileRenderPx;
      for (let c = 0; c < cols; c++) {
        const idx = assigned[r * cols + c];
        const bmp = cacheGet(idx);
        mctx.drawImage(bmp, c * tileRenderPx, y, tileRenderPx, tileRenderPx);
      }
      setProgress(`Drawing ${rows * cols > 0 ? "tiles" : ""}… row ${r + 1} / ${rows}`, 4 + ((r + 1) / rows) * 36);
      if (r % 2 === 0) await yieldToBrowser();
    }
    for (const bmp of cache.values()) closeIfPossible(bmp);
    cache.clear();

    // Per-cell colour tint and portrait blend: memory-friendly because each
    // cell is read/processed/written as a small ImageData block.
    for (let r = 0; r < rows; r++) {
      const y = r * tileRenderPx;
      for (let c = 0; c < cols; c++) {
        const x = c * tileRenderPx;
        const tData = tctx.getImageData(x, y, tileRenderPx, tileRenderPx);
        const mData = mctx.getImageData(x, y, tileRenderPx, tileRenderPx);
        finishCellData(tData.data, mData.data, tileRenderPx * tileRenderPx, blendSnap, tintSnap);
        mctx.putImageData(mData, x, y);
      }
      setProgress(`Calibrating and blending… row ${r + 1} / ${rows}`, 40 + ((r + 1) / rows) * 30);
      if (r % 2 === 0) await yieldToBrowser();
    }

    // Release the full-size target canvas before encoding the print file.
    targetCanvas.width = 0;
    targetCanvas.height = 0;

    const results = [];

    setProgress("Encoding print-ready JPEG (this can take a few seconds)…", 74);
    await yieldToBrowser();
    const printCanvas = makeCanvas(TARGET_W, TARGET_H);
    const pctx = printCanvas.getContext("2d");
    pctx.imageSmoothingEnabled = true;
    pctx.imageSmoothingQuality = "high";
    pctx.drawImage(mosaicCanvas, 0, 0, mosaicW, mosaicH, 0, 0, TARGET_W, TARGET_H);
    const rawPrintBlob = await canvasToBlob(printCanvas, "image/jpeg", 0.97);
    printCanvas.width = 0;
    printCanvas.height = 0;
    const printBlob = await setJpegDpi(rawPrintBlob, DPI);
    results.push(
      makeOutput(
        printBlob,
        `mosaic_${WIDTH_CM}x${HEIGHT_CM}cm_${DPI}dpi.jpg`,
        `Print-ready JPEG · ${TARGET_W} × ${TARGET_H} px · ${DPI} DPI`,
        "print",
        true
      )
    );

    setProgress("Encoding web preview and 1:1 close-up…", 84);
    await yieldToBrowser();
    const previewH = 1400;
    const previewW = Math.round((previewH * WIDTH_CM) / HEIGHT_CM);
    const prevCanvas = makeCanvas(previewW, previewH);
    const prevCtx = prevCanvas.getContext("2d");
    prevCtx.imageSmoothingEnabled = true;
    prevCtx.imageSmoothingQuality = "high";
    prevCtx.drawImage(mosaicCanvas, 0, 0, mosaicW, mosaicH, 0, 0, previewW, previewH);
    const previewBlob = await canvasToBlob(prevCanvas, "image/jpeg", 0.92);
    prevCanvas.width = 0;
    prevCanvas.height = 0;
    results.push(
      makeOutput(previewBlob, "preview_web.jpg", "Web preview · 1120 × 1400 px", "preview", false)
    );

    const cropSize = Math.min(mosaicW, mosaicH, tileRenderPx * 8);
    const cropLeft = Math.max(0, Math.floor((mosaicW - cropSize) / 2));
    const cropTop = Math.max(0, Math.floor((mosaicH - cropSize) * 0.35));
    const closeCanvas = makeCanvas(cropSize, cropSize);
    const closeCtx = closeCanvas.getContext("2d");
    closeCtx.imageSmoothingEnabled = true;
    closeCtx.imageSmoothingQuality = "high";
    closeCtx.drawImage(mosaicCanvas, cropLeft, cropTop, cropSize, cropSize, 0, 0, cropSize, cropSize);
    const closeBlob = await canvasToBlob(closeCanvas, "image/jpeg", 0.95);
    closeCanvas.width = 0;
    closeCanvas.height = 0;
    results.push(
      makeOutput(closeBlob, "closeup_1to1.jpg", `1:1 close-up · ${cropSize} × ${cropSize} px`, "closeup", false)
    );

    // Blend comparison strip built from the preview-resolution clean base.
    const stripBlob = await buildComparisonStrip(
      previewCache && previewCache.cols === cols && previewCache.rows === rows ? previewCache : null,
      cols,
      rows,
      tintSnap,
      async (pct, text) => {
        setProgress(text, pct * 100);
        await yieldToBrowser();
      }
    );
    if (stripBlob) {
      results.push(
        makeOutput(
          stripBlob,
          "blend_comparison_35_44_52_60.jpg",
          "Portrait blend comparison · 35% | 44% | 52% | 60%",
          "strip",
          false
        )
      );
    }

    mosaicCanvas.width = 0;
    mosaicCanvas.height = 0;

    showOutputs(results);
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    setProgress(`Done in ${secs}s — your files are ready below.`, 100);
  } catch (err) {
    console.error(err);
    els.exportWrap.hidden = true;
    els.exportError.hidden = false;
    els.exportError.textContent =
      `Export failed: ${err && err.message ? err.message : err}. ` +
      "If the browser ran out of memory, close other tabs, choose fewer tiles per row, or use a desktop browser.";
  } finally {
    state.busyExport = false;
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
      setPreviewStatus(`Couldn't read the dropped files: ${err && err.message ? err.message : err}`);
    }
  });
}

function wireUi() {
  // Target
  els.chooseTargetBtn.addEventListener("click", () => {
    if (!state.busyExport && !state.prep.running) els.targetInput.click();
  });
  els.targetInput.addEventListener("change", async () => {
    const f = els.targetInput.files && els.targetInput.files[0];
    els.targetInput.value = "";
    if (f) await setTargetFile(f);
  });
  els.targetBox.addEventListener("click", () => {
    if (!state.busyExport && !state.prep.running) els.targetInput.click();
  });
  els.targetBox.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!state.busyExport && !state.prep.running) els.targetInput.click();
    }
  });
  wireDropZone(els.targetBox, async (e) => {
    if (state.prep.running || state.busyExport) return;
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      await setTargetFile(files[0]);
      return;
    }
    const top = collectDropTopLevel(e.dataTransfer);
    const collected = await collectDropped(top);
    const first = collected.find(isImageItem) || collected[0];
    if (first) await setTargetFile(first.file);
  });

  // Sources
  els.choosePhotosBtn.addEventListener("click", () => {
    if (!state.busyExport && !state.prep.running) els.sourceInput.click();
  });
  els.sourceInput.addEventListener("change", async () => {
    const files = els.sourceInput.files;
    if (files && files.length) {
      const items = Array.from(files).map((file) => ({
        file,
        path: file.webkitRelativePath || file.name,
      }));
      els.sourceInput.value = "";
      await addSources(items);
    }
  });
  els.chooseFolderBtn.addEventListener("click", () => {
    if (!state.busyExport && !state.prep.running) els.folderInput.click();
  });
  els.folderInput.addEventListener("change", async () => {
    const files = els.folderInput.files;
    if (files && files.length) {
      const items = Array.from(files).map((file) => ({
        file,
        path: file.webkitRelativePath || file.name,
      }));
      els.folderInput.value = "";
      await addSources(items);
    }
  });
  els.sourceBox.addEventListener("click", () => {
    if (!state.busyExport && !state.prep.running) els.sourceInput.click();
  });
  els.sourceBox.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!state.busyExport && !state.prep.running) els.sourceInput.click();
    }
  });
  wireDropZone(els.sourceBox, async (e) => {
    if (state.prep.running || state.busyExport) return;
    const top = collectDropTopLevel(e.dataTransfer);
    const collected = await collectDropped(top);
    if (collected.length) await addSources(collected);
  });
  els.demoBtn.addEventListener("click", runDemo);
  els.clearLibBtn.addEventListener("click", clearLibrary);
  els.cancelPrepBtn.addEventListener("click", () => {
    if (state.prep.running) {
      state.prep.cancelled = true;
      els.cancelPrepBtn.disabled = true;
      els.prepStatus.textContent = "Cancelling…";
    }
  });

  // Tuning controls
  els.colsRange.addEventListener("input", () => {
    state.cols = Math.max(8, Number(els.colsRange.value) || 40);
    updateControlLabels();
    if (state.target && state.tiles.length > 0) {
      scheduleSolve(180);
    } else {
      refreshButtons();
    }
  });
  els.blendRange.addEventListener("input", () => {
    state.blend = Math.min(0.85, Math.max(0, Number(els.blendRange.value) || 0));
    updateControlLabels();
    if (state.solved && state.solved.key === currentSolveKey() && !state.solveActive) {
      requestPreviewRender();
    }
  });
  els.tintRange.addEventListener("input", () => {
    state.tint = Math.min(0.8, Math.max(0, Number(els.tintRange.value) || 0));
    updateControlLabels();
    if (state.solved && state.solved.key === currentSolveKey() && !state.solveActive) {
      requestPreviewRender();
    }
  });
  els.framingSelect.addEventListener("change", () => {
    state.framing = els.framingSelect.value;
    if (state.target && state.tiles.length > 0) {
      showWorkingPlaceholder("Preparing preview…");
      scheduleSolve(100);
    }
  });
  els.fairCheck.addEventListener("change", () => {
    state.fair = els.fairCheck.checked;
    if (state.target && state.tiles.length > 0) {
      showWorkingPlaceholder("Preparing preview…");
      scheduleSolve(100);
    }
  });

  // Preview toggle
  els.showTargetBtn.addEventListener("click", () => {
    if (!state.solved || state.solved.key !== currentSolveKey()) return;
    state.showTarget = !state.showTarget;
    renderPreview();
  });

  // Export
  els.exportBtn.addEventListener("click", exportPrint);
}

// --- Boot ------------------------------------------------------------------
function boot() {
  updateControlLabels();
  wireUi();
  updatePlaceholderNormal();
  setPreviewStatus("Add a portrait and some photos to begin.");
  refreshButtons();
}

boot();
