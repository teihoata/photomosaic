/**
 * The present in front of an explorable mosaic: unwrap it, read the message,
 * tour the pinned moments, watch the photos fly in, then explore. Bundled into
 * the gift page after explore-runtime.js. No server and no network.
 */
import { evenTiling, unpackTiling } from "./tiling.js";
import { hiddenTiles } from "./shape-paint.js";
import { FLIGHT_MS, flightCamera, settle, tileFlight } from "./gift-motion.js";

const MOMENT_MS = 4500;

export function startGift(doc) {
  const $ = (id) => doc.getElementById(id);
  const win = doc.defaultView;
  const data = JSON.parse($("data").textContent);
  const { gift, page } = data;
  const tiling = data.tiling ? unpackTiling(data.cols, data.rows, data.tiling) : evenTiling(data.cols, data.rows);
  // Blank tiles of a shape mosaic never fly in.
  const hidden = data.shape ? hiddenTiles(data.shape, tiling) : null;
  const calm = () => win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const still = $("still");
  const canvas = $("flight");
  const layer = $("gift");
  const parts = ["wrapped", "greeting", "moments"].map($);
  // Behind the present, the explorer must not take focus or be read out.
  const behind = [...doc.querySelectorAll("header,#stage,footer")];

  let timer = 0;
  let frame = 0;
  let run = 0; // bumps whenever a step is left, so late callbacks do nothing
  let moment = 0;

  const images = data.photos.map((p) => {
    const image = new win.Image();
    image.src = p.t;
    return image;
  });

  function stop() {
    run++;
    win.clearTimeout(timer);
    win.cancelAnimationFrame(frame);
  }

  function show(part) {
    stop();
    for (const el of parts) el.hidden = el !== part;
    canvas.hidden = part !== canvas;
    $("skipBtn").hidden = part !== canvas;
  }

  function cover() {
    for (const el of behind) el.inert = true;
    layer.hidden = false;
    layer.classList.remove("fading");
    $("present").classList.remove("open");
    show(parts[0]);
  }

  function unwrap() {
    $("present").classList.add("open");
    stop();
    const mine = run;
    timer = win.setTimeout(() => {
      if (mine !== run) return;
      show(parts[1]);
      parts[1].querySelector("h2").focus();
    }, calm() ? 0 : 650);
  }

  function showMoment(i) {
    const m = gift.moments[i];
    if (!m) return fly();
    moment = i;
    // The button that led here has just been hidden.
    const arriving = parts[2].hidden && layer.contains(doc.activeElement);
    show(parts[2]);
    if (arriving) $("momentNext").focus();
    const photo = data.photos[m.photo];
    $("momentImage").src = photo.l || photo.t;
    $("momentCaption").textContent = m.caption;
    $("momentCount").textContent = `${i + 1} of ${gift.moments.length}`;
    // With less motion asked for, nothing moves on by itself.
    if (!calm()) timer = win.setTimeout(() => showMoment(i + 1), MOMENT_MS);
  }

  function arrive() {
    stop();
    for (const el of behind) el.inert = false;
    const done = () => {
      layer.hidden = true;
      $("replayBtn").focus();
    };
    if (calm()) return done();
    layer.classList.add("fading");
    timer = win.setTimeout(done, 520);
  }

  function fly() {
    const had = layer.contains(doc.activeElement);
    show(canvas);
    if (calm()) return arrive();
    if (had) $("skipBtn").focus({ preventScroll: true });
    const ctx = canvas.getContext("2d");
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const box = canvas.getBoundingClientRect();
    canvas.width = Math.round(box.width * dpr);
    canvas.height = Math.round(box.height * dpr);
    const W = canvas.width;
    const H = canvas.height;
    const s = gift.start;
    const start = { x: tiling.xs[s], y: tiling.ys[s], side: tiling.sizes[s] };
    const mid = { x: start.x + start.side / 2, y: start.y + start.side / 2 };
    const away = Array.from({ length: tiling.count }, (_, i) =>
      Math.hypot(tiling.xs[i] + tiling.sizes[i] / 2 - mid.x, tiling.ys[i] + tiling.sizes[i] / 2 - mid.y));
    const far = Math.max(1, ...away);
    // Where the mosaic sits inside the still picture.
    const k = still.naturalWidth / page.width;
    const inner = [page.inner.x * k, page.inner.y * k, page.inner.w * k, page.inner.h * k];
    const first = data.photos[data.cells[s]];
    const sharp = new win.Image();
    sharp.src = first.l || first.t;
    const mine = run;
    let began = 0;

    const draw = (now) => {
      if (mine !== run) return;
      began ||= now;
      const t = Math.min(1, (now - began) / FLIGHT_MS);
      const cam = flightCamera(t, start, tiling.ucols, tiling.urows, W, H);
      const left = W / 2 - cam.cx * cam.scale;
      const top = H / 2 - cam.cy * cam.scale;
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#141414";
      ctx.fillRect(0, 0, W, H);
      const cover = settle(t);
      for (let i = 0; i < tiling.count && cover < 1; i++) {
        if (hidden?.[i]) continue;
        const p = tileFlight(t, away[i], far, ((i * 2654435761) % 1000) / 1000);
        const image = i === s && sharp.complete && sharp.naturalWidth ? sharp : images[data.cells[i]];
        if (p <= 0 || !image.complete || !image.naturalWidth) continue;
        const side = tiling.sizes[i] * cam.scale;
        // Each comes in from further out, larger, along its own line from the middle.
        const out = (1 - p) * 1.6;
        const x = left + (tiling.xs[i] + (tiling.xs[i] + tiling.sizes[i] / 2 - mid.x) * out) * cam.scale;
        const y = top + (tiling.ys[i] + (tiling.ys[i] + tiling.sizes[i] / 2 - mid.y) * out) * cam.scale;
        const grown = side * (1 + (1 - p));
        if (x > W || y > H || x + grown < 0 || y + grown < 0) continue;
        ctx.globalAlpha = p;
        ctx.drawImage(image, x, y, grown + 0.5, grown + 0.5);
      }
      if (cover > 0 && still.naturalWidth) {
        ctx.globalAlpha = cover;
        ctx.drawImage(still, ...inner, left, top, tiling.ucols * cam.scale, tiling.urows * cam.scale);
      }
      if (t < 1) frame = win.requestAnimationFrame(draw);
      else arrive();
    };
    frame = win.requestAnimationFrame(draw);
  }

  $("present").addEventListener("click", unwrap);
  $("unwrapBtn").addEventListener("click", unwrap);
  $("goBtn").addEventListener("click", () => showMoment(0));
  $("momentNext").addEventListener("click", () => showMoment(moment + 1));
  $("momentSkip").addEventListener("click", fly);
  $("skipBtn").addEventListener("click", arrive);

  // The end of the present, under the explorable mosaic.
  const end = doc.createElement("div");
  end.className = "giftEnd";
  const replay = doc.createElement("button");
  replay.type = "button";
  replay.id = "replayBtn";
  replay.textContent = "Replay";
  replay.addEventListener("click", cover);
  const make = doc.createElement("a");
  make.href = gift.makeUrl;
  make.target = "_blank";
  make.rel = "noopener noreferrer";
  make.textContent = "Make one for someone";
  end.append(replay, make);
  const lasts = doc.createElement("p");
  lasts.className = "lasts";
  lasts.textContent = gift.lasts;
  doc.querySelector("footer").append(end, lasts);

  cover();
}
