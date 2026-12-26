/**
 * Mosaic web app. Decoding, tile prep, matching, blending and export all run in
 * this tab, and files from this device never leave it. Only the optional Google
 * Photos album import uses the network (see album.js).
 */
import { announcer, keepFocus } from "./a11y.js";
import { SIG_LENGTH, SIG_SIDE, cellSignatures } from "./signature.js";
import { PROBE, detectFaces, facesInCrop, scoreDetail } from "./detail-map.js";
import {
  FOCUS_MODES, allowedSizes, evenTiling, hitTile, mixedTiling, sizeCounts, stepTile, tileRect, tilesIn, usualCell, nearestShown,
} from "./tiling.js";
import {
  makeCanvas, canvasToBlob, closeIfPossible, yieldToBrowser, decodeImage, drawCover,
  prepareTileImage, makeThumb, tileSignature, gradeTargetImageData, finishCellData, finishFullFrame,
} from "./imaging.js";
import { readZipEntries } from "./zip.js";
import { makeDemoData, makeDemoPortrait } from "./demo.js";
import { createBuildStudio } from "./build-ui.js";
import {
  DECODE_PIXELS, DECODE_PIXELS_TOUCH, DEFAULT_GROUP, basename, createBudget, dedupeTiles, findGroupNames,
  imagePixels, isHeic, isImageItem, isZipItem, runPool, timeLeft, unopenedNote,
} from "./library.js";
import {
  PRESETS, DEFAULT_PRESET, PHONE_CANVAS_PIXELS, atDpi, fitDpi, gridFor, hasOrientation, resolveSize,
} from "./print-size.js";
import { AlbumError, MAX_ALBUM_PHOTOS, createAlbumClient, extractAlbumLink, resolveApiBase } from "./album.js";
import { CanvasTooLargeError, renderOutputs } from "./export.js";
import { exportKey, outputsAreStale } from "./outputs.js";
import { FIT, clampView, maxScale, panBy, reveal, visibleCells, zoomAt } from "./viewer.js";
import { attachGestures } from "./gestures.js";
import { CENTRED, clampCrop, cropRect, dragCrop, zoomCrop } from "./crop.js";
import { nextBestTile } from "./match.js";
import { DEFAULT_BORDER_MM, MONO_FONT, drawCaption, pageLayout, whenFontReady } from "./layout.js";
import { BUDGET, createProjectStore, serialise, tileKey } from "./project-store.js";
import { createRevealDialog } from "./reveal-ui.js";
import { createExploreDialog } from "./explore-ui.js";
import { createGiftDialog } from "./gift-ui.js";
import {
  FONTS, SHAPE_DEFAULTS, boundsOf, loadFont, makeLook, planShape, shapeCellLabs, shapeName, shapePolys, tilePlan,
} from "./shape.js";
import { paintShape } from "./shape-paint.js";
import { exploreTitle } from "./explore-pack.js";
import { artPdf, guidePdf, keyPdf, pdfNames, printDimensions } from "./print-pdf.js";
import { FRAME_COLOURS, SCALE_GUIDES, drawWall, drawWallPiece } from "./wall.js";
import {
  LAYOUTS, PANEL_SIZES, WALL_DEFAULTS, checkWall, cmText, detailRange, photosNeeded, planWall, printedTiles, sharpDetail, wallSize,
} from "./wall-piece.js";
import { renderWall } from "./wall-export.js";

const TILE_PREP_PX = 200;
const PREVIEW_TARGET_WIDTH = 960;
const FEW_PHOTOS = 100;
const ONE_FRAME_DETAIL = { min: 16, max: 72 };
const SOLVER_DEFAULTS = { seed: 42, minDist: 9, usageWeight: 2200, fairReuse: 4 };
const MAX_FAVOURITES = 8;
const FAVOURITES_PAGE = 40;
/** Stands in for the main photo in a save of a shape mosaic made without one. */
const NO_PHOTO = "shape-none";

const els = {};
for (const el of document.querySelectorAll("[id]")) els[el.id] = el;
let announce = () => {};

const state = {
  target: null, // what the tiles are matched and finished against: see syncTarget()
  photo: null, // the person's own main photo
  shapeOn: false,
  shape: { ...SHAPE_DEFAULTS },
  polys: null, // the shape's outlines, in their own units
  polysKey: "",
  favourites: [], // tiles, best spot first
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
  wallOn: false, // a wall piece: several frames, see wall-piece.js
  wallChoice: { ...WALL_DEFAULTS },
  wall: null, // the plan, while a wall piece is on screen
  wallDetail: null, // tiles along its short side, or null for our own pick
  detail: 40,
  focus: "balanced", // which tile sizes go where, see tiling.js
  blend: 0.44,
  tint: 0.45,
  crop: CENTRED,
  borderStyle: "none",
  borderMm: DEFAULT_BORDER_MM,
  caption: "",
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
  printJob: null, // what the Print-shop PDF is made from: the export on screen
  pdfUrls: [],
  outputsKey: null, // exportKey() of the files, or the lower-DPI offer, on screen
  fittedDpi: null,
  previewRaf: 0,
  targetRaf: 0,
  cropMoved: false,
  view: FIT,
  pins: new Map(), // cell -> { tile, tried } for "Use a different photo here"
  pinsKey: "",
  cursor: -1, // tile picked with the keyboard or shown in the card
  cardCell: -1,
  album: null, // {link, title} of the last album loaded
};

/** "Build it" patterns: see build-ui.js. Made in wireBuild(). */
let build = null;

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

// Captions and labels drawn on canvases wait for their typeface.
let captionReady = false;
const fontsReady = Promise.all([whenFontReady(), whenFontReady(MONO_FONT)]).then(() => {
  captionReady = true;
  redrawCaption();
});
// One that arrives after we stopped waiting still gets drawn.
document.fonts?.addEventListener("loadingdone", () => captionReady && redrawCaption());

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

// --- Shape -----------------------------------------------------------------
const showsPhoto = () => Boolean(state.shapeOn && state.shape.photo && state.photo);
/** A plain shape has no picture to blend or tint towards. */
const blendNow = () => (state.shapeOn && !showsPhoto() ? 0 : state.blend);
const tintNow = () => (state.shapeOn && !showsPhoto() ? 0 : state.tint);
const geometryOf = ({ kind, text, figure, font }) => (kind === "text" ? `text|${text}|${font}` : `figure|${figure}`);
/** Everything about the shape that changes which tiles there are. */
const shapeSolveKey = () =>
  state.shapeOn ? [state.polysKey, state.shape.outside === "ghost", showsPhoto(), ...state.favourites.map(tileKey)].join("|") : "";
/** Everything about the shape that changes the files. */
const shapeFileKey = () => (state.shapeOn ? JSON.stringify([state.polysKey, state.shape, state.favourites.map(tileKey)]) : "");

let lookCache = null;
/** The shape placed on the mosaic as it is now sized and coloured, or null. */
function lookNow() {
  if (!state.shapeOn || !state.polys) return null;
  const aspect = printAspect();
  const { mode, outside, tint, from, to, soft } = state.shape;
  const key = [state.polysKey, aspect, mode, outside, tint, from, to, soft].join("|");
  if (lookCache?.key !== key) lookCache = { key, look: makeLook(state.shape, state.polys, aspect) };
  return lookCache.look;
}

/** The shape's own proportions, so "match my photo" can match the shape instead. */
function shapeBox() {
  if (!state.polys) return null;
  const box = boundsOf(state.polys);
  return { width: box.w, height: box.h };
}

let flat = null;
/** A plain picture to stand where the main photo would. */
function flatPicture() {
  if (!flat) {
    const canvas = makeCanvas(64, 64);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#7a685e";
    ctx.fillRect(0, 0, 64, 64);
    flat = { bitmap: canvas, width: 64, height: 64, faces: [], close() {} };
  }
  flat.name = shapeName(state.shape);
  return flat;
}

/** Point state.target at whatever the mosaic is now made to look like. */
function syncTarget() {
  const next = !state.shapeOn ? state.photo : showsPhoto() ? state.photo : state.polys ? flatPicture() : null;
  if (next === flat && flat) flatPicture(); // keeps its name current
  if (next === state.target) return;
  state.target = next;
  state.targetVersion++;
  state.previewCache = null;
  state.showTarget = false;
  state.crop = CENTRED;
  state.cropMoved = false;
}

let shapeRequest = 0;
/** Read the shape choices and draw it. Keeps the last good shape while one can't be drawn. */
async function updateShape() {
  const request = ++shapeRequest;
  const choice = { ...state.shape };
  try {
    const font = state.shapeOn && choice.kind === "text" ? await loadFont(choice.font) : null;
    if (request !== shapeRequest) return;
    if (state.shapeOn) {
      const key = geometryOf(choice);
      if (key !== state.polysKey) {
        state.polys = shapePolys(choice, font);
        state.polysKey = key;
      }
    }
    showError(els.shapeError, "");
  } catch (err) {
    if (request !== shapeRequest) return;
    showError(els.shapeError, messageOf(err));
  }
  syncTarget();
  applySize();
  drawPeek();
  // The outlines are already new here, so compare with what was matched, not with a moment ago.
  const key = currentSolveKey();
  if (state.solved?.key !== key && !(state.solveActive && state.solvingKey === key)) scheduleSolve();
  showOutline();
}

/** On a narrow screen the preview is further down, so the shape also shows beside the choices. */
function drawPeek() {
  if (!state.shapeOn || !state.polys) return;
  const canvas = els.shapePeek;
  const { width: W, height: H } = canvas;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#7a685e";
  ctx.fillRect(0, 0, W, H);
  const image = ctx.getImageData(0, 0, W, H);
  paintShape(image.data, makeLook(state.shape, state.polys, W / H), 0, 0, W, H, W, H);
  ctx.putImageData(image, 0, 0);
  canvas.setAttribute("aria-label", `Your shape: ${shapeName(state.shape)}`);
}

/** With nothing matched yet, the preview shows the shape itself. */
function showOutline() {
  if (!state.shapeOn || !state.target || hasCurrentSolution()) return;
  renderTarget();
  if (state.tiles.length) showPlaceholder("Matching photos…", { pct: 0, action: "Cancel" });
}

function fillShapeFields() {
  const { shape } = state;
  els["start-shape"].checked = state.shapeOn;
  els["start-portrait"].checked = !state.shapeOn;
  els[`shape-${shape.kind}`].checked = true;
  els.shapeText.value = shape.text;
  els.shapeFont.value = shape.font;
  els[`figure-${shape.figure}`].checked = true;
  els[`mode-${shape.mode}`].checked = true;
  els.tintColour.value = shape.tint;
  els.fromColour.value = shape.from;
  els.toColour.value = shape.to;
  els.outsideSelect.value = shape.outside;
  els.softColour.value = shape.soft;
  els.shapePhoto.checked = shape.photo;
  showShapeFields();
}

function showShapeFields() {
  const { shape, shapeOn } = state;
  // Build it always works from the main photo, so the shape choices step aside.
  const building = Boolean(build?.on);
  els["step1-h"].textContent = shapeOn && !building ? "Choose your shape" : "Choose your main photo";
  els.startChoice.hidden = building;
  els.lookFields.hidden = !shapeOn;
  els.shapeFields.hidden = !shapeOn || building;
  els.shapeTextFields.hidden = shape.kind !== "text";
  els.shapeFigureFields.hidden = shape.kind !== "figure";
  els.targetBox.hidden = shapeOn && !shape.photo && !building;
  els.focusCtrl.hidden = shapeOn;
  els.blendCtrl.hidden = els.tintCtrl.hidden = shapeOn && !showsPhoto();
  els.tintColourField.hidden = shape.mode !== "tint";
  els.gradientFields.hidden = shape.mode !== "gradient";
  els.softColourField.hidden = shape.outside !== "soft";
  els.orientationSelect.options[0].textContent = shapeOn ? "Match my shape" : "Match my photo";
  els.favBox.hidden = !shapeOn || !state.tiles.length;
}

/** A choice that only changes how it is painted: no new matching. */
function repaint() {
  showShapeFields();
  drawPeek();
  invalidateOutputs();
  dropZoomCaches();
  if (hasCurrentSolution()) renderPreview();
  else showOutline();
  refreshButtons();
}

function setShape(changes) {
  const before = currentSolveKey();
  const ghost = state.shape.outside === "ghost";
  Object.assign(state.shape, changes);
  showShapeFields();
  if ("kind" in changes || "text" in changes || "figure" in changes || "font" in changes || "photo" in changes) return updateShape();
  if ((state.shape.outside === "ghost") === ghost) return repaint();
  invalidateOutputs();
  applySize(before);
}

function setShapeOn(on) {
  if (state.shapeOn === on) return;
  stopSolve();
  state.shapeOn = on;
  state.view = FIT;
  state.cursor = -1;
  state.pins.clear();
  els.previewMeta.textContent = "";
  showShapeFields();
  return updateShape().then(() => {
    refreshPlaceholder();
    updateLibraryStats();
    scheduleSolve();
  });
}

const EXAMPLES = {
  fifty: { kind: "text", text: "50", font: "anton", mode: "gradient", outside: "white" },
  mum: { kind: "text", text: "MUM", font: "poppins", mode: "tint", outside: "soft" },
  heart: { kind: "figure", figure: "heart", mode: "natural", outside: "ghost" },
};

async function useExample(id) {
  if (isBusy()) return;
  if (build.on) setBuildOn(false);
  Object.assign(state.shape, SHAPE_DEFAULTS, EXAMPLES[id], { photo: false });
  fillShapeFields();
  if (state.shapeOn) await updateShape();
  else await setShapeOn(true);
  fillShapeFields();
  els.step1.scrollIntoView({ block: "start" });
}

// --- Favourites ------------------------------------------------------------
let favouritesShown = FAVOURITES_PAGE;

function updateFavourites() {
  els.favBox.hidden = !state.shapeOn || !state.tiles.length;
  els.favCount.textContent = state.favourites.length ? `(${state.favourites.length} of ${MAX_FAVOURITES})` : "(optional)";
  if (els.favBox.hidden || !els.favBox.open) return els.favGrid.replaceChildren();
  const list = state.tiles.slice(0, favouritesShown);
  els.favGrid.replaceChildren(
    ...list.map((tile, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.n = i;
      button.setAttribute("aria-pressed", String(state.favourites.includes(tile)));
      button.setAttribute("aria-label", `${tileTitle(tile)}: favourite`);
      const canvas = makeCanvas(64, 64);
      canvas.getContext("2d").drawImage(tile.thumb, 0, 0, 64, 64);
      button.append(canvas);
      return button;
    })
  );
  els.favMore.hidden = state.tiles.length <= favouritesShown;
}

/** Redrawing the grid must not lose the keyboard's place in it. */
function refreshFavourites() {
  const at = document.activeElement?.closest?.("#favGrid button")?.dataset.n;
  updateFavourites();
  if (at !== undefined) els.favGrid.children[at]?.focus({ preventScroll: true });
}

function toggleFavourite(tile) {
  if (isBusy() || !tile) return;
  const before = currentSolveKey();
  const at = state.favourites.indexOf(tile);
  if (at >= 0) state.favourites.splice(at, 1);
  else if (state.favourites.length < MAX_FAVOURITES) state.favourites.push(tile);
  else return;
  refreshFavourites();
  invalidateOutputs();
  if (before !== currentSolveKey()) scheduleSolve(400);
}

function wireShape() {
  for (const { id, label } of FONTS) els.shapeFont.append(new Option(label, id));
  for (const on of [false, true]) els[on ? "start-shape" : "start-portrait"].addEventListener("change", () => setShapeOn(on));
  for (const kind of ["text", "figure"]) els[`shape-${kind}`].addEventListener("change", () => setShape({ kind }));
  let typing = 0;
  els.shapeText.addEventListener("input", () => {
    clearTimeout(typing);
    typing = setTimeout(() => setShape({ text: els.shapeText.value }), 250);
  });
  els.shapeFont.addEventListener("change", () => setShape({ font: els.shapeFont.value }));
  for (const radio of document.querySelectorAll('input[name="figure"]')) radio.addEventListener("change", () => setShape({ figure: radio.value }));
  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.addEventListener("change", () => setShape({ mode: radio.value }));
  for (const [id, key] of [["tintColour", "tint"], ["fromColour", "from"], ["toColour", "to"], ["softColour", "soft"]]) {
    els[id].addEventListener("input", () => setShape({ [key]: els[id].value }));
  }
  els.outsideSelect.addEventListener("change", () => setShape({ outside: els.outsideSelect.value }));
  els.shapePhoto.addEventListener("change", () => setShape({ photo: els.shapePhoto.checked }));
  for (const id of Object.keys(EXAMPLES)) els[`example-${id}`].addEventListener("click", () => useExample(id));
  els.favBox.addEventListener("toggle", updateFavourites);
  els.favGrid.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (button) toggleFavourite(state.tiles[button.dataset.n]);
  });
  els.favMore.addEventListener("click", () => {
    const first = favouritesShown;
    favouritesShown += FAVOURITES_PAGE;
    updateFavourites();
    if (els.favMore.hidden) els.favGrid.children[first]?.focus();
  });
  els.favTileBtn.addEventListener("click", () => {
    const tile = state.tiles[state.solved.assigned[state.cardCell]];
    els.tileCard.close();
    toggleFavourite(tile);
  });
}

/** A white border belongs to one print, so a wall piece has none. */
const border = () => ({ style: state.wall ? "none" : state.borderStyle, borderMm: state.borderMm });
const captionText = () => (!state.wall && state.borderStyle === "caption" ? state.caption.trim() : "");
const layout = () => pageLayout(state.size, border());

/** The mosaic's own size: the page, or what is left inside the border. */
function mosaicSize() {
  const { inner } = layout();
  return { widthPx: inner.w, heightPx: inner.h };
}

/** Tiles along the short side. A wall piece keeps its own number, so one frame's stays as it was. */
function detailNow() {
  if (!state.wall) return state.detail;
  const { min, max } = detailRange(state.wall);
  return Math.min(max, Math.max(min, state.wallDetail ?? sharpDetail(state.wall)));
}

function grid() {
  return gridFor(mosaicSize(), detailNow());
}

function currentSolveKey() {
  const { widthPx, heightPx } = mosaicSize();
  return [detailNow(), state.focus, widthPx, heightPx, ...cropKey(), state.fair ? 1 : 0, state.tileVersion, state.targetVersion, shapeSolveKey()].join("|");
}

function cropKey() {
  const { cx, cy, zoom } = state.crop;
  return [cx, cy, zoom];
}

/** The mosaic's width over height. Preview, matching and export all crop to this one shape. */
const printAspect = () => {
  const { widthPx, heightPx } = mosaicSize();
  return widthPx / heightPx;
};

/** The chosen crop of the main photo, stretched over a destination rectangle. */
function drawTarget(ctx, dx, dy, dw, dh) {
  const { bitmap, width, height } = state.target;
  const r = cropRect(width, height, printAspect(), state.crop);
  ctx.drawImage(bitmap, r.x, r.y, r.w, r.h, dx, dy, dw, dh);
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
  if (els.previewStatus.textContent !== text) els.previewStatus.textContent = text;
}

function showPrep(message, pct = null) {
  if (els.prepWrap.hidden) announce(message); // once, not on every photo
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
  if (state.shapeOn) return state.tiles.length ? "Choose a shape above." : "Add the photos that will fill your shape, or try the demo.";
  if (!state.target && state.tiles.length === 0) return "Choose your main photo to begin, or try the demo.";
  if (!state.target) return "Now choose your main photo.";
  return "Now add the photos that will become the tiles.";
}

function refreshPlaceholder() {
  if (state.target && state.tiles.length > 0) return;
  if (state.shapeOn && state.target) {
    renderTarget();
    setPreviewStatus(nextStepText());
    return;
  }
  showPlaceholder(nextStepText());
  setPreviewStatus("");
}

function refreshButtons() {
  const busy = isBusy();
  for (const el of document.querySelectorAll("[data-lock]")) el.disabled = busy;
  els.clearLibBtn.disabled = busy || state.tiles.length === 0;
  els.cancelPrepBtn.disabled = !state.importing || state.importing.signal.aborted;
  els.cancelExportBtn.disabled = !state.exporting || state.exporting.signal.aborted;
  els.showTargetBtn.disabled = busy || !state.target;
  els.showTargetBtn.hidden = state.shapeOn && !showsPhoto();
  els.showTargetBtn.textContent = state.showTarget ? "Show mosaic" : "Show original";
  const grab = state.showTarget || state.view.scale > 1;
  els.viewTools.hidden = state.showTarget ? !state.target : !hasCurrentSolution();
  els.viewHint.textContent = state.showTarget
    ? "Drag and zoom your photo to place it in the frame."
    : state.shapeOn && !showsPhoto()
      ? "Zoom in and tap a tile to see its photo."
      : "Zoom in and tap a tile to see its photo. To move your main photo, choose Show original.";
  els.previewCanvas.style.touchAction = grab ? "none" : "pan-y";
  els.previewCanvas.classList.toggle("zoomed", grab);
  const zoom = state.showTarget ? state.crop.zoom : state.view.scale;
  els.zoomOutBtn.disabled = isBusy() || zoom <= 1;
  els.zoomInBtn.disabled = isBusy();
  els.zoomFitBtn.hidden = state.showTarget;
  els.zoomFitBtn.disabled = zoom <= 1;
  els.cropResetBtn.hidden = !state.showTarget;
  els.cropResetBtn.disabled = isBusy() || (state.crop.cx === 0.5 && state.crop.cy === 0.5 && state.crop.zoom === 1);
  els.exportBtn.disabled = busy || !state.sizeOk || !hasCurrentSolution();
  els.revealBtn.disabled = els.exportBtn.disabled;
  els.wallBtn.disabled = els.exportBtn.disabled;
  els.exploreBtn.disabled = els.exportBtn.disabled;
  els.giftBtn.disabled = els.exportBtn.disabled;
  els.exportBtn.textContent = state.wallOn ? "Make my wall piece" : "Make my mosaic";
  els.wallBtn.textContent = state.wallOn ? "See it on a wall" : "See it framed on a wall";
  els.exportHint.hidden = !els.exportBtn.disabled || busy;
  els.exportHint.textContent = !state.sizeOk
    ? `Fix the ${state.wallOn ? "wall piece" : "custom size"} above first.`
    : state.target && state.tiles.length > 0
      ? "Ready once the preview has finished."
      : nextStepText();
  scheduleSave();
  els.step1.classList.toggle("done", Boolean(build?.on ? state.photo : state.target));
  els.step2.classList.toggle("done", state.tiles.length > 0);
  els.studio.classList.toggle("empty", build?.on ? !state.photo : !state.target && state.tiles.length === 0);
}

function updateLibraryStats() {
  updateWallNeeds();
  updateFavourites();
  const total = state.tiles.length;
  const unused = hasCurrentSolution() ? state.solved.usage.reduce((n, u) => n + (u === 0), 0) : null;
  els.libraryStats.hidden = total === 0;
  if (total === 0) return;
  let html = `<span class="stat-total">${plural(total, "photo")} ready</span>`;
  if (state.groupNames.length > 1) {
    html += state.groupNames
      .map((g, i) => `<span class="chip">${escapeHtml(g === DEFAULT_GROUP ? "Your photos" : g)} <b>${num(state.groupCounts[i])}</b></span>`)
      .join("");
  }
  if (unused !== null) html += `<span class="chip">Unused photos <b>${num(unused)}</b></span>`;
  const notes = [];
  if (state.totalDupes > 0) notes.push(`${plural(state.totalDupes, "duplicate")} removed`);
  if (state.totalSkipped > 0) notes.push(`${plural(state.totalSkipped, "file")} skipped`);
  if (total < FEW_PHOTOS && !state.wall) notes.push("Photos will repeat a lot. 200 or more looks best.");
  if (notes.length) html += `<span class="stat-note">${notes.join(" · ")}</span>`;
  els.libraryStats.innerHTML = html;
}

// --- Wall piece -------------------------------------------------------------
const WALL_FIELDS = { layout: "wallLayout", panel: "wallPanel", turn: "wallTurn", gapCm: "wallGap", edgeCm: "wallEdge" };
/** Roughly what one of our JPEGs takes, for saying how big the download will be. */
const BYTES_PER_PIXEL = 0.35;

function fillWallFields() {
  for (const [key, id] of Object.entries(WALL_FIELDS)) els[id].value = state.wallChoice[key];
}

/** How big it is on the wall, and whether there are enough photos for it. */
function updateWallNeeds() {
  const { wall } = state;
  els.wallTotal.hidden = els.wallNeeds.hidden = !wall;
  if (!wall) return;
  els.wallTotal.textContent = `${cmText(wall.outerWidthCm)} × ${cmText(wall.outerHeightCm)} cm on the wall, frames and gaps included.`;
  const { cols, rows } = grid();
  let tiles = printedTiles(wall, hasCurrentSolution() ? state.solved.tiling : evenTiling(cols, rows));
  const hidden = hasCurrentSolution() && state.solved.hidden;
  if (hidden) tiles = Math.round(tiles * (1 - hidden.reduce((n, h) => n + h, 0) / hidden.length));
  const have = state.tiles.length;
  const { needed, repeats, level } = photosNeeded(tiles, have);
  const about = `About ${num(Math.round(tiles / 100) * 100)} tiles show. For a good result, use ${num(needed)} photos or more.`;
  els.wallNeeds.className = `sub ${level}`;
  const text =
    level === "good"
      ? about + (have ? ` You have ${num(have)}.` : "")
      : `${about} You have ${num(have)}, so each one repeats about ${num(repeats)} times${level === "poor" ? ", which will show" : ""}. Add photos, ${
          detailNow() > detailRange(wall).min ? "or choose fewer tiles (larger and a little softer)" : "or choose fewer or smaller panels"
        }.`;
  if (els.wallNeeds.textContent !== text) els.wallNeeds.textContent = text; // said again only when it changes
  const mb = (wall.panels.reduce((n, p) => n + p.widthPx * p.heightPx, 0) * BYTES_PER_PIXEL) / 1024 / 1024;
  els.wallFiles.textContent = `${wall.panels.length} panels at 300 DPI and a one-page hanging guide, in one ZIP of up to about ${num(Math.max(10, Math.round((mb * (els.wallFormat.value === "both" ? 2 : 1)) / 10) * 10))} MB.`;
}

/** Cover what falls behind the gaps, so it is plain what will be printed. */
function drawGaps(ctx, W, H, view = FIT, strength = 0.9) {
  const { wall } = state;
  if (!wall) return;
  ctx.save();
  ctx.setTransform((W * view.scale) / wall.widthPx, 0, 0, (H * view.scale) / wall.heightPx, -view.x * view.scale * W, -view.y * view.scale * H);
  ctx.beginPath();
  ctx.rect(0, 0, wall.widthPx, wall.heightPx);
  for (const p of wall.panels) ctx.rect(p.x, p.y, p.widthPx, p.heightPx);
  ctx.fillStyle = `rgba(239,232,218,${strength})`;
  ctx.fill("evenodd");
  ctx.restore();
}

// --- Size and tuning -------------------------------------------------------
function updateControlLabels() {
  const { cols, rows, total } = grid();
  const { widthCm } = state.size;
  const { widthPx } = mosaicSize();
  const cm = widthCm && (widthCm * widthPx) / state.size.widthPx;
  const each = cm ? `${(cm / cols).toFixed(1)} cm each` : `${Math.round(widthPx / cols)} px each`;
  // The range first: a slider won't take a value outside it.
  const range = state.wall ? detailRange(state.wall) : ONE_FRAME_DETAIL;
  els.detailRange.min = range.min;
  els.detailRange.max = range.max;
  els.detailRange.value = detailNow();
  els.detailOut.textContent = String(detailNow());
  const mixed = (state.shapeOn || state.focus !== "even") && sizesAllowed().small;
  els.tilesHint.textContent =
    (mixed ? `Most tiles ${each}, ${state.shapeOn ? "smaller along the edge" : "some smaller or larger"}.` : `${cols} × ${rows} = ${num(total)} tiles, ${each}.`) +
    (widthPx / cols > TILE_PREP_PX * 1.3 ? " Tiles this big will look a little soft." : "");
  for (const mode of FOCUS_MODES) els[`focus-${mode}`].checked = state.focus === mode;
  els.focusHint.textContent =
    state.focus === "even"
      ? "Every tile is the same size."
      : !mixed
        ? "These tiles are already small, so they all stay the same size. Choose fewer tiles, or a larger print, to mix sizes."
        : state.focus === "faces"
          ? "Many small tiles across faces, and large ones in plain areas."
          : "Smaller tiles on eyes, mouths and strong shapes, and larger ones in plain areas.";
  els.blendOut.textContent = `${Math.round(state.blend * 100)}%`;
  els.tintOut.textContent = `${Math.round(state.tint * 100)}%`;
  els.sizeHint.textContent = state.size.detail;
  els.previewFrame.style.setProperty("--ratio", String(state.size.widthPx / state.size.heightPx));
  els.borderCtrl.hidden = state.wallOn;
  els.wallExportCtrl.hidden = !state.wallOn;
  els.wallBleedField.hidden = els.wallFormat.value === "jpeg";
  updateWallNeeds();
  els.borderWidthField.hidden = state.borderStyle === "none";
  els.captionField.hidden = state.borderStyle !== "caption";
}

/** Re-read the size controls. Keeps the last good size while a custom one is invalid. */
function applySize(before = currentSolveKey()) {
  const custom = state.preset === "custom" && !state.wallOn;
  els.wallFields.hidden = !state.wallOn;
  els.presetFields.hidden = state.wallOn;
  els["kind-wall"].checked = state.wallOn;
  els["kind-one"].checked = !state.wallOn;
  els.customSize.hidden = !custom;
  els.dpiField.hidden = els.customUnit.value === "px";
  els.orientationField.hidden = !hasOrientation(state.preset);
  try {
    if (state.wallOn) {
      const read = Object.fromEntries(Object.entries(WALL_FIELDS).map(([key, id]) => [key, els[id].value]));
      const wall = planWall(read, state.shapeOn ? shapeBox() : state.target);
      state.wallChoice = checkWall(read);
      state.wall = wall;
      state.size = wallSize(wall);
    } else {
      state.size = resolveSize(
        {
          preset: state.preset,
          orientation: state.orientation,
          custom: { w: els.customW.value, h: els.customH.value, unit: els.customUnit.value, dpi: els.customDpi.value },
        },
        state.shapeOn ? shapeBox() : state.target
      );
      state.wall = null;
    }
    state.sizeOk = true;
    showError(els.sizeError, "");
  } catch (err) {
    state.sizeOk = false;
    showError(els.sizeError, messageOf(err));
  }
  updateControlLabels();
  invalidateOutputs();
  if (currentSolveKey() !== before) scheduleSolve();
  if (state.showTarget) redrawTargetSoon();
  refreshButtons();
}

// --- Main photo ------------------------------------------------------------
function drawTargetThumb() {
  const c = els.targetThumb;
  const { photo } = state;
  c.hidden = !photo;
  if (!photo) return;
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  drawCover(ctx, photo.bitmap, photo.width, photo.height, 0, 0, c.width, c.height, "center");
}

/** A new main photo, or none. */
function setTarget(photo) {
  if (state.photo) state.photo.close();
  state.photo = photo;
  saving.forgotten = false;
  els.targetName.textContent = photo ? photo.name : "Drop a photo here, or click to choose";
  els.targetMeta.textContent = photo
    ? `${num(photo.width)} × ${num(photo.height)} px. Click to change it.`
    : "One clear face or a simple scene works best";
  drawTargetThumb();
  state.previewCache = null;
  state.showTarget = false;
  state.crop = CENTRED;
  syncTarget();
  build?.photoChanged();
  showShapeFields();
}

async function setTargetFile(file, { demo = false } = {}) {
  if (!file || (isBusy() && !demo)) return;
  showError(els.targetError, "");
  let decoded;
  let faces = [];
  try {
    decoded = await decodeImage(file);
    faces = await detectFaces(decoded.drawable, decoded.width, decoded.height);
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
    blob: file,
    key: `target-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    bitmap: decoded.drawable,
    width: decoded.width,
    height: decoded.height,
    faces,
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
  const unopened = [];
  const started = performance.now();
  // Full-size photos are big once decoded, so bigger ones take turns.
  const decoding = createBudget(window.matchMedia("(pointer: coarse)").matches ? DECODE_PIXELS_TOUCH : DECODE_PIXELS);
  const tick = (done) => {
    if (signal.aborted) return;
    const left = timeLeft(done, total, performance.now() - started);
    showPrep(`${verb} ${num(done)} of ${num(total)}${failed ? ` · ${num(failed)} failed` : ""}${left ? ` · ${left}` : ""}`, (done / total) * 100);
  };
  tick(0);
  const prepared = await runPool(
    items,
    concurrency,
    async (item, i) => {
      const blob = await item.load();
      const prepare = async () => {
        signal.throwIfAborted(); // don't decode one that was only waiting its turn
        const decoded = await decodeImage(blob);
        try {
          const name = item.album ? "" : basename(item.path);
          // The original, where it is a file still to hand, gives the explorable file sharper large copies.
          const source = item.album ? null : item.load;
          return { ...(await prepareTileImage(decoded, TILE_PREP_PX)), group: groups[i], name, album: Boolean(item.album), source };
        } finally {
          decoded.close();
        }
      };
      // Album photos arrive already small.
      return item.album ? prepare() : decoding(await imagePixels(blob), prepare);
    },
    {
      signal,
      onDone: tick,
      onError: (err, item) => {
        failed++;
        firstError ??= err;
        if (isHeic(item.path)) heic++;
        else if (!item.album) unopened.push(basename(item.path));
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
  saving.forgotten = false;
  recomputeGroups();
  invalidateOutputs();
  return { added: accepted.length, duplicates: duplicates.length, failed, heic, unopened, firstError };
}

function finishImport(result, { skipped = 0, notes = [] } = {}) {
  state.totalSkipped += skipped + result.failed;
  if (result.heic) {
    notes.push(`${plural(result.heic, "HEIC photo")} couldn't be opened by this browser. Use Safari, or import them with a Google Photos link.`);
  }
  if (result.unopened.length) notes.push(unopenedNote(result.unopened));
  if (result.added === 0 && result.duplicates > 0) notes.push("All of those photos were already here.");
  els.importNote.textContent = notes.join(" ");
  els.importNote.hidden = notes.length === 0;
  updateLibraryStats();
  showShapeFields();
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
      album: true,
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
    if (result.added) state.album = { link, title: album.title };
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
  state.album = null;
  state.favourites = [];
  forgetCuration();
  invalidateOutputs();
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

/** In Build it the demo is one drawn portrait. Photos already added stay. */
async function runBuildDemo() {
  if (state.photo && !state.isDemo && !window.confirm("Replace your main photo with the demo?")) return;
  const demo = await makeDemoPortrait();
  const alone = !state.tiles.length;
  await setTargetFile(demo, { demo: true });
  if (alone) state.isDemo = true;
  refreshButtons();
  els.buildStage.scrollIntoView({ block: "nearest" });
}

async function runDemo() {
  if (isBusy()) return;
  if (build.on) return runBuildDemo();
  if (!state.isDemo && ((!state.shapeOn && state.photo) || state.tiles.length > 0)) {
    if (!window.confirm("Replace your main photo and photos with the demo?")) return;
  }
  clearLibrary();
  // A shape needs only photos, so a main photo of the person's own stays.
  if (!state.shapeOn) setTarget(null);
  let demo = null;
  await runImport(async (signal) => {
    demo = await makeDemoData((done, total) => {
      signal.throwIfAborted();
      showPrep(`Drawing demo photo ${done} of ${total}`, (done / total) * 100);
    });
  });
  if (!demo) return;
  if (!state.shapeOn) await setTargetFile(demo.targetFile, { demo: true });
  state.isDemo = true;
  els.stage.scrollIntoView({ block: "nearest" });
  await addFiles(demo.sourceItems, { demo: true });
}

// --- Matching --------------------------------------------------------------
/** The main photo as it is cropped, drawn small, as plain pixels. */
function targetPixels(width, height) {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  drawTarget(ctx, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  canvas.width = 0;
  canvas.height = 0;
  return data;
}

function buildCellLabs(tiling) {
  const data = targetPixels(tiling.ucols * SIG_SIDE, tiling.urows * SIG_SIDE);
  gradeTargetImageData(data);
  return cellSignatures(tiling, data);
}

/** Which tile sizes this print can use. */
function sizesAllowed() {
  const { widthPx } = mosaicSize();
  const tilePx = widthPx / grid().cols;
  const { widthCm } = state.size;
  return allowedSizes(tilePx, widthCm && (widthCm * tilePx) / state.size.widthPx, TILE_PREP_PX);
}

/** Cut the picture into tiles, and say how much each one matters. */
function planTiles() {
  const { cols, rows } = grid();
  const look = lookNow();
  if (look) return planShape(look, cols, rows, sizesAllowed(), state.favourites.length);
  const { width, height, faces } = state.target;
  const crop = cropRect(width, height, printAspect(), state.crop);
  const pixels = targetPixels(cols * PROBE, rows * PROBE);
  const { scores } = scoreDetail(pixels, cols, rows, facesInCrop(faces, crop, width, height));
  const tiling = mixedTiling(cols, rows, scores, state.focus, sizesAllowed());
  const weights = Float32Array.from({ length: tiling.count }, (_, i) => scores[usualCell(tiling, i)]);
  return { tiling, weights };
}

/** A shape never puts a photo beside itself, and a plain one is matched on colour alone. */
const solverOptions = () => ({ ...SOLVER_DEFAULTS, noTouch: state.shapeOn, meanOnly: state.shapeOn && !showsPhoto() });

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
    state.solvingKey = currentSolveKey();
    if (!state.showTarget) showPlaceholder("Matching photos…", { pct: 0, action: "Cancel" });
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
  const { cols, rows } = grid();
  const solveKey = currentSolveKey();
  const tileCount = state.tiles.length;
  let worker;
  let keptCellLabs;
  let tiling;
  let hidden = null;
  try {
    const plan = planTiles();
    tiling = plan.tiling;
    const labs = new Float32Array(tileCount * SIG_LENGTH);
    const groupMap = new Map(state.groupNames.map((g, i) => [g, i]));
    const groupIdx = new Int32Array(tileCount);
    state.tiles.forEach((tile, t) => {
      labs.set(tile.lab, t * SIG_LENGTH);
      groupIdx[t] = groupMap.get(tile.group);
    });
    const groupCounts = Int32Array.from(state.groupCounts);
    const cellLabs = plan.inside
      ? shapeCellLabs(plan.inside, labs, SIG_LENGTH, showsPhoto() ? buildCellLabs(tiling) : null)
      : buildCellLabs(tiling);
    hidden = plan.hidden ?? null;
    keptCellLabs = cellLabs.slice();
    // Favourites first, in their spots; a tile changed by hand wins over one.
    const favourites = (plan.spots ?? []).map((cell, i) => [cell, state.tiles.indexOf(state.favourites[i])]);
    const byHand = currentPins();
    const pinned = [...favourites.filter(([cell]) => !byHand.some(([own]) => own === cell)), ...byHand];
    worker = new Worker(new URL("./solver-worker.js", import.meta.url), { type: "module" });
    state.worker = worker;
    worker.postMessage(
      {
        tilesCount: tileCount, labs, groupIdx, groupCounts, cellLabs, totalCells: tiling.count, cols, rows, tiling, pinned,
        weights: plan.weights, hidden,
        options: { ...solverOptions(), fair: state.fair },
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
      if (!state.showTarget) showPlaceholder(`Matching ${num(tiling.count)} tiles… ${pct}%`, { pct, action: "Cancel" });
    } else if (msg.type === "result") {
      terminateWorker();
      state.solveActive = false;
      state.solved = {
        id: ++state.solveDoneSeq,
        key: solveKey,
        cols,
        rows,
        tiling,
        assigned: msg.assigned,
        usage: msg.usageCount,
        cellLabs: keptCellLabs,
        hidden,
      };
      state.previewCache = null;
      state.view = clampView(state.view, maxScale(tiling.ucols));
      state.cursor = -1;
      renderPreview();
      updateLibraryStats();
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

function buildPreviewFrame({ id, tiling, assigned }) {
  const { ucols, urows, per, count, xs, ys, sizes } = tiling;
  const unitPx = Math.max(Math.ceil(6 / per), Math.round(PREVIEW_TARGET_WIDTH / ucols));
  const W = ucols * unitPx;
  const H = urows * unitPx;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  for (let i = 0; i < count; i++) {
    const side = sizes[i] * unitPx;
    ctx.drawImage(state.tiles[assigned[i]].thumb, xs[i] * unitPx, ys[i] * unitPx, side, side);
  }
  const baseClean = ctx.getImageData(0, 0, W, H);
  ctx.imageSmoothingQuality = "high";
  drawTarget(ctx, 0, 0, W, H);
  const gradedTargetData = ctx.getImageData(0, 0, W, H);
  gradeTargetImageData(gradedTargetData.data);
  canvas.width = 0;
  canvas.height = 0;
  return { solvedId: id, W, H, tiling, unitPx, baseClean, gradedTargetData };
}

/** The main photo alone, placed as it will print. Works before and during matching. */
function renderTarget() {
  if (!state.target) return;
  const page = layout();
  const W = PREVIEW_TARGET_WIDTH;
  const scale = W / page.width;
  const H = Math.round(page.height * scale);
  const display = els.previewCanvas;
  if (display.width !== W || display.height !== H) {
    display.width = W;
    display.height = H;
  }
  const ctx = display.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  const [x, y, w, h] = [page.inner.x, page.inner.y, page.inner.w, page.inner.h].map((n) => Math.round(n * scale));
  drawBorder(ctx, page, W, H);
  drawTarget(ctx, x, y, w, h);
  const img = ctx.getImageData(x, y, w, h);
  if (showsPhoto() || !state.shapeOn) gradeTargetImageData(img.data);
  const look = lookNow();
  if (look) paintShape(img.data, look, 0, 0, w, h, w, h);
  ctx.putImageData(img, x, y);
  drawGaps(ctx, W, H, FIT, 0.6);
  els.previewPlaceholder.hidden = true;
  display.setAttribute("aria-label", "Your main photo in the print frame. Drag or use the arrow keys to move it, plus and minus to zoom, 0 to reset.");
  els.previewCaption.innerHTML =
    state.shapeOn && !state.showTarget ? "<i>Your shape</i>, ready for photos." : "<i>Your main photo</i>, as it will be cropped.";
}

function redrawCaption() {
  if (!state.target || !layout().caption) return;
  if (state.showTarget) renderTarget();
  else drawPreview();
}

/** White page and caption around the mosaic; nothing at all when there is no border. */
function drawBorder(ctx, page, W, H, view = FIT) {
  if (page.style === "none") return;
  ctx.save();
  ctx.setTransform((W * view.scale) / page.width, 0, 0, (H * view.scale) / page.height, -view.x * view.scale * W, -view.y * view.scale * H);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, page.width, page.height);
  // Not before the typeface is ready: it is redrawn then.
  if (captionReady) drawCaption(ctx, page.caption, state.caption);
  ctx.restore();
}

/** Where the mosaic sits on the page, as fractions of it. */
function innerFractions() {
  const { width, height, inner } = layout();
  return { x: inner.x / width, y: inner.y / height, w: inner.w / width, h: inner.h / height };
}

function redrawTargetSoon() {
  if (state.targetRaf) return;
  state.targetRaf = requestAnimationFrame(() => {
    state.targetRaf = 0;
    if (state.showTarget) renderTarget();
  });
}

/** Move or zoom the main photo. The mosaic is matched again once it stops moving. */
function setCrop(crop) {
  if (crop.cx === state.crop.cx && crop.cy === state.crop.cy && crop.zoom === state.crop.zoom) return false;
  state.crop = crop;
  state.cropMoved = true;
  redrawTargetSoon();
  refreshButtons();
  return true;
}

function commitCrop(delay = 0) {
  if (!state.cropMoved) return;
  state.cropMoved = false;
  invalidateOutputs();
  scheduleSolve(delay);
}

const canCrop = () => Boolean(state.showTarget && state.target && !isBusy());
const photoShape = () => [state.target.width, state.target.height, printAspect()];
const dragPhoto = (du, dv) => canCrop() && setCrop(dragCrop(state.crop, du, dv, ...photoShape()));
const zoomPhoto = (factor, u = 0.5, v = 0.5) => canCrop() && setCrop(zoomCrop(state.crop, factor, u, v, ...photoShape()));

function resetCrop() {
  if (!canCrop()) return;
  setCrop(clampCrop(CENTRED, ...photoShape()));
  commitCrop();
}

function onCropKey(e) {
  const step = e.shiftKey ? 0.1 : 0.02;
  const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (move) dragPhoto(...move);
  else if (e.key === "+" || e.key === "=") zoomPhoto(1.15);
  else if (e.key === "-") zoomPhoto(1 / 1.15);
  else if (e.key === "0") resetCrop();
  else return;
  e.preventDefault();
  commitCrop(500);
}

function renderPreview() {
  if (state.showTarget) renderTarget();
  if (!hasCurrentSolution()) return refreshButtons();
  const { solved } = state;
  if (!state.previewCache || state.previewCache.solvedId !== solved.id) state.previewCache = buildPreviewFrame(solved);
  const { cols, rows, tiling } = solved;
  const kinds = sizeCounts(tiling).length;
  const blank = solved.hidden?.reduce((n, h) => n + h, 0) ?? 0;
  const grid = blank ? `${num(tiling.count - blank)} photo tiles` : kinds > 1 ? `${num(tiling.count)} tiles in ${kinds} sizes` : `${cols} × ${rows} tiles`;
  els.previewMeta.textContent = grid;
  if (!state.showTarget) {
    drawPreview();
    els.previewPlaceholder.hidden = true;
    els.previewCanvas.setAttribute("aria-label", `Mosaic preview, ${grid}. Arrow keys pick a tile, Enter opens it, plus and minus zoom.`);
    els.previewCaption.innerHTML = `<i>Your mosaic</i>, ${escapeHtml(state.size.label)}.`;
  }
  let used = 0;
  let most = 0;
  for (const u of solved.usage) {
    if (u) used++;
    if (u > most) most = u;
  }
  setPreviewStatus(`Preview ready. ${num(used)} of ${plural(state.tiles.length, "photo")} used, up to ${num(most)} times each.`);
  refreshButtons();
}

/** The finished preview mosaic at its own size, remade when blend or tint moves. */
function finishedFrame(frame) {
  const shape = lookNow();
  const look = `${blendNow()}|${tintNow()}|${shape ? lookCache.key : ""}`;
  if (frame.look !== look) {
    const out = new Uint8ClampedArray(frame.baseClean.data);
    finishFullFrame(out, frame.gradedTargetData.data, frame.W, frame.H, frame.tiling, frame.unitPx, blendNow(), tintNow());
    if (shape) paintShape(out, shape, 0, 0, frame.W, frame.H, frame.W, frame.H);
    frame.pixels = new ImageData(out, frame.W, frame.H);
    frame.canvas ??= makeCanvas(frame.W, frame.H);
    frame.canvas.getContext("2d").putImageData(frame.pixels, 0, 0);
    frame.look = look;
    frame.cells = new Map();
  }
  return frame;
}

function drawPreview() {
  if (state.showTarget || !hasCurrentSolution() || !state.previewCache) return;
  const frame = finishedFrame(state.previewCache);
  const display = els.previewCanvas;
  const zoomed = state.view.scale > 1;
  const page = layout();
  const inner = innerFractions();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // With a border the canvas is the whole page, at the mosaic's preview scale.
  const W = zoomed ? Math.round(display.clientWidth * dpr) || frame.W : Math.round(frame.W / inner.w);
  const H = zoomed ? Math.round(display.clientHeight * dpr) || frame.H : Math.round((W * page.height) / page.width);
  if (display.width !== W || display.height !== H) {
    display.width = W;
    display.height = H;
  }
  const ctx = display.getContext("2d");
  const exact = W === frame.W && H === frame.H;
  if (!zoomed && page.style === "none" && exact) ctx.putImageData(frame.pixels, 0, 0);
  else drawZoomed(ctx, frame, W, H, page, inner);
  drawGaps(ctx, W, H, state.view);
  if (state.cursor >= 0) {
    const r = tileRect(frame.tiling, state.cursor, inner);
    const { x, y, scale } = state.view;
    const box = [(r.x - x) * scale * W, (r.y - y) * scale * H, r.w * scale * W, r.h * scale * H];
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#141414";
    ctx.strokeRect(...box);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.strokeRect(...box);
  }
}

/** Visible part of the mosaic, redrawn from the full-size tile photos once tiles are big enough to need it. */
function drawZoomed(ctx, frame, W, H, page, inner) {
  const { view } = state;
  const { tiling, unitPx } = frame;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  // Page fractions to canvas pixels.
  const px = (x) => (x - view.x) * view.scale * W;
  const py = (y) => (y - view.y) * view.scale * H;
  drawBorder(ctx, page, W, H, view);
  ctx.drawImage(frame.canvas, px(inner.x), py(inner.y), inner.w * view.scale * W, inner.h * view.scale * H);

  const unitW = (inner.w * W * view.scale) / tiling.ucols;
  const unitH = (inner.h * H * view.scale) / tiling.urows;
  if (unitW < unitPx * 1.2 || state.exporting) return;
  const sharpness = (i) => Math.min(TILE_PREP_PX, Math.ceil((unitW * tiling.sizes[i]) / 16) * 16);
  const { c0, c1, r0, r1 } = visibleCells(view, tiling.ucols, tiling.urows, inner);
  const visible = tilesIn(tiling, c0, c1, r0, r1);
  const { assigned } = state.solved;
  const started = performance.now();
  const missing = new Set();
  let unfinished = false;
  for (const i of visible) {
    const n = sharpness(i);
    const key = `${i}|${n}`;
    let cell = frame.cells.get(key);
    if (!cell) {
      const bitmap = tileBitmaps.get(state.tiles[assigned[i]]);
      if (!bitmap) {
        missing.add(state.tiles[assigned[i]]);
        continue;
      }
      // Spread the work over frames so a drag stays smooth.
      if (performance.now() - started > 24) {
        unfinished = true;
        continue;
      }
      cell = detailCell(bitmap, tiling, i, n);
      frame.cells.set(key, cell);
    }
    const { x, y } = tileRect(tiling, i, inner);
    ctx.drawImage(cell, px(x), py(y), unitW * tiling.sizes[i] + 0.5, unitH * tiling.sizes[i] + 0.5);
  }
  // Only off-screen cells are dropped, or a dense view would redraw forever.
  if (frame.cells.size > 1500) {
    const inView = new Set(visible.map((i) => `${i}|${sharpness(i)}`));
    for (const key of frame.cells.keys()) if (!inView.has(key)) frame.cells.delete(key);
  }
  // A few at a time, so a big library doesn't decode thousands at once.
  if (missing.size) loadTileBitmaps([...missing].slice(0, 200));
  else if (unfinished) redrawSoon();
}

/** One tile finished the way the export finishes it. */
function detailCell(bitmap, { ucols, urows, xs, ys, sizes }, i, n) {
  const unit = n / sizes[i];
  const tile = makeCanvas(n, n);
  const mctx = tile.getContext("2d", { willReadFrequently: true });
  mctx.imageSmoothingQuality = "high";
  mctx.drawImage(bitmap, 0, 0, n, n);
  const under = makeCanvas(n, n);
  const tctx = under.getContext("2d", { willReadFrequently: true });
  tctx.imageSmoothingQuality = "high";
  drawTarget(tctx, -xs[i] * unit, -ys[i] * unit, ucols * unit, urows * unit);
  const mosaic = mctx.getImageData(0, 0, n, n);
  finishCellData(tctx.getImageData(0, 0, n, n).data, mosaic.data, n * n, blendNow(), tintNow());
  const shape = lookNow();
  if (shape) paintShape(mosaic.data, shape, xs[i] * unit, ys[i] * unit, n, n, ucols * unit, urows * unit);
  mctx.putImageData(mosaic, 0, 0);
  under.width = under.height = 0;
  return tile;
}

const tileBitmaps = new Map(); // tile -> full-size bitmap, oldest first
const loadingTiles = new Set();

function loadTileBitmaps(tiles) {
  for (const tile of tiles) {
    if (loadingTiles.has(tile)) continue;
    loadingTiles.add(tile);
    createImageBitmap(tile.blob)
      .then((bitmap) => {
        if (state.exporting) return closeIfPossible(bitmap);
        tileBitmaps.set(tile, bitmap);
        for (const [old, b] of tileBitmaps) {
          if (tileBitmaps.size <= 800) break;
          tileBitmaps.delete(old);
          closeIfPossible(b);
        }
        redrawSoon();
      })
      .catch((err) => console.error(err))
      .finally(() => loadingTiles.delete(tile));
  }
}

/** Give back the zoomed preview's tile photos and cells. They come back as needed. */
function dropZoomCaches() {
  for (const bitmap of tileBitmaps.values()) closeIfPossible(bitmap);
  tileBitmaps.clear();
  // No cells yet if the frame was built under Show original and never drawn.
  for (const cell of state.previewCache?.cells?.values() ?? []) cell.width = cell.height = 0;
  state.previewCache?.cells?.clear();
}

function redrawSoon() {
  if (state.previewRaf) return;
  state.previewRaf = requestAnimationFrame(() => {
    state.previewRaf = 0;
    drawPreview();
  });
}

// --- Looking closer and curating tiles -------------------------------------
const canExplore = () => hasCurrentSolution() && !state.showTarget && !isBusy();

/** Returns whether the view moved. */
function setView(view) {
  const changed = view.scale !== state.view.scale || view.x !== state.view.x || view.y !== state.view.y;
  if (!changed) return false;
  state.view = view;
  refreshButtons();
  redrawSoon();
  return true;
}

function zoomView(factor, u = 0.5, v = 0.5) {
  if (!canExplore()) return false;
  return setView(zoomAt(state.view, factor, u, v, maxScale(state.solved.tiling.ucols)));
}

function panView(du, dv) {
  if (!canExplore() || state.view.scale <= 1) return false;
  return setView(panBy(state.view, du, dv, maxScale(state.solved.tiling.ucols)));
}

function onPreviewKey(e) {
  if (canCrop()) return onCropKey(e);
  if (!canExplore()) return;
  const { tiling } = state.solved;
  const middle = () => hitTile(tiling, state.view, 0.5, 0.5, innerFractions());
  const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (move) {
    let at = state.cursor < 0 ? nearestShown(tiling, state.solved.hidden, middle()) : stepTile(tiling, state.cursor, ...move);
    // Carry on over blank tiles to the next photo that way.
    while (state.solved.hidden?.[at]) {
      const next = stepTile(tiling, at, ...move);
      if (next === at) return;
      at = next;
    }
    if (at < 0) return;
    state.cursor = at;
    setView(reveal(state.view, tileRect(tiling, at, innerFractions()), maxScale(tiling.ucols)));
    redrawSoon();
    const { cols } = tiling;
    const place = usualCell(tiling, at);
    setPreviewStatus(`Row ${Math.floor(place / cols) + 1}, column ${(place % cols) + 1}: ${tileTitle(state.tiles[state.solved.assigned[at]])}`);
  } else if (e.key === "Enter" || e.key === " ") {
    openCard(state.cursor < 0 ? middle() : state.cursor);
  } else if (e.key === "+" || e.key === "=") zoomView(1.5);
  else if (e.key === "-") zoomView(1 / 1.5);
  else if (e.key === "0") setView(FIT);
  else return;
  e.preventDefault();
}

function tileTitle(tile) {
  if (tile.album) return `Photo from the album “${tile.group}”`;
  return tile.name;
}

function openCard(cell) {
  if (cell < 0 || !canExplore() || state.solved.hidden?.[cell]) return;
  state.cardCell = state.cursor = cell;
  fillCard();
  redrawSoon();
  if (!els.tileCard.open) els.tileCard.showModal();
}

function fillCard() {
  const tile = state.tiles[state.solved.assigned[state.cardCell]];
  URL.revokeObjectURL(els.tileImage.src);
  els.tileImage.src = URL.createObjectURL(tile.blob);
  els.tileName.textContent = tileTitle(tile);
  const folder = !tile.album && tile.group !== DEFAULT_GROUP ? `From ${tile.group}. ` : "";
  const uses = state.solved.usage[state.solved.assigned[state.cardCell]];
  els.tileUses.textContent = `${folder}Used ${uses === 1 ? "once" : `${num(uses)} times`} in this mosaic.`;
  els.swapTileBtn.disabled = state.tiles.length < 2;
  els.favTileBtn.hidden = !state.shapeOn;
  els.favTileBtn.textContent = state.favourites.includes(tile) ? "Not a favourite" : "Make it a favourite";
  els.favTileBtn.disabled = !state.favourites.includes(tile) && state.favourites.length >= MAX_FAVOURITES;
}

function pinKey() {
  const { cols, rows } = grid();
  return [cols, rows, state.focus, mosaicSize().widthPx, mosaicSize().heightPx, state.size.widthPx, state.size.heightPx, ...cropKey(), state.targetVersion, shapeSolveKey()].join("|");
}

/** Overrides as [cell, tile index], dropped (and said so) if the picture under them changed. */
function currentPins() {
  if (state.pins.size && state.pinsKey !== pinKey()) {
    showNote(`${plural(state.pins.size, "tile")} you had changed went back to automatic, because the tiles, print size or crop changed.`);
    state.pins.clear();
  }
  const index = new Map(state.tiles.map((t, i) => [t, i]));
  return [...state.pins].filter(([, pin]) => index.has(pin.tile)).map(([cell, pin]) => [cell, index.get(pin.tile)]);
}

function showNote(text) {
  els.curateNote.textContent = text;
  els.curateNote.hidden = !text;
}

function swapTile() {
  const cell = state.cardCell;
  const { solved } = state;
  const current = solved.assigned[cell];
  if (state.pins.size && state.pinsKey !== pinKey()) state.pins.clear();
  const tried = state.pins.get(cell)?.tried ?? new Set();
  tried.add(state.tiles[current]);
  const labs = new Float32Array(state.tiles.length * SIG_LENGTH);
  state.tiles.forEach((tile, t) => labs.set(tile.lab, t * SIG_LENGTH));
  const search = () =>
    nextBestTile({
      tilesCount: state.tiles.length, labs, cellLabs: solved.cellLabs, cols: solved.cols, tiling: solved.tiling, assigned: solved.assigned,
      hidden: solved.hidden,
      options: solverOptions(),
      excluded: state.tiles.flatMap((tile, t) => (tried.has(tile) ? [t] : [])),
    }, cell);
  let next = search();
  if (next < 0) {
    // Every photo has had a turn here, so start the round again.
    tried.clear();
    tried.add(state.tiles[current]);
    next = search();
  }
  if (next < 0) return;
  solved.assigned[cell] = next;
  solved.usage[current]--;
  solved.usage[next]++;
  state.pins.set(cell, { tile: state.tiles[next], tried });
  state.pinsKey = pinKey();
  solved.id = ++state.solveDoneSeq;
  state.previewCache = null;
  invalidateOutputs();
  renderPreview();
  updateLibraryStats();
  fillCard();
}

function removeTile() {
  const tile = state.tiles[state.solved.assigned[state.cardCell]];
  els.tileCard.close();
  state.tiles.splice(state.tiles.indexOf(tile), 1);
  state.favourites = state.favourites.filter((t) => t !== tile);
  closeIfPossible(tile.thumb);
  closeIfPossible(tileBitmaps.get(tile));
  tileBitmaps.delete(tile);
  for (const [cell, pin] of state.pins) if (pin.tile === tile) state.pins.delete(cell);
  state.tileVersion++;
  recomputeGroups();
  state.solved = null;
  state.previewCache = null;
  state.cursor = -1;
  invalidateOutputs();
  updateLibraryStats();
  showNote(`Removed ${tile.album ? "that photo" : tile.name}.`);
  if (state.tiles.length) {
    scheduleSolve();
  } else {
    stopSolve();
    state.view = FIT;
    els.previewMeta.textContent = "";
    refreshPlaceholder();
    refreshButtons();
  }
}

function forgetCuration() {
  state.pins.clear();
  state.view = FIT;
  state.cursor = -1;
  dropZoomCaches();
  showNote("");
}

function wireViewer() {
  attachGestures(els.previewCanvas, {
    pan: (du, dv) => (state.showTarget ? dragPhoto(du, dv) : panView(du, dv)),
    zoom: (factor, u, v) => (state.showTarget ? zoomPhoto(factor, u, v) : zoomView(factor, u, v)),
    tap: (u, v) => canExplore() && openCard(hitTile(state.solved.tiling, state.view, u, v, innerFractions())),
    // A wheel has no release, so wait for it to settle.
    end: () => commitCrop(350),
  });
  els.previewCanvas.addEventListener("keydown", onPreviewKey);
  for (const [btn, factor] of [[els.zoomInBtn, 1.6], [els.zoomOutBtn, 1 / 1.6]]) {
    btn.addEventListener("click", () => {
      if (!state.showTarget) return zoomView(factor);
      zoomPhoto(factor > 1 ? 1.2 : 1 / 1.2);
      commitCrop(500);
    });
  }
  els.cropResetBtn.addEventListener("click", resetCrop);
  els.zoomFitBtn.addEventListener("click", () => setView(FIT));
  els.swapTileBtn.addEventListener("click", swapTile);
  els.removeTileBtn.addEventListener("click", removeTile);
  els.closeCardBtn.addEventListener("click", () => els.tileCard.close());
  els.tileCard.addEventListener("click", (e) => e.target === els.tileCard && els.tileCard.close());
  els.tileCard.addEventListener("close", () => {
    // The browser hands focus back to the opener itself. Only put it on the
    // preview if focus was left on the closed card or nowhere, never pull it
    // away from another control the person has moved to since.
    const at = document.activeElement;
    if (!at || at === document.body || els.tileCard.contains(at)) els.previewCanvas.focus({ preventScroll: true });
    redrawSoon();
  });
  new ResizeObserver(() => state.view.scale > 1 && redrawSoon()).observe(els.previewCanvas);
}

/** The border moved: redraw, and match again if the space for the mosaic changed. */
function frameChanged(delay = 0) {
  const before = state.solved?.key;
  invalidateOutputs();
  updateControlLabels();
  if (before !== currentSolveKey()) scheduleSolve(delay);
  renderPreview();
  refreshButtons();
}

// --- Export ----------------------------------------------------------------
function clearOutputs() {
  clearPdfs();
  state.printJob = null;
  els.printShop.hidden = true;
  for (const url of state.outputUrls) URL.revokeObjectURL(url);
  state.outputUrls = [];
  state.outputsKey = null;
  els.outputs.hidden = true;
  els.outputs.replaceChildren();
  if (state.fittedDpi) showError(els.exportError, "");
  state.fittedDpi = null;
  els.fitDpiBtn.hidden = true;
}

/** The files on screen were made with other choices of file. */
function dropWallFiles() {
  if (!state.exporting) clearOutputs();
  els.exportWrap.hidden = true;
}

const exportInputs = () => ({
  ...state, detail: detailNow(), borderStyle: border().style, solvedId: state.solved?.id ?? 0, shapeKey: shapeFileKey(),
});

/** Take away downloads that no longer match the settings. Called after anything that might change them. */
function invalidateOutputs() {
  if (state.exporting || !outputsAreStale(state.outputsKey, exportInputs())) return;
  clearOutputs();
  els.exportWrap.hidden = true;
}

/** A download button: what it is, then its file name and size. */
function linkTo(url, blob, filename, text, primary = false) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.className = primary ? "download primary" : "download";
  const label = document.createElement("span");
  label.className = "dl-label";
  label.textContent = text;
  const meta = document.createElement("span");
  meta.className = "dl-meta";
  meta.textContent = `${filename} · ${formatBytes(blob.size)}`;
  a.append(label, meta);
  return a;
}

/** A link that lasts until the outputs are cleared. */
function downloadLink(blob, filename, text) {
  const url = URL.createObjectURL(blob);
  state.outputUrls.push(url);
  return linkTo(url, blob, filename, text);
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
    links.append(linkTo(url, item.blob, item.filename, item.label, item.kind === "print"));
  }
  els.outputs.append(links);
  els.outputs.hidden = false;
}

const STOPPED = "Stopped. No files were made.";

/** So that stopping a second time is shown and said again. */
function clearStopped() {
  if (els.previewStatus.textContent.startsWith("Stopped.")) setPreviewStatus("");
}

/** `dpi` is set when the person takes the offer of a smaller print file. */
async function exportFiles(dpi = null) {
  if (isBusy() || !state.sizeOk || !hasCurrentSolution()) return;
  if (!state.previewCache) renderPreview();
  if (state.wall) return exportWall(dpi);
  const controller = new AbortController();
  state.exporting = controller;
  clearOutputs();
  clearStopped();
  showError(els.exportError, "");
  const size = dpi ? atDpi(state.size, dpi) : state.size;
  const maxCanvasPixels = window.MOSAIC_CONFIG?.maxCanvasPixels; // set only to test a phone's limit
  els.exportWrap.hidden = false;
  els.cancelExportBtn.hidden = false;
  refreshButtons();
  announce("");
  let said = false;
  const onProgress = (text, pct) => {
    if (!said) announce(text);
    said = true;
    els.exportStatus.textContent = text;
    els.exportProgress.value = pct;
  };
  try {
    dropZoomCaches();
    const files = await renderOutputs({
      target: state.target,
      crop: state.crop,
      tiles: state.tiles,
      solved: state.solved,
      size,
      maxCanvasPixels,
      border: border(),
      caption: state.caption,
      blend: blendNow(),
      tint: tintNow(),
      shape: lookNow(),
      frame: state.previewCache,
      signal: controller.signal,
      onProgress,
    });
    showOutputs(files);
    offerPrintShop(files, size);
    state.outputsKey = exportKey(exportInputs());
    onProgress("Done. Your files are ready below.", 100);
    setPreviewStatus("Your files are ready to download.");
    els.cancelExportBtn.hidden = true;
  } catch (err) {
    els.exportWrap.hidden = true;
    if (controller.signal.aborted) {
      setPreviewStatus(STOPPED);
    } else {
      console.error(err);
      const fits = err instanceof CanvasTooLargeError ? fitDpi(size, maxCanvasPixels || PHONE_CANVAS_PIXELS) : null;
      if (fits && fits < size.dpi) {
        offerDpi(fits);
      } else {
        showError(els.exportError, `${messageOf(err)} Try a smaller size or a lower DPI, close other tabs, or use a computer.`);
      }
    }
  } finally {
    state.exporting = null;
    refreshButtons();
    if (state.view.scale > 1) redrawSoon();
  }
}

/** One print file per panel, in a ZIP with the hanging guide. */
async function exportWall(dpi) {
  const controller = new AbortController();
  state.exporting = controller;
  clearOutputs();
  clearStopped();
  showError(els.exportError, "");
  const wall = dpi ? planWall({ ...state.wallChoice, turn: state.wall.turn }, state.shapeOn ? shapeBox() : state.target, dpi) : state.wall;
  els.exportWrap.hidden = false;
  els.cancelExportBtn.hidden = false;
  refreshButtons();
  announce("");
  let said = false;
  const onProgress = (text, pct) => {
    if (!said) announce(text);
    said = true;
    els.exportStatus.textContent = text;
    els.exportProgress.value = pct;
  };
  try {
    dropZoomCaches();
    const picture = wallPicture();
    const preview = await canvasToBlob(picture, "image/jpeg", 0.9);
    picture.width = picture.height = 0;
    const { zip, files } = await renderWall({
      wall,
      target: state.target,
      crop: state.crop,
      tiles: state.tiles,
      solved: state.solved,
      blend: blendNow(),
      tint: tintNow(),
      shape: lookNow(),
      format: els.wallFormat.value,
      bleed: els.wallBleed.checked,
      preview,
      maxCanvasPixels: window.MOSAIC_CONFIG?.maxCanvasPixels,
      signal: controller.signal,
      onProgress,
    });
    showOutputs([{ kind: "print", blob: zip.blob, filename: zip.filename, label: `Everything in one ZIP · ${plural(wall.panels.length, "panel")} at ${wall.dpi} DPI and the hanging guide` }]);
    const each = document.createElement("details");
    each.className = "help panel-files";
    const summary = document.createElement("summary");
    summary.textContent = "Or save the files one at a time";
    const links = document.createElement("div");
    links.className = "downloads";
    for (const { name, blob, panel } of files) {
      links.append(downloadLink(blob, name, panel ? `Panel ${panel.number} · row ${panel.row + 1}, column ${panel.col + 1} · ${cmText(panel.widthCm)} × ${cmText(panel.heightCm)} cm` : "Hanging guide · where each frame goes"));
    }
    each.append(summary, links);
    els.outputs.append(each);
    state.outputsKey = exportKey(exportInputs());
    onProgress("Done. Your files are ready below.", 100);
    setPreviewStatus("Your files are ready to download.");
    els.cancelExportBtn.hidden = true;
  } catch (err) {
    els.exportWrap.hidden = true;
    if (controller.signal.aborted) {
      setPreviewStatus(STOPPED);
    } else {
      console.error(err);
      // No canvas here is near a phone's limit, so a failure means the device ran short of memory.
      const largest = wall.panels.reduce((a, b) => (b.widthPx * b.heightPx > a.widthPx * a.heightPx ? b : a));
      const fits = fitDpi({ ...largest, dpi: wall.dpi, label: "", filename: "" }, PHONE_CANVAS_PIXELS);
      const lower = fits < wall.dpi ? fits : [200, 150, 100].find((n) => n < wall.dpi);
      if (lower) offerDpi(lower);
      else showError(els.exportError, `${messageOf(err)} Try fewer or smaller panels, close other tabs, or use a computer.`);
    }
  } finally {
    state.exporting = null;
    refreshButtons();
    if (state.view.scale > 1) redrawSoon();
  }
}

function offerDpi(dpi) {
  state.fittedDpi = dpi;
  state.outputsKey = exportKey(exportInputs());
  showError(
    els.exportError,
    state.wall
      ? "This device couldn't make panels that large. It can try the same wall piece with less fine detail."
      : `This browser couldn't make an image that large. It can try the same ${state.size.label} print with less fine detail.`
  );
  els.fitDpiBtn.textContent = `Make it at ${dpi} DPI instead`;
  els.fitDpiBtn.hidden = false;
}

// --- Print shop ------------------------------------------------------------
function clearPdfs() {
  for (const url of state.pdfUrls) URL.revokeObjectURL(url);
  state.pdfUrls = [];
  els.pdfLinks.replaceChildren();
  els.pdfStatus.hidden = true;
}

/** Keep what this export was made from, so the PDF matches the files beside it. */
function offerPrintShop(files, size) {
  const { inner, width, height } = pageLayout(size, border());
  const caption = captionText();
  state.printJob = {
    jpeg: files.find((f) => f.kind === "print").blob,
    preview: files.find((f) => f.kind === "preview").blob,
    size,
    inner: { x: inner.x / width, y: inner.y / height, w: inner.w / width, h: inner.h / height },
    title: caption || `Photomosaic of ${state.shapeOn ? shapeName(state.shape) : state.target.name.replace(/\.[a-z0-9]+$/i, "")}`,
    hidden: state.solved.hidden,
    tiling: state.solved.tiling,
    assigned: state.solved.assigned.slice(),
    tiles: state.tiles.slice(),
  };
  const dims = printDimensions(size);
  const cm = (mm) => Math.round(mm) / 10;
  els.printShopSize.textContent =
    `${cm(dims.widthMm)} × ${cm(dims.heightMm)} cm at ${dims.dpi} DPI, with a one-page print guide.` +
    (dims.nominal ? " A screen size has no paper size, so it is worked out at 300 DPI." : "");
  els.printShop.hidden = false;
}

function pdfLink(blob, filename, text, primary) {
  const url = URL.createObjectURL(blob);
  state.pdfUrls.push(url);
  els.pdfLinks.append(linkTo(url, blob, filename, text, primary));
}

async function makePdfs() {
  const job = state.printJob;
  if (isBusy() || !job) return;
  const controller = new AbortController();
  state.exporting = controller;
  clearPdfs();
  clearStopped();
  showError(els.exportError, "");
  const bleed = els.bleedCheck.checked;
  const names = pdfNames(job.size.filename, { bleed });
  announce("");
  let said = false;
  const step = async (text, pct) => {
    if (!said) announce(text);
    said = true;
    els.exportStatus.textContent = text;
    els.exportProgress.value = pct;
    await yieldToBrowser();
    controller.signal.throwIfAborted();
  };
  els.exportWrap.hidden = false;
  els.cancelExportBtn.hidden = false;
  refreshButtons();
  try {
    const options = { ...job, bleed, marks: bleed, printName: names.print };
    await step("Making the print PDF…", 5);
    const print = await artPdf(options);
    await step("Writing the print guide…", 20);
    const guide = await guidePdf(options);
    let key = null;
    if (els.keyCheck.checked) {
      await step("Making the photo key…", 30);
      key = await keyPdf({ ...options, onProgress: (done, total) => step(`Photo key: ${num(done)} of ${plural(total, "photo")}…`, 30 + (done / total) * 68) });
    }
    controller.signal.throwIfAborted();
    pdfLink(print, names.print, bleed ? "Print file · send this one (bleed and crop marks)" : "Print file · send this one", true);
    pdfLink(guide, names.guide, "Print guide · size, frame, paper and checklist");
    if (key) pdfLink(key, names.key, "Photo key · who is where");
    els.exportStatus.textContent = "Done. Your PDFs are ready below.";
    els.exportProgress.value = 100;
    els.pdfStatus.textContent = "Your PDFs are ready.";
    els.pdfStatus.hidden = false;
    announce("Your PDFs are ready.");
    els.cancelExportBtn.hidden = true;
  } catch (err) {
    els.exportWrap.hidden = true;
    if (controller.signal.aborted) {
      setPreviewStatus("Stopped. No PDFs were made.");
    } else {
      console.error(err);
      showError(els.exportError, `Couldn't make the PDF: ${messageOf(err)}`);
    }
  } finally {
    state.exporting = null;
    refreshButtons();
  }
}

// --- On the wall -----------------------------------------------------------
/** The whole page, border and caption included, at preview size. */
function wallPicture() {
  if (!state.previewCache) renderPreview();
  const frame = finishedFrame(state.previewCache);
  const page = layout();
  const scale = frame.W / page.inner.w;
  const canvas = makeCanvas(page.width * scale, page.height * scale);
  const ctx = canvas.getContext("2d");
  drawBorder(ctx, page, canvas.width, canvas.height);
  ctx.drawImage(frame.canvas, page.inner.x * scale, page.inner.y * scale, page.inner.w * scale, page.inner.h * scale);
  return canvas;
}

function wireWall() {
  for (const [id, { label }] of Object.entries(FRAME_COLOURS)) els.wallColour.append(new Option(label, id));
  for (const [id, { label }] of Object.entries(SCALE_GUIDES)) els.wallGuide.append(new Option(label, id));
  let picture = null;
  const draw = () => {
    const { wall } = state;
    els.wallGuideField.hidden = !wall;
    els.wallMatField.hidden = Boolean(wall);
    if (wall) {
      const guide = els.wallGuide.value;
      drawWallPiece(els.wallCanvas, picture, wall, { colour: els.wallColour.value, guide });
      els.wallCanvas.setAttribute("aria-label", `Your wall piece: ${wall.panelLabel}, with a ${guide} for size`);
      els.wallMeta.textContent = `${cmText(wall.outerWidthCm)} × ${cmText(wall.outerHeightCm)} cm in all, ${cmText(wall.gapCm)} cm between frames. ${els.wallNeeds.textContent}`;
      return;
    }
    els.wallCanvas.setAttribute("aria-label", "Your mosaic framed and hung above a sideboard");
    const dims = printDimensions(state.size);
    drawWall(els.wallCanvas, picture, {
      widthCm: dims.widthMm / 10, heightCm: dims.heightMm / 10, colour: els.wallColour.value, mat: els.wallMat.checked,
    });
    els.wallMeta.textContent = `${state.size.label} print above a 160 cm sideboard. Screen colours and paper differ a little.`;
  };
  els.wallBtn.addEventListener("click", async () => {
    await fontsReady;
    if (isBusy() || !hasCurrentSolution() || els.wallDialog.open) return;
    picture = wallPicture();
    draw();
    els.wallDialog.showModal();
  });
  els.wallColour.addEventListener("change", draw);
  els.wallMat.addEventListener("change", draw);
  els.wallGuide.addEventListener("change", draw);
  els.wallCloseBtn.addEventListener("click", () => els.wallDialog.close());
  els.wallDialog.addEventListener("click", (e) => e.target === els.wallDialog && els.wallDialog.close());
  els.wallDialog.addEventListener("close", () => {
    picture = null;
  });
}

// --- Reveal clip -----------------------------------------------------------
/** The mosaic on screen, as the clip draws it. */
function revealScene() {
  if (!state.previewCache) renderPreview();
  const { cols, rows, tiling, assigned } = state.solved;
  return {
    page: layout(),
    caption: state.caption,
    cols,
    rows,
    tiling,
    assigned,
    hidden: state.solved.hidden,
    tiles: state.tiles,
    base: finishedFrame(state.previewCache).canvas,
    finishCell: (bitmap, i, px) => detailCell(bitmap, tiling, i, px),
  };
}

function wireReveal() {
  const reveal = createRevealDialog(els, revealScene);
  els.revealBtn.hidden = !reveal.supported;
  els.revealOff.hidden = reveal.supported;
  els.revealBtn.addEventListener("click", () => {
    if (isBusy() || !hasCurrentSolution()) return;
    reveal.open();
  });
  return reveal;
}

// --- Saved work ------------------------------------------------------------
const SAVE_DELAY = 900;
const store = createProjectStore();
const saving = {
  offer: null, // what is waiting for Carry on or Start fresh
  checked: false,
  failed: false,
  forgotten: false,
  timer: 0,
  signature: "",
};

const ddmmyyyy = (ms) => {
  const d = new Date(ms);
  return [d.getDate(), d.getMonth() + 1, d.getFullYear()].map((n) => String(n).padStart(2, "0")).join("/");
};

function settings() {
  const { preset, orientation, detail, focus, blend, tint, borderStyle, borderMm, caption, fair, crop, wallOn, wallChoice, wallDetail } = state;
  const custom = { w: els.customW.value, h: els.customH.value, unit: els.customUnit.value, dpi: els.customDpi.value };
  const { shapeOn, shape } = state;
  const favourites = state.favourites.map(tileKey);
  return { preset, orientation, custom, detail, focus, blend, tint, borderStyle, borderMm, caption, fair, crop, wallOn, wallChoice, wallDetail, shapeOn, shape: { ...shape }, favourites, build: build.settings() };
}

/** What would be saved, in short, or "" while there is nothing settled to save. */
function saveSignature() {
  if (!saving.checked || saving.offer || saving.failed || saving.forgotten) return "";
  if (build.on ? !build.pattern : !state.target || !state.tiles.length) return "";
  if (isBusy() || state.solveActive || state.cropMoved) return "";
  const solved = hasCurrentSolution() ? state.solved.id : 0;
  // The photo by its own key: with Shape on, a new one leaves targetVersion alone.
  return JSON.stringify([settings(), state.photo?.key, state.targetVersion, state.tileVersion, solved, state.album?.link, state.isDemo]);
}

/** Save a moment after the last change. */
function scheduleSave() {
  // Working on without answering: nothing is saved, so say so.
  if (saving.offer && (build.on ? state.photo : state.target && state.tiles.length)) {
    showSaved("Not being saved yet. Choose Carry on or Start fresh at the top of the page.", false);
  }
  const signature = saveSignature();
  if (signature === saving.signature) return;
  clearTimeout(saving.timer);
  saving.timer = signature ? setTimeout(saveNow, SAVE_DELAY) : 0;
}

async function saveNow() {
  clearTimeout(saving.timer);
  saving.timer = 0;
  const signature = saveSignature();
  if (!signature || signature === saving.signature) return;
  saving.signature = signature;
  try {
    const project = serialise({
      target: state.photo ?? { key: NO_PHOTO, name: "", blob: new Blob([]), faces: [] },
      tiles: state.tiles,
      solved: hasCurrentSolution() ? state.solved : null,
      pins: state.pinsKey === pinKey() ? state.pins : null,
      settings: settings(),
      album: state.album,
      isDemo: state.isDemo,
    });
    const written = await store.save(project);
    // Forgotten while this save was in flight.
    if (saving.forgotten) return void (await store.forget());
    const left = state.tiles.length - project.record.tiles.length;
    showSaved(
      !written
        ? "The demo isn't saved, so your saved mosaic is left as it was."
        : left > 0
          ? `Saved on this device only. ${plural(left, "unused photo")} didn't fit in the ${BUDGET / 1024 / 1024} MB limit.`
          : "Saved on this device only.",
      written
    );
  } catch (err) {
    console.warn("Couldn't save the mosaic:", err?.name || err);
    saveFailed();
  }
}

/** Said once; after this the page carries on without saving. */
function saveFailed() {
  saving.failed = true;
  showSaved("This browser wouldn't save your mosaic (private browsing, or storage is full). Everything still works, but closing the page loses it.", false);
}

function showSaved(text, canForget) {
  // One row for both modes: it sits under whichever preview is showing.
  (build.on ? els.buildStatus : els.curateNote).after(els.savedRow);
  els.savedRow.hidden = false;
  els.savedText.textContent = text;
  els.forgetBtn.hidden = !canForget;
}

async function checkSaved() {
  try {
    saving.offer = await store.peek();
  } catch (err) {
    console.warn("Saved work isn't available:", err?.name || err);
    saving.failed = true;
  }
  saving.checked = true;
  if (saving.offer) {
    const kind = saving.offer.building ? "pattern" : "mosaic";
    const what = saving.offer.isDemo ? `the demo ${kind}` : `your ${kind}`;
    els.resumeText.textContent = `Carry on with ${what} from ${ddmmyyyy(saving.offer.savedAt)}?`;
    els.resumeBar.hidden = false;
    // A reload restores the old scroll position, which can leave the bar off screen.
    els.resumeBar.scrollIntoView({ block: "nearest" });
  }
  // Without storage, say so as soon as there is something to lose.
  if (saving.failed) showSaved("This browser can't save your mosaic, so closing the page loses it.", false);
  refreshButtons();
}

function closeOffer() {
  saving.offer = null;
  els.resumeBar.hidden = true;
  els.savedRow.hidden = true;
}

async function carryOn() {
  if (isBusy()) return;
  const own = !state.isDemo && (state.photo || state.tiles.length > 0);
  if (own && !window.confirm("Replace what is on screen with your saved mosaic?")) return;
  await runImport(async (signal) => {
    showPrep("Opening your saved mosaic…");
    const saved = await store.load();
    if (!saved) {
      closeOffer();
      throw new Error("That saved mosaic couldn't be opened. Start a new one.");
    }
    const photo = saved.target.key === NO_PHOTO ? null : await decodeImage(saved.target.blob);
    const open = async (tile) => {
      const bitmap = await createImageBitmap(tile.blob);
      try {
        // Saves from before mixed tile sizes hold a coarser signature.
        const lab = tile.lab.length === SIG_LENGTH ? tile.lab : tileSignature(bitmap);
        return { ...tile, lab, thumb: await makeThumb(bitmap) };
      } finally {
        bitmap.close();
      }
    };
    const loaded = await runPool(saved.tiles, 8, open, {
      signal,
      onDone: (done) => showPrep(`Opening photo ${num(done)} of ${num(saved.tiles.length)}`, (done / saved.tiles.length) * 100),
    });
    if (signal.aborted) {
      photo?.close();
      for (const tile of loaded) if (tile) closeIfPossible(tile.thumb);
      signal.throwIfAborted();
    }
    if (photo) saved.target.faces ??= await detectFaces(photo.drawable, photo.width, photo.height);
    // The shape's font has to be there before the mosaic can be put back.
    const { shapeOn, shape } = saved.settings;
    saved.font = shapeOn && shape.kind === "text" ? await loadFont(shape.font) : null;
    applySaved(saved, photo, loaded);
    closeOffer();
    showSaved("Saved on this device only.", true);
  });
}

function savedWall({ wallOn, wallChoice, wallDetail }) {
  try {
    return { wallOn: Boolean(wallOn), wallChoice: checkWall(wallChoice), wallDetail: wallDetail > 0 ? wallDetail : null };
  } catch {
    return { wallOn: false, wallChoice: { ...WALL_DEFAULTS }, wallDetail: null };
  }
}

/** Put the studio back as it was, without matching again when the mosaic is intact. */
function applySaved(saved, photo, loaded) {
  const s = saved.settings;
  clearLibrary();
  clearOutputs();
  els.exportWrap.hidden = true;
  Object.assign(state, {
    preset: s.preset, orientation: s.orientation, detail: s.detail, blend: s.blend, tint: s.tint,
    // A mosaic saved before there was a choice was even, so it comes back just as it was.
    focus: FOCUS_MODES.includes(s.focus) ? s.focus : "even",
    borderStyle: s.borderStyle, borderMm: s.borderMm, caption: s.caption, fair: s.fair,
    // Nothing about walls in a save from before there were any: one frame, as it was.
    ...savedWall(s),
  });
  fillWallFields();
  els.presetSelect.value = s.preset;
  els.orientationSelect.value = s.orientation;
  els.customW.value = s.custom.w;
  els.customH.value = s.custom.h;
  els.customUnit.value = s.custom.unit;
  els.customDpi.value = s.custom.dpi;
  els.blendRange.value = s.blend;
  els.tintRange.value = s.tint;
  els.borderSelect.value = s.borderStyle;
  els.borderRange.value = s.borderMm;
  els.borderOut.textContent = `${s.borderMm} mm`;
  els.captionInput.value = s.caption;
  els.fairCheck.checked = s.fair;

  state.shapeOn = Boolean(s.shapeOn);
  state.shape = { ...SHAPE_DEFAULTS, ...s.shape };
  state.polys = state.shapeOn ? shapePolys(state.shape, saved.font) : null;
  state.polysKey = state.shapeOn ? geometryOf(state.shape) : "";
  fillShapeFields();
  setTarget(photo && {
    name: saved.target.name,
    key: saved.target.key,
    blob: saved.target.blob,
    bitmap: photo.drawable,
    width: photo.width,
    height: photo.height,
    faces: saved.target.faces,
    close: photo.close,
  });
  const intact = loaded.every(Boolean);
  state.tiles = loaded.filter(Boolean);
  state.favourites = (s.favourites ?? []).map((key) => state.tiles.find((t) => tileKey(t) === key)).filter(Boolean);
  syncTarget();
  showShapeFields();
  state.crop = s.crop;
  state.tileVersion++;
  recomputeGroups();
  state.isDemo = saved.isDemo;
  build.restore(s.build);
  setBuildOn(Boolean(s.build?.on));
  state.album = saved.album;
  if (saved.album) els.albumLink.value = saved.album.link;

  applySize("");
  // Pins were saved against the tile objects as they were read, so match by key.
  const byKey = new Map(state.tiles.map((t) => [t.key, t]));
  for (const [cell, pin] of saved.pins) {
    const tile = byKey.get(pin.tile.key);
    if (tile) state.pins.set(cell, { tile, tried: new Set([...pin.tried].map((t) => byKey.get(t.key)).filter(Boolean)) });
  }
  state.pinsKey = pinKey();

  const { cols, rows } = grid();
  const s2 = saved.solved;
  if (intact && s2 && s2.cols === cols && s2.rows === rows) {
    stopSolve();
    const look = lookNow();
    const plan = look && tilePlan(look, s2.tiling);
    const usage = new Array(state.tiles.length).fill(0);
    s2.assigned.forEach((t, i) => {
      if (!plan?.hidden[i]) usage[t]++;
    });
    let cellLabs;
    if (plan) {
      const labs = new Float32Array(state.tiles.length * SIG_LENGTH);
      state.tiles.forEach((tile, t) => labs.set(tile.lab, t * SIG_LENGTH));
      cellLabs = shapeCellLabs(plan.inside, labs, SIG_LENGTH, showsPhoto() ? buildCellLabs(s2.tiling) : null);
    } else {
      cellLabs = buildCellLabs(s2.tiling);
    }
    state.solved = {
      id: ++state.solveDoneSeq, key: currentSolveKey(), cols, rows, tiling: s2.tiling,
      assigned: s2.assigned, usage, cellLabs, hidden: plan?.hidden ?? null,
    };
    state.previewCache = null;
    renderPreview();
  }
  updateLibraryStats();
  refreshPlaceholder();
}

async function forgetSaved() {
  if (!window.confirm("Delete the saved copy of this mosaic from this device?")) return;
  clearTimeout(saving.timer);
  saving.forgotten = true;
  saving.signature = "";
  try {
    await store.forget();
    showSaved("Forgotten. The saved copy is deleted, and what's on screen is no longer saved.", false);
  } catch (err) {
    console.warn("Couldn't delete the saved mosaic:", err?.name || err);
    showSaved("Couldn't delete the saved copy. Clear this site's data in your browser's settings.", true);
  }
}

function wireSaved() {
  els.resumeBtn.addEventListener("click", carryOn);
  // The old save stays until a new mosaic replaces it.
  els.freshBtn.addEventListener("click", () => {
    closeOffer();
    refreshButtons();
  });
  els.forgetBtn.addEventListener("click", forgetSaved);
  // Phones may drop a hidden tab without warning, so don't wait out the delay.
  document.addEventListener("visibilitychange", () => document.hidden && saving.timer && saveNow());
}

// --- Build it ---------------------------------------------------------------
/** Swap the mosaic's preview and panels for the pattern's, or back. */
function setBuildOn(on) {
  els[on ? "make-build" : "make-mosaic"].checked = true;
  build.show(on);
  els.stage.hidden = els.step2.hidden = els.mosaicPanel.hidden = on;
  if (!els.savedRow.hidden) (on ? els.buildStatus : els.curateNote).after(els.savedRow);
  showShapeFields();
  refreshButtons();
  if (!on && state.view.scale > 1) redrawSoon();
}

function wireBuild() {
  build = createBuildStudio(els, { getPhoto: () => state.photo, linkTo, onChange: refreshButtons });
  for (const on of [false, true]) els[on ? "make-build" : "make-mosaic"].addEventListener("change", () => setBuildOn(on));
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
    invalidateOutputs();
    onChange();
  });
}

// --- Explorable file -------------------------------------------------------
/** The mosaic on screen, as the explorable file is packed from it. */
function exploreScene() {
  const caption = captionText();
  return {
    title: exploreTitle(caption),
    caption,
    page: layout(),
    tiling: state.solved.tiling,
    assigned: state.solved.assigned.slice(),
    tiles: state.tiles.slice(),
    target: state.target,
    crop: state.crop,
    blend: blendNow(),
    tint: tintNow(),
    shape: lookNow(),
  };
}

function wireExplore() {
  const explore = createExploreDialog(els, exploreScene);
  els.exploreBtn.addEventListener("click", () => {
    if (isBusy() || !hasCurrentSolution()) return;
    explore.open();
  });
}

// --- Gift ------------------------------------------------------------------
/** Set only when this site's server offers private links (and perhaps extras). */
let giftLinks = null;

async function loadGiftLinks(reveal) {
  try {
    const res = await fetch("api/config", { headers: { accept: "application/json" } });
    const config = res.ok ? await res.json() : null;
    if (!config?.giftLinks) return;
    const { createGiftLinks } = await import("./gift-link.js");
    giftLinks = createGiftLinks(config, {
      openBigReveal: () => {
        els.giftDialog.close();
        if (!isBusy() && hasCurrentSolution()) reveal.open({ scale: 2 });
      },
    });
  } catch {
    /* A plain static site: there are no links to offer. */
  }
}

function wireGift() {
  const gift = createGiftDialog(els, exploreScene, () => giftLinks);
  els.giftBtn.addEventListener("click", () => {
    if (isBusy() || !hasCurrentSolution()) return;
    gift.open();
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
    const before = currentSolveKey();
    state.preset = els.presetSelect.value;
    state.crop = CENTRED;
    state.cropMoved = false;
    if (PRESETS.find((p) => p.id === state.preset)?.group === "Screen") state.borderStyle = els.borderSelect.value = "none";
    applySize(before);
  });
  els.orientationSelect.addEventListener("change", () => {
    const before = currentSolveKey();
    state.orientation = els.orientationSelect.value;
    state.crop = CENTRED;
    state.cropMoved = false;
    applySize(before);
  });
  for (const kind of ["one", "wall"]) {
    els[`kind-${kind}`].addEventListener("change", () => {
      const before = currentSolveKey();
      state.wallOn = kind === "wall";
      fillWallFields(); // drops anything half typed
      state.crop = CENTRED;
      state.cropMoved = false;
      applySize(before);
    });
  }
  for (const id of ["wallLayout", "wallPanel", "wallTurn"]) {
    els[id].addEventListener("change", () => {
      const before = currentSolveKey();
      state.wallDetail = null; // another size wants another number of tiles
      state.crop = CENTRED;
      state.cropMoved = false;
      applySize(before);
    });
  }
  for (const id of ["wallGap", "wallEdge"]) els[id].addEventListener("change", () => applySize());
  els.wallFormat.addEventListener("change", () => {
    updateControlLabels();
    dropWallFiles();
  });
  els.wallBleed.addEventListener("change", dropWallFiles);

  for (const el of [els.customW, els.customH, els.customUnit, els.customDpi]) el.addEventListener("change", () => applySize());

  els.borderSelect.addEventListener("change", () => {
    state.borderStyle = els.borderSelect.value;
    frameChanged();
  });
  els.borderRange.addEventListener("input", () => {
    state.borderMm = Number(els.borderRange.value);
    els.borderOut.textContent = `${state.borderMm} mm`;
    frameChanged(180);
  });
  els.captionInput.addEventListener("input", () => {
    state.caption = els.captionInput.value;
    invalidateOutputs();
    renderPreview();
  });

  els.detailRange.addEventListener("input", () => {
    state[state.wall ? "wallDetail" : "detail"] = Number(els.detailRange.value);
    updateControlLabels();
    invalidateOutputs();
    scheduleSolve(180);
  });
  for (const mode of FOCUS_MODES) {
    els[`focus-${mode}`].addEventListener("change", () => {
      state.focus = mode;
      updateControlLabels();
      invalidateOutputs();
      scheduleSolve();
    });
  }
  wireRange(els.blendRange, "blend", requestPreviewRender);
  wireRange(els.tintRange, "tint", requestPreviewRender);
  els.fairCheck.addEventListener("change", () => {
    state.fair = els.fairCheck.checked;
    invalidateOutputs();
    scheduleSolve();
  });
  els.showTargetBtn.addEventListener("click", () => {
    commitCrop();
    state.showTarget = !state.showTarget;
    refreshButtons();
    if (!state.showTarget && state.solveActive) showPlaceholder("Matching photos…", { pct: 0, action: "Cancel" });
    else if (!state.showTarget && !hasCurrentSolution()) {
      if (state.solveStopped) showPlaceholder("Matching stopped.", { action: "Match again" });
      else refreshPlaceholder();
    }
    renderPreview();
  });
  els.exportBtn.addEventListener("click", () => exportFiles());
  els.fitDpiBtn.addEventListener("click", () => exportFiles(state.fittedDpi));
  els.cancelExportBtn.addEventListener("click", () => {
    if (!state.exporting) return;
    state.exporting.abort();
    refreshButtons();
  });

  wireViewer();
  wireShape();
  wireSaved();
  loadGiftLinks(wireReveal());
  wireGift();
  wireWall();
  wireExplore();
  els.pdfBtn.addEventListener("click", makePdfs);
  els.bleedCheck.addEventListener("change", clearPdfs);
  els.keyCheck.addEventListener("change", clearPdfs);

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
  for (const l of LAYOUTS) els.wallLayout.append(new Option(l.label, l.id));
  for (const p of PANEL_SIZES) els.wallPanel.append(new Option(p.label, p.id));
  fillWallFields();
}

if (typeof Worker === "function" && typeof createImageBitmap === "function" && typeof AbortSignal.timeout === "function") {
  announce = announcer(document.body);
  keepFocus();
  for (const output of document.querySelectorAll("output")) output.setAttribute("aria-live", "off"); // the slider says it
  fillPresets();
  wireBuild();
  wireUi();
  showShapeFields();
  applySize();
  refreshPlaceholder();
  checkSaved();
  els.unsupported.hidden = true;
} else {
  els.studio.hidden = true;
}
