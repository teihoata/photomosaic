/**
 * The viewer inside an explorable mosaic file. It is bundled into the file by
 * explore-pack.js and runs there with no server and no network.
 *
 * The camera is a viewer.js view over a "world" with the screen's shape, in
 * which the page is centred, so the studio's zoom and hit-testing maths apply.
 */
import { FIT, clampView, panBy, reveal, visibleCells, zoomAt } from "./viewer.js";
import { evenTiling, hitTile, tileAtUnit, tileRect, tilesIn, unpackTiling } from "./tiling.js";
import { drawCaption, whenFontReady } from "./layout.js";
import { finishCellData } from "./imaging.js";
import { hiddenTiles, paintShape } from "./shape-paint.js";
import { attachGestures } from "./gestures.js";
import { chooseGoal, hintCircle, tilesShowing, warmth } from "./explore-game.js";

/** Under this many screen pixels a tap zooms in first: the tile is too small to mean it. */
const TAP_PX = 22;
const MAX_IMAGES = 400;
/** Finished tiles kept, in pixels: about 48 MB, which an older phone can spare. */
const MAX_CELL_PIXELS = 12e6;

export function startExplorer(doc) {
  const $ = (id) => doc.getElementById(id);
  const data = JSON.parse($("data").textContent);
  const still = $("still");
  const canvas = $("view");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { page } = data;
  const tiling = data.tiling ? unpackTiling(data.cols, data.rows, data.tiling) : evenTiling(data.cols, data.rows);

  const win = doc.defaultView;
  let view = FIT;
  let max = 8;
  let inner = { x: 0, y: 0, w: 1, h: 1 };
  let sheet = inner; // the page inside the world
  let box = { w: 1, h: 1 };
  let frame = 0;
  let cursor = -1;
  // A shape mosaic leaves some tiles blank: they hold no photo to look at or find.
  const hidden = data.shape ? hiddenTiles(data.shape, tiling) : null;

  // Until the typeface is ready, the caption already in the still picture shows.
  let lettering = false;
  whenFontReady(undefined, doc.fonts).then(() => {
    lettering = true;
    redraw();
  });

  // --- Pictures -------------------------------------------------------------
  const images = new Map(); // photo -> Image, oldest first
  const cells = new Map(); // "tile|size" -> finished canvas
  let cellPixels = 0;
  let loading = 0;

  function photoImage(i) {
    let image = images.get(i);
    if (image) return image.ready ? image : null;
    if (loading >= 24) return null;
    image = new win.Image();
    loading++;
    image.onload = () => {
      loading--;
      image.ready = true;
      redraw();
    };
    image.onerror = () => loading--;
    image.src = data.photos[i].t;
    images.set(i, image);
    if (images.size > MAX_IMAGES) images.delete(images.keys().next().value);
    return null;
  }

  let target = null;
  const targetImage = new win.Image();
  targetImage.onload = () => {
    target = targetImage;
    redraw();
  };
  targetImage.src = data.target;

  const scratch = doc.createElement("canvas");

  /** One tile at `n` pixels, tinted and blended exactly as the studio does it. */
  function finishCell(tile, image, n) {
    const out = doc.createElement("canvas");
    out.width = out.height = n;
    const mctx = out.getContext("2d", { willReadFrequently: true });
    mctx.imageSmoothingQuality = "high";
    mctx.drawImage(image, 0, 0, n, n);
    scratch.width = scratch.height = n;
    const tctx = scratch.getContext("2d", { willReadFrequently: true });
    const s = tiling.sizes[tile];
    const ux = target.width / tiling.ucols;
    const uy = target.height / tiling.urows;
    tctx.drawImage(target, tiling.xs[tile] * ux, tiling.ys[tile] * uy, s * ux, s * uy, 0, 0, n, n);
    const mosaic = mctx.getImageData(0, 0, n, n);
    finishCellData(tctx.getImageData(0, 0, n, n).data, mosaic.data, n * n, data.blend, data.tint);
    if (data.shape) paintShape(mosaic.data, data.shape, (tiling.xs[tile] * n) / s, (tiling.ys[tile] * n) / s, n, n, (tiling.ucols * n) / s, (tiling.urows * n) / s);
    mctx.putImageData(mosaic, 0, 0);
    return out;
  }

  function keepCell(key, cell) {
    cells.set(key, cell);
    cellPixels += cell.width * cell.width;
    for (const [old, c] of cells) {
      if (cellPixels <= MAX_CELL_PIXELS) break;
      cells.delete(old);
      cellPixels -= c.width * c.width;
      c.width = c.height = 0;
    }
  }

  // --- Drawing --------------------------------------------------------------
  const toScreen = (r, W, H) => [(r.x - view.x) * view.scale * W, (r.y - view.y) * view.scale * H, r.w * view.scale * W, r.h * view.scale * H];

  function draw() {
    frame = 0;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingQuality = "high";
    const [sx, sy, sw, sh] = toScreen(sheet, W, H);
    if (still.complete) ctx.drawImage(still, sx, sy, sw, sh);
    if (page.caption && lettering) {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.scale(sw / page.width, sh / page.height);
      const c = page.caption;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(c.x, c.y, c.w, c.h);
      drawCaption(ctx, c, data.caption);
      ctx.restore();
    }

    const unit = toScreen(inner, W, H)[2] / tiling.ucols;
    const stillUnit = (still.naturalWidth * page.inner.w) / page.width / tiling.ucols;
    if (target && unit > stillUnit * 1.2) drawSharp(W, H, unit);

    if (circle) {
      const [x, y, w, h] = toScreen(inner, W, H);
      ctx.beginPath();
      ctx.arc(x + circle.x * w, y + circle.y * h, circle.r * w, 0, Math.PI * 2);
      outline();
    }
    for (const tile of found) {
      ctx.beginPath();
      ctx.rect(...toScreen(tileRect(tiling, tile, inner), W, H));
      outline();
    }
    if (cursor >= 0) {
      ctx.beginPath();
      ctx.rect(...toScreen(tileRect(tiling, cursor, inner), W, H));
      outline();
    }
  }

  function outline() {
    ctx.lineWidth = 7;
    ctx.strokeStyle = "#141414";
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  }

  /** Redraw the tiles in view from their own photos, a few milliseconds a frame. */
  function drawSharp(W, H, unit) {
    const range = visibleCells(view, tiling.ucols, tiling.urows, inner);
    const started = win.performance.now();
    let unfinished = false;
    for (const tile of tilesIn(tiling, range.c0, range.c1, range.r0, range.r1)) {
      const s = tiling.sizes[tile];
      // Steps of 32 px up to the stored size, so zooming reuses finished tiles.
      const n = Math.min(224, Math.ceil((unit * s) / 32) * 32);
      const key = `${tile}|${n}`;
      let cell = cells.get(key);
      if (!cell) {
        const image = photoImage(data.cells[tile]);
        if (!image) continue;
        if (win.performance.now() - started > 14) {
          unfinished = true;
          continue;
        }
        cell = finishCell(tile, image, Math.min(n, image.naturalWidth));
        keepCell(key, cell);
      }
      const [x, y, w, h] = toScreen(tileRect(tiling, tile, inner), W, H);
      ctx.drawImage(cell, x, y, w + 0.5, h + 0.5);
    }
    if (unfinished) redraw();
  }

  function redraw() {
    frame ||= win.requestAnimationFrame(draw);
  }

  /** Fit the page into the screen, keeping what was in the middle there. */
  function layoutStage() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const middle = { x: (view.x + 0.5 / view.scale - sheet.x) / sheet.w, y: (view.y + 0.5 / view.scale - sheet.y) / sheet.h };
    box = { w: rect.width, h: rect.height };
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    canvas.width = Math.round(box.w * dpr);
    canvas.height = Math.round(box.h * dpr);
    const fit = Math.min(box.w / page.width, box.h / page.height);
    const w = (page.width * fit) / box.w;
    const h = (page.height * fit) / box.h;
    sheet = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
    inner = {
      x: sheet.x + (page.inner.x / page.width) * w,
      y: sheet.y + (page.inner.y / page.height) * h,
      w: (page.inner.w / page.width) * w,
      h: (page.inner.h / page.height) * h,
    };
    // Far enough that one usual tile fills most of the screen's short side.
    const tilePx = (inner.w * box.w) / tiling.cols;
    max = Math.max(4, (Math.min(box.w, box.h) * 0.8) / tilePx);
    const size = 0.5 / view.scale;
    view = view.scale === 1 ? FIT : clampView({ scale: view.scale, x: sheet.x + middle.x * sheet.w - size, y: sheet.y + middle.y * sheet.h - size }, max);
    redraw();
  }

  function setView(next) {
    view = next;
    redraw();
  }

  const zoom = (factor, u = 0.5, v = 0.5) => setView(zoomAt(view, factor, u, v, max));

  // --- Looking at one photo -------------------------------------------------
  const card = $("card");

  function openCard(tile) {
    const photo = data.cells[tile];
    const { t, l } = data.photos[photo];
    $("cardImage").src = l || t;
    const uses = data.uses[photo];
    $("cardText").textContent = `In this mosaic ${uses === 1 ? "once" : `${uses} times`}.`;
    if (card.showModal) {
      if (!card.open) card.showModal();
    } else {
      card.setAttribute("open", "");
    }
  }

  const closeCard = () => (card.close ? card.close() : card.removeAttribute("open"));
  $("closeBtn").addEventListener("click", closeCard);
  card.addEventListener("click", (e) => e.target === card && closeCard());

  // --- Find this photo ------------------------------------------------------
  let goal = -1;
  let wanted = [];
  let found = [];
  let circle = null;
  let hints = 0;

  const middleOf = (tile) => {
    const r = tileRect(tiling, tile);
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  };

  function say(text) {
    $("gameText").textContent = text;
  }

  function newGoal() {
    goal = chooseGoal(data.photos.length, goal);
    wanted = tilesShowing(data.cells, goal).filter((tile) => !hidden?.[tile]);
    found = [];
    circle = null;
    hints = 0;
    cursor = -1;
    $("goal").src = data.photos[goal].t;
    $("helpBtn").textContent = "Hint";
    $("helpBtn").disabled = false;
    say(`Can you find this photo? It's in the picture ${wanted.length === 1 ? "once" : `${wanted.length} times`}.`);
    setView(FIT);
  }

  function playing(on) {
    // Starting and stopping hide the button just pressed, so focus moves on.
    const had = [$("findBtn"), $("stopBtn")].includes(doc.activeElement);
    $("game").hidden = !on;
    $("findBtn").hidden = on;
    $("hintText").hidden = on;
    if (on) newGoal();
    else {
      goal = -1;
      found = [];
      circle = null;
      redraw();
    }
    if (had) (on ? $("view") : $("findBtn")).focus({ preventScroll: true });
    layoutStage();
  }

  function guess(tile) {
    if (found.length) return openCard(tile);
    if (data.cells[tile] === goal) {
      found = wanted;
      circle = null;
      if (doc.activeElement === $("helpBtn")) $("nextBtn").focus({ preventScroll: true });
      $("helpBtn").disabled = true;
      say("You found it! 🎉");
    } else {
      const at = middleOf(tile);
      const aspect = page.inner.h / page.inner.w;
      const nearest = Math.min(...wanted.map((w) => Math.hypot(middleOf(w).x - at.x, (middleOf(w).y - at.y) * aspect)));
      say(`Not that one. ${warmth(nearest)}`);
    }
    redraw();
  }

  function hint() {
    if (goal < 0 || found.length) return;
    hints++;
    const aim = middleOf(wanted[0]);
    if (hints <= 2) {
      circle = hintCircle(aim, hints, page.inner.w / page.inner.h);
      say(hints === 1 ? "It's somewhere in the circle." : "A smaller circle now.");
      if (hints === 2) $("helpBtn").textContent = "Show me";
      setView(FIT);
    } else {
      found = wanted;
      circle = null;
      if (doc.activeElement === $("helpBtn")) $("nextBtn").focus({ preventScroll: true });
      $("helpBtn").disabled = true;
      say("Here it is.");
      const near = max * 0.35;
      const r = tileRect(tiling, wanted[0], inner);
      setView(reveal({ scale: near, x: r.x + r.w / 2 - 0.5 / near, y: r.y + r.h / 2 - 0.5 / near }, r, max));
    }
  }

  // --- Controls -------------------------------------------------------------
  function choose(tile) {
    if (hidden?.[tile]) return;
    if (goal >= 0) guess(tile);
    else openCard(tile);
  }

  attachGestures(canvas, {
    pan: (du, dv) => {
      cursor = -1;
      setView(panBy(view, du, dv, max));
    },
    zoom: (factor, u, v) => zoom(factor, u, v),
    tap: (u, v) => {
      cursor = -1;
      const tile = hitTile(tiling, view, u, v, inner);
      if (tile < 0) return;
      const onScreen = tileRect(tiling, tile, inner).w * view.scale * box.w;
      if (onScreen < TAP_PX && view.scale < max) zoom(Math.max(2.5, (TAP_PX * 2) / onScreen), u, v);
      else choose(tile);
      redraw();
    },
    end: () => {},
    plainWheel: true,
  });

  canvas.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 0.4 : 0.1;
    const move = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (move) setView(panBy(view, ...move, max));
    else if (e.key === "+" || e.key === "=") zoom(1.5);
    else if (e.key === "-") zoom(1 / 1.5);
    else if (e.key === "0") setView(FIT);
    else if (e.key === "Enter" || e.key === " ") {
      const u = (view.x + 0.5 / view.scale - inner.x) / inner.w;
      const v = (view.y + 0.5 / view.scale - inner.y) / inner.h;
      cursor = tileAtUnit(tiling, u * tiling.ucols, v * tiling.urows);
      choose(cursor);
      redraw();
    } else return;
    if (e.key !== "Enter" && e.key !== " ") cursor = -1;
    e.preventDefault();
  });

  $("inBtn").addEventListener("click", () => zoom(1.8));
  $("outBtn").addEventListener("click", () => zoom(1 / 1.8));
  $("fitBtn").addEventListener("click", () => setView(FIT));
  $("findBtn").addEventListener("click", () => playing(true));
  $("stopBtn").addEventListener("click", () => playing(false));
  $("nextBtn").addEventListener("click", () => {
    newGoal();
    layoutStage();
  });
  $("helpBtn").addEventListener("click", hint);

  // --- Start ----------------------------------------------------------------
  $("title").textContent = data.caption.trim() || data.title;
  still.hidden = true;
  const note = $("note"); // a gift page has its own cover instead
  if (note) note.hidden = true;
  doc.body.classList.add("live");
  for (const el of doc.querySelectorAll("header,#stage,footer")) el.hidden = false;
  if (!still.complete) still.addEventListener("load", redraw);
  if (win.ResizeObserver) new win.ResizeObserver(layoutStage).observe(canvas);
  else win.addEventListener("resize", layoutStage);
  layoutStage();
}
