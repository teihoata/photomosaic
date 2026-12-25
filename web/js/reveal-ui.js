/**
 * The reveal clip dialog: pick a starting tile, render the pull-back onto a
 * canvas frame by frame, record it, and offer the file. All on this device.
 */
import { announcer } from "./a11y.js";
import { closeIfPossible, makeCanvas, yieldToBrowser } from "./imaging.js";
import { MONO_FONT, drawCaption, whenFontReady } from "./layout.js";
import { hitTile, nearestShown, stepTile, tileAtUnit, tileRect, tilesIn, usualCell } from "./tiling.js";
import { FIT } from "./viewer.js";
import {
  FPS, MARK_STRIP, SHAPES, cameraAt, chooseClipType, countFrames, defaultCell, endView, frameCount, levelFor, levelPlan,
  lostFrames, startView, viewRect,
} from "./reveal.js";

const BACKDROP = "#141414";
const SITE = "mosaic.marcusball.nz";

export function clipSupport(big = false) {
  if (typeof MediaRecorder !== "function" || typeof HTMLCanvasElement.prototype.captureStream !== "function") return null;
  return chooseClipType(MediaRecorder.isTypeSupported?.bind(MediaRecorder), big);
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
  ctx.font = `26px ${MONO_FONT}`;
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
    const { tiling, assigned, tiles } = scene;
    const { per } = tiling;
    // A row of usual tiles at a time, so only a few photos are ever decoded at
    // once. Larger tiles hang over the edges and are drawn with the first row they touch.
    const drawn = new Set();
    for (let r = r0; r <= r1; r++) {
      signal.throwIfAborted();
      const row = tilesIn(tiling, c0 * per, (c1 + 1) * per - 1, r * per, (r + 1) * per - 1).filter((i) => !drawn.has(i));
      const bitmaps = new Map();
      try {
        await Promise.all(
          [...new Set(row.map((i) => tiles[assigned[i]]))].map(async (tile) => bitmaps.set(tile, await createImageBitmap(tile.blob)))
        );
        for (const i of row) {
          drawn.add(i);
          const cell = scene.finishCell(bitmaps.get(tiles[assigned[i]]), i, (px * tiling.sizes[i]) / per);
          ctx.drawImage(cell, (tiling.xs[i] / per - c0) * px, (tiling.ys[i] / per - r0) * px);
          release(cell);
        }
      } finally {
        for (const bitmap of bitmaps.values()) closeIfPossible(bitmap);
      }
      done += c1 - c0 + 1;
      onProgress(done / total);
      await yieldToBrowser();
    }
  }
}

/** Draw every frame in turn and record them. A slow frame is waited for, never skipped. */
async function record(canvas, type, total, draw, signal, onProgress, bitrate = 8_000_000) {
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
    recorder = new MediaRecorder(stream, { mimeType: type.mimeType, videoBitsPerSecond: bitrate });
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
 *   tiling, base (the finished preview), tiles, assigned, finishCell(bitmap, i, px)
 */
export function createRevealDialog(els, scene) {
  const type = clipSupport();
  const announce = announcer(els.revealDialog);
  let current = null;
  let cell = 0;
  let job = null; // AbortController while a clip is being made
  let file = null;
  let url = "";
  let scale = 1; // 2 makes a 4K clip

  const show = (part) => {
    for (const el of [els.revealSetup, els.revealWork, els.revealDone]) el.hidden = el !== part;
  };
  const say = (text) => {
    els.revealError.textContent = text;
    els.revealError.hidden = !text;
  };

  const stopped = (text) => {
    els.revealStopped.textContent = text;
    els.revealStopped.hidden = !text;
    if (text) announce(text);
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
    const { page, tiling, tiles, assigned } = current;
    const canvas = els.revealPick;
    const width = 720;
    const shape = { width, height: Math.round((width * page.height) / page.width) };
    canvas.width = shape.width;
    canvas.height = shape.height;
    const ctx = canvas.getContext("2d");
    drawView(ctx, shape, { cx: page.width / 2, cy: page.height / 2, w: page.width }, current);
    const scale = width / page.width;
    const [x, y, w, h] = ((r) => [r.x, r.y, r.w, r.h].map((n) => n * scale))(tileRect(tiling, cell, page.inner));
    for (const [colour, line] of [["#141414", 8], ["#ffffff", 4]]) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = line;
      ctx.strokeRect(x - 3, y - 3, w + 6, h + 6);
    }
    URL.revokeObjectURL(els.revealTile.src);
    els.revealTile.src = URL.createObjectURL(tiles[assigned[cell]].blob);
  }

  function pickAt(e) {
    const { page, tiling } = current;
    const box = els.revealPick.getBoundingClientRect();
    const { x, y, w, h } = page.inner;
    const inner = { x: x / page.width, y: y / page.height, w: w / page.width, h: h / page.height };
    const hit = hitTile(tiling, FIT, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height, inner);
    if (hit < 0 || current.hidden?.[hit]) return;
    cell = hit;
    drawPicker();
  }

  function pickByKey(e) {
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!move) return;
    e.preventDefault();
    // Carry on over blank tiles to the next one with a photo, if there is one that way.
    let next = cell;
    do {
      const from = next;
      next = stepTile(current.tiling, from, ...move);
      if (next === from) return;
    } while (current.hidden?.[next]);
    cell = next;
    drawPicker();
    const at = usualCell(current.tiling, cell);
    announce(`Row ${Math.floor(at / current.cols) + 1}, column ${(at % current.cols) + 1}`);
  }

  async function make() {
    if (job) return;
    const controller = new AbortController();
    job = controller;
    const { signal } = controller;
    // The camera is worked out at the usual size, so a 4K clip frames the same.
    const base = SHAPES[els.revealShape.value];
    const shape = { width: base.width * scale, height: base.height * scale };
    const marked = els.revealMark.checked;
    const total = frameCount(Number(els.revealLength.value));
    const scene = current;
    const { page, cols, rows } = scene;
    const start = startView(page, cols, rows, usualCell(scene.tiling, cell), base);
    const end = endView(page, base, marked ? MARK_STRIP : 0);
    const atlases = new Map();
    const canvas = els.revealStage;
    const progress = (text, share) => {
      announce(text);
      els.revealStatus.textContent = text;
      els.revealProgress.value = share * 100;
    };
    discardClip();
    say("");
    stopped("");
    show(els.revealWork);
    try {
      canvas.width = shape.width;
      canvas.height = shape.height;
      const ctx = canvas.getContext("2d");
      progress("Getting the tiles sharp…", 0);
      await Promise.all([whenFontReady(), whenFontReady(MONO_FONT)]);
      await buildAtlases(levelPlan(page, cols, rows, start, end, shape), scene, atlases, signal, (n) => progress("Getting the tiles sharp…", n * 0.3));
      const draw = (i) => {
        drawView(ctx, shape, cameraAt(i, total, start, end), scene, atlases);
        if (!marked) return;
        ctx.save();
        ctx.scale(scale, scale);
        drawMark(ctx, base);
        ctx.restore();
      };
      const blob = await record(canvas, (scale > 1 && clipSupport(true)) || type, total, draw, signal, (n) => progress("Recording. Keep this page open…", 0.3 + n * 0.7), 8_000_000 * scale * scale);
      const kept = countFrames(new Uint8Array(await blob.arrayBuffer()));
      signal.throwIfAborted();
      els.revealChoppy.hidden = !lostFrames(kept, total);
      const ext = blob.type === "video/mp4" ? "mp4" : "webm";
      file = new File([blob], `mosaic-reveal${scale > 1 ? "-4k" : ""}.${ext}`, { type: blob.type });
      url = URL.createObjectURL(blob);
      els.revealVideo.src = url;
      els.revealDownload.href = url;
      els.revealDownload.download = file.name;
      els.revealMeta.textContent = `${ext.toUpperCase()} · ${shape.width} × ${shape.height} · ${(blob.size / 1048576).toFixed(1)} MB`;
      els.revealShare.hidden = !navigator.canShare?.({ files: [file] });
      show(els.revealDone);
      announce(els.revealMeta.textContent);
    } catch (err) {
      if (!signal.aborted) {
        console.error(err);
        say("Couldn't make the clip. Close other tabs and try again, or try the square shape.");
      } else if (els.revealDialog.open && els.revealError.hidden) {
        stopped("Stopped. No clip was made."); // a hidden page has said why already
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
    async open({ scale: wanted = 1 } = {}) {
      if (!type) return;
      await whenFontReady();
      if (els.revealDialog.open) return;
      scale = wanted;
      current = scene();
      const { cols, rows, tiling } = current;
      const start = defaultCell(cols, rows);
      cell = nearestShown(tiling, current.hidden, tileAtUnit(tiling, (start % cols) * tiling.per, Math.floor(start / cols) * tiling.per));
      say("");
      stopped("");
      show(els.revealSetup);
      drawPicker();
      els.revealDialog.showModal();
    },
  };
}
