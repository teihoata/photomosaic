/**
 * The reveal clip dialog: pick a starting tile, render the pull-back onto a
 * canvas frame by frame, record it, and offer the file. All on this device.
 */
import { closeIfPossible, makeCanvas, yieldToBrowser } from "./imaging.js";
import { drawCaption } from "./layout.js";
import {
  FPS, MARK_STRIP, SHAPES, cameraAt, chooseClipType, defaultCell, endView, frameCount, levelFor, levelPlan,
  startView, viewRect,
} from "./reveal.js";

const BACKDROP = "#141414";
const SITE = "mosaic.marcusball.nz";

export function clipSupport() {
  if (typeof MediaRecorder !== "function" || typeof HTMLCanvasElement.prototype.captureStream !== "function") return null;
  return chooseClipType(MediaRecorder.isTypeSupported?.bind(MediaRecorder));
}

const release = (canvas) => {
  canvas.width = 0;
  canvas.height = 0;
};

/** The page as the camera sees it: border and caption, mosaic, then sharper tiles. */
function drawView(ctx, shape, view, scene, atlases) {
  const { page, caption, base, cols, rows } = scene;
  const { inner } = page;
  const rect = viewRect(view, shape);
  const scale = shape.width / rect.w;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = BACKDROP;
  ctx.fillRect(0, 0, shape.width, shape.height);
  ctx.setTransform(scale, 0, 0, scale, -rect.x * scale, -rect.y * scale);
  if (page.style !== "none") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, page.width, page.height);
    drawCaption(ctx, page.caption, caption);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(base, inner.x, inner.y, inner.w, inner.h);
  const level = levelFor((inner.w / cols) * scale);
  const atlas = level && atlases?.get(level.px);
  if (atlas) {
    const w = inner.w / cols;
    const h = inner.h / rows;
    ctx.drawImage(atlas.canvas, inner.x + atlas.c0 * w, inner.y + atlas.r0 * h, (atlas.c1 - atlas.c0 + 1) * w, (atlas.r1 - atlas.r0 + 1) * h);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function drawMark(ctx, shape) {
  ctx.save();
  ctx.font = '26px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const w = ctx.measureText(SITE).width + 32;
  const y = shape.height - MARK_STRIP / 2;
  ctx.fillStyle = "rgba(20,20,20,0.72)";
  ctx.fillRect((shape.width - w) / 2, y - 21, w, 42);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(SITE, shape.width / 2, y);
  ctx.restore();
}

/** Finish the tiles each sharpness level needs into one canvas per level. */
async function buildAtlases(plan, scene, atlases, signal, onProgress) {
  const total = plan.reduce((n, p) => n + (p.c1 - p.c0 + 1) * (p.r1 - p.r0 + 1), 0);
  let done = 0;
  for (const level of plan) {
    const { px, c0, c1, r0, r1 } = level;
    const canvas = makeCanvas((c1 - c0 + 1) * px, (r1 - r0 + 1) * px);
    atlases.set(px, { ...level, canvas });
    const ctx = canvas.getContext("2d");
    for (let r = r0; r <= r1; r++) {
      signal.throwIfAborted();
      const row = [];
      for (let c = c0; c <= c1; c++) row.push(scene.tiles[scene.assigned[r * scene.cols + c]]);
      // A row's photos at a time, so only a few are ever decoded at once.
      const bitmaps = new Map();
      try {
        await Promise.all(
          [...new Set(row)].map(async (tile) => bitmaps.set(tile, await createImageBitmap(tile.blob)))
        );
        row.forEach((tile, n) => {
          const cell = scene.finishCell(bitmaps.get(tile), c0 + n, r, px);
          ctx.drawImage(cell, n * px, (r - r0) * px);
          release(cell);
        });
      } finally {
        for (const bitmap of bitmaps.values()) closeIfPossible(bitmap);
      }
      done += row.length;
      onProgress(done / total);
      await yieldToBrowser();
    }
  }
}

/** Draw every frame in turn and record them. A slow frame is waited for, never skipped. */
async function record(canvas, type, total, draw, signal, onProgress) {
  draw(0);
  // Hand over each frame as it is drawn, where the browser allows, so none is missed.
  let stream = canvas.captureStream(0);
  let track = stream.getVideoTracks()[0];
  if (typeof track.requestFrame !== "function") {
    track.stop();
    stream = canvas.captureStream(FPS);
    track = null;
  }
  const chunks = [];
  let recorder = null;
  try {
    recorder = new MediaRecorder(stream, { mimeType: type.mimeType, videoBitsPerSecond: 8_000_000 });
    let failed = null;
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onerror = (e) => (failed = e.error || new Error("Recording failed."));
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    let due = performance.now();
    for (let i = 0; i < total; i++) {
      signal.throwIfAborted();
      if (failed) throw failed;
      draw(i);
      track?.requestFrame();
      onProgress((i + 1) / total);
      due = Math.max(due + 1000 / FPS, performance.now());
      await new Promise((resolve) => setTimeout(resolve, due - performance.now()));
    }
    recorder.stop();
    await stopped;
    signal.throwIfAborted();
    if (failed) throw failed;
    const blob = new Blob(chunks, { type: type.mimeType.split(";")[0] });
    if (!blob.size) throw new Error("This browser recorded an empty video.");
    return blob;
  } finally {
    if (recorder && recorder.state !== "inactive") recorder.stop();
    for (const track of stream.getTracks()) track.stop();
  }
}

/**
 * @param {Record<string, HTMLElement>} els the page's elements by id
 * @param {() => object} scene what is on screen: page, caption, cols, rows,
 *   base (the finished preview), tiles, assigned, finishCell(bitmap, c, r, px)
 */
export function createRevealDialog(els, scene) {
  const type = clipSupport();
  let current = null;
  let cell = 0;
  let job = null; // AbortController while a clip is being made
  let file = null;
  let url = "";

  const show = (part) => {
    for (const el of [els.revealSetup, els.revealWork, els.revealDone]) el.hidden = el !== part;
  };
  const say = (text) => {
    els.revealError.textContent = text;
    els.revealError.hidden = !text;
  };

  function discardClip() {
    els.revealVideo.removeAttribute("src");
    els.revealVideo.load();
    if (url) URL.revokeObjectURL(url);
    url = "";
    file = null;
    els.revealDownload.removeAttribute("href");
  }

  function drawPicker() {
    const { page, cols, rows, tiles, assigned } = current;
    const canvas = els.revealPick;
    const width = 720;
    const shape = { width, height: Math.round((width * page.height) / page.width) };
    canvas.width = shape.width;
    canvas.height = shape.height;
    const ctx = canvas.getContext("2d");
    drawView(ctx, shape, { cx: page.width / 2, cy: page.height / 2, w: page.width }, current);
    const scale = width / page.width;
    const w = (page.inner.w / cols) * scale;
    const h = (page.inner.h / rows) * scale;
    const x = page.inner.x * scale + (cell % cols) * w;
    const y = page.inner.y * scale + Math.floor(cell / cols) * h;
    for (const [colour, line] of [["#141414", 8], ["#ffffff", 4]]) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = line;
      ctx.strokeRect(x - 3, y - 3, w + 6, h + 6);
    }
    URL.revokeObjectURL(els.revealTile.src);
    els.revealTile.src = URL.createObjectURL(tiles[assigned[cell]].blob);
  }

  function pickAt(e) {
    const { page, cols, rows } = current;
    const box = els.revealPick.getBoundingClientRect();
    const c = Math.floor(((((e.clientX - box.left) / box.width) * page.width - page.inner.x) / page.inner.w) * cols);
    const r = Math.floor(((((e.clientY - box.top) / box.height) * page.height - page.inner.y) / page.inner.h) * rows);
    if (c < 0 || c >= cols || r < 0 || r >= rows) return;
    cell = r * cols + c;
    drawPicker();
  }

  function pickByKey(e) {
    const { cols, rows } = current;
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!move) return;
    e.preventDefault();
    const c = Math.min(cols - 1, Math.max(0, (cell % cols) + move[0]));
    const r = Math.min(rows - 1, Math.max(0, Math.floor(cell / cols) + move[1]));
    cell = r * cols + c;
    drawPicker();
  }

  async function make() {
    if (job) return;
    const controller = new AbortController();
    job = controller;
    const { signal } = controller;
    const shape = SHAPES[els.revealShape.value];
    const marked = els.revealMark.checked;
    const total = frameCount(Number(els.revealLength.value));
    const scene = current;
    const { page, cols, rows } = scene;
    const start = startView(page, cols, rows, cell, shape);
    const end = endView(page, shape, marked ? MARK_STRIP : 0);
    const atlases = new Map();
    const canvas = els.revealStage;
    const progress = (text, share) => {
      els.revealStatus.textContent = text;
      els.revealProgress.value = share * 100;
    };
    discardClip();
    say("");
    show(els.revealWork);
    try {
      canvas.width = shape.width;
      canvas.height = shape.height;
      const ctx = canvas.getContext("2d");
      progress("Getting the tiles sharp…", 0);
      await buildAtlases(levelPlan(page, cols, rows, start, end, shape), scene, atlases, signal, (n) => progress("Getting the tiles sharp…", n * 0.3));
      const draw = (i) => {
        drawView(ctx, shape, cameraAt(i, total, start, end), scene, atlases);
        if (marked) drawMark(ctx, shape);
      };
      const blob = await record(canvas, type, total, draw, signal, (n) => progress("Recording. Keep this page open…", 0.3 + n * 0.7));
      file = new File([blob], `mosaic-reveal.${type.ext}`, { type: blob.type });
      url = URL.createObjectURL(blob);
      els.revealVideo.src = url;
      els.revealDownload.href = url;
      els.revealDownload.download = file.name;
      els.revealMeta.textContent = `${type.ext.toUpperCase()} · ${shape.width} × ${shape.height} · ${(blob.size / 1048576).toFixed(1)} MB`;
      els.revealShare.hidden = !navigator.canShare?.({ files: [file] });
      show(els.revealDone);
    } catch (err) {
      if (!signal.aborted) {
        console.error(err);
        say("Couldn't make the clip. Close other tabs and try again, or try the square shape.");
      }
      if (els.revealDialog.open) show(els.revealSetup);
    } finally {
      for (const atlas of atlases.values()) release(atlas.canvas);
      release(canvas);
      job = null;
    }
  }

  const stop = () => job?.abort();

  els.revealMakeBtn.addEventListener("click", make);
  els.revealCancelBtn.addEventListener("click", stop);
  els.revealCloseBtn.addEventListener("click", () => els.revealDialog.close());
  els.revealAgainBtn.addEventListener("click", () => {
    discardClip();
    show(els.revealSetup);
  });
  els.revealDialog.addEventListener("close", () => {
    stop();
    discardClip();
    release(els.revealPick);
    current = null;
  });
  els.revealPick.addEventListener("click", pickAt);
  els.revealPick.addEventListener("keydown", pickByKey);
  // A hidden tab stops drawing, which would leave a frozen stretch in the clip.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden || !job) return;
    stop();
    say("Stopped, because the page was hidden. Nothing was kept. Keep it open while the clip is made.");
  });
  // A recorded WebM doesn't say how long it is until it has been searched to the end.
  els.revealVideo.addEventListener("loadedmetadata", () => {
    const video = els.revealVideo;
    if (video.duration !== Infinity) return;
    video.addEventListener("durationchange", () => (video.currentTime = 0), { once: true });
    video.currentTime = 1e9;
  });
  els.revealShare.addEventListener("click", async () => {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err.name !== "AbortError") say("Sharing didn't work here. Use Download instead.");
    }
  });

  return {
    supported: Boolean(type),
    open() {
      if (!type) return;
      current = scene();
      cell = defaultCell(current.cols, current.rows);
      say("");
      show(els.revealSetup);
      drawPicker();
      els.revealDialog.showModal();
    },
  };
}
