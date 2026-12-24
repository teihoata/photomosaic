/**
 * The explorable mosaic dialog: choose a size, see what the file will weigh,
 * build it on this device and offer it. Nothing is uploaded.
 */
import {
  canvasToBlob, closeIfPossible, decodeImage, drawCover, finishCellData, makeCanvas, prepareTileImage, yieldToBrowser,
} from "./imaging.js";
import { drawCaption } from "./layout.js";
import {
  EXPLORE_MODULES, MAX_FILE_BYTES, QUALITIES, buildHtml, buildManifest, bundleModules, dedupeAssigned, fitQuality,
} from "./explore-pack.js";

const STILL_LONG_SIDE = 2400;
const TARGET_PX_PER_UNIT = 8;
const SAMPLE = 12;

const release = (canvas) => {
  canvas.width = 0;
  canvas.height = 0;
};

const dataUri = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Couldn't read a photo."));
    reader.readAsDataURL(blob);
  });

export const formatMb = (bytes) => (bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

/** A square JPEG of a stored tile, never enlarged. */
async function shrink(blob, side, q) {
  const bitmap = await createImageBitmap(blob);
  const n = Math.min(side, bitmap.width);
  const canvas = makeCanvas(n, n);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, n, n);
  closeIfPossible(bitmap);
  const out = await canvasToBlob(canvas, "image/jpeg", q);
  release(canvas);
  return out;
}

/** A larger copy from the original file, cropped the way the tile was. */
async function largeCopy(tile, side, q) {
  const decoded = await decodeImage(await tile.source());
  try {
    const n = Math.min(side, decoded.width, decoded.height);
    const { blob, thumb } = await prepareTileImage(decoded, n);
    closeIfPossible(thumb);
    return await shrink(blob, n, q);
  } finally {
    decoded.close();
  }
}

/** The finished page as one picture, and the main photo small for the viewer to blend with. */
async function renderPictures(scene, step) {
  const { page, caption, tiling, assigned, tiles, target, crop, blend, tint } = scene;
  const { ucols, urows, count, xs, ys, sizes } = tiling;
  const scale = STILL_LONG_SIDE / Math.max(page.width, page.height);
  const unit = Math.max(4, Math.floor((page.inner.w * scale) / ucols));

  const photo = makeCanvas(ucols * TARGET_PX_PER_UNIT, urows * TARGET_PX_PER_UNIT);
  const pctx = photo.getContext("2d");
  pctx.imageSmoothingQuality = "high";
  drawCover(pctx, target.bitmap, target.width, target.height, 0, 0, photo.width, photo.height, crop);

  const mosaic = makeCanvas(ucols * unit, urows * unit);
  const mctx = mosaic.getContext("2d", { willReadFrequently: true });
  mctx.imageSmoothingQuality = "high";
  const under = makeCanvas(mosaic.width, mosaic.height);
  const uctx = under.getContext("2d", { willReadFrequently: true });
  uctx.imageSmoothingQuality = "high";
  uctx.drawImage(photo, 0, 0, under.width, under.height);
  for (let i = 0; i < count; i++) {
    const [x, y, side] = [xs[i] * unit, ys[i] * unit, sizes[i] * unit];
    const bitmap = await createImageBitmap(tiles[assigned[i]].blob);
    mctx.drawImage(bitmap, x, y, side, side);
    closeIfPossible(bitmap);
    const cell = mctx.getImageData(x, y, side, side);
    finishCellData(uctx.getImageData(x, y, side, side).data, cell.data, side * side, blend, tint);
    mctx.putImageData(cell, x, y);
    if (i % 100 === 99) await step("Painting the mosaic…", 5 + (i / count) * 30);
  }

  const k = (ucols * unit) / page.inner.w;
  const sheet = makeCanvas(page.width * k, page.height * k);
  const sctx = sheet.getContext("2d");
  sctx.fillStyle = "#ffffff";
  sctx.fillRect(0, 0, sheet.width, sheet.height);
  sctx.save();
  sctx.scale(k, k);
  drawCaption(sctx, page.caption, caption);
  sctx.restore();
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(mosaic, page.inner.x * k, page.inner.y * k, page.inner.w * k, page.inner.h * k);

  const still = await dataUri(await canvasToBlob(sheet, "image/jpeg", 0.85));
  const small = await dataUri(await canvasToBlob(photo, "image/jpeg", 0.9));
  for (const c of [photo, mosaic, under, sheet]) release(c);
  return { still, target: small };
}

async function loadScript() {
  const modules = await Promise.all(
    EXPLORE_MODULES.map(async (name) => {
      const res = await fetch(new URL(name, import.meta.url));
      if (!res.ok) throw new Error("Couldn't load the viewer. Check your connection and try again.");
      return { name, source: await res.text() };
    })
  );
  return bundleModules(modules);
}

export function createExploreDialog(els, getScene) {
  const dialog = els.exploreDialog;
  let scene = null;
  let plans = null;
  let busy = null; // AbortController for the estimate or the build
  let url = "";
  let file = null;

  const show = (part) => {
    els.exploreSetup.hidden = part !== "setup";
    els.exploreWork.hidden = part !== "work";
    els.exploreDone.hidden = part !== "done";
  };
  const fail = (message) => {
    els.exploreError.textContent = message;
    els.exploreError.hidden = !message;
  };
  const forget = () => {
    if (url) URL.revokeObjectURL(url);
    url = "";
    file = null;
  };

  const chosen = () => plans.find((p) => p.id === els.exploreQuality.value);

  function describe() {
    const plan = chosen();
    const { photos } = dedupeAssigned(scene.assigned);
    const parts = [`About ${formatMb(plan.bytes)}: ${photos.length.toLocaleString("en-NZ")} photos, each stored once, for ${scene.tiling.count.toLocaleString("en-NZ")} tiles.`];
    if (plan.id === "best") {
      const sharp = plan.large ? photos.filter((i) => scene.tiles[i].source).length : 0;
      if (!sharp) parts.push("Tapped photos show at up to 200 px: larger copies need photos added from files in this visit, and room in the file.");
      else if (sharp < photos.length) parts.push(`${sharp.toLocaleString("en-NZ")} of them open larger when tapped; the rest at up to 200 px.`);
    }
    if (plan.reduced && plan.fits) parts.push(`Photos are made smaller than usual to keep the file under ${formatMb(MAX_FILE_BYTES)}.`);
    if (!plan.fits) parts.push(`That's too big to open reliably on a phone. Choose fewer tiles, so fewer different photos are used.`);
    els.exploreSize.textContent = parts.join(" ");
    els.exploreMakeBtn.disabled = !plan.fits;
  }

  /** Encode a few of the photos at each quality to see what they weigh. */
  async function estimate(signal) {
    const { photos } = dedupeAssigned(scene.assigned);
    const every = Math.max(1, Math.floor(photos.length / SAMPLE));
    const sample = photos.filter((_, i) => i % every === 0).slice(0, SAMPLE).map((i) => scene.tiles[i]);
    const withSource = photos.map((i) => scene.tiles[i]).filter((t) => t.source);
    const average = (blobs) => (blobs.length ? blobs.reduce((n, b) => n + b.size, 0) / blobs.length : 0);
    const found = [];
    for (const quality of QUALITIES) {
      const thumbs = [];
      for (const tile of sample) thumbs.push(await shrink(tile.blob, quality.side, quality.q));
      const larges = [];
      if (quality.large) for (const tile of withSource.slice(0, 4)) larges.push(await largeCopy(tile, quality.large, quality.q));
      signal.throwIfAborted();
      // The page's code, the picture of the whole mosaic and a few bytes a tile.
      const fixedBytes = 1.5 * 1024 * 1024 + scene.tiling.count * 20;
      const plan = fitQuality(quality, { thumbBytes: average(thumbs), largeBytes: average(larges) }, { photos: photos.length, originals: withSource.length, fixedBytes });
      found.push({ id: quality.id, label: quality.label, ...plan });
    }
    return found;
  }

  async function open() {
    scene = getScene();
    plans = null;
    forget();
    fail("");
    show("setup");
    els.exploreMakeBtn.disabled = true;
    els.exploreQuality.disabled = true;
    els.exploreSize.textContent = "Working out the file size…";
    dialog.showModal();
    busy?.abort();
    const controller = (busy = new AbortController());
    try {
      const found = await estimate(controller.signal);
      plans = found;
      const was = els.exploreQuality.value || "standard";
      els.exploreQuality.replaceChildren(...plans.map((p) => new Option(`${p.label} · about ${formatMb(p.bytes)}`, p.id)));
      els.exploreQuality.value = plans.some((p) => p.id === was) ? was : "standard";
      els.exploreQuality.disabled = false;
      describe();
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error(err);
      els.exploreSize.textContent = "";
      fail("Couldn't read the photos to work out the size. Close this and try again.");
    }
  }

  async function make() {
    const plan = chosen();
    const controller = (busy = new AbortController());
    const step = async (text, pct) => {
      els.exploreStatus.textContent = text;
      els.exploreProgress.value = pct;
      await yieldToBrowser();
      controller.signal.throwIfAborted();
    };
    fail("");
    show("work");
    try {
      await step("Getting ready…", 1);
      const script = await loadScript();
      const pictures = await renderPictures(scene, step);
      const { photos, cells } = dedupeAssigned(scene.assigned);
      const stored = [];
      let sharp = 0;
      for (const [n, i] of photos.entries()) {
        const tile = scene.tiles[i];
        const photo = { thumb: await dataUri(await shrink(tile.blob, plan.side, plan.q)) };
        if (plan.large && tile.source) {
          try {
            photo.large = await dataUri(await largeCopy(tile, plan.large, plan.q));
            sharp++;
          } catch {
            /* the original is gone: the thumbnail is shown instead */
          }
        }
        stored.push(photo);
        if (n % 10 === 9) await step(`Adding photo ${n + 1} of ${photos.length}…`, 35 + (n / photos.length) * 60);
      }
      await step("Writing the file…", 97);
      const manifest = buildManifest({
        title: scene.title, caption: scene.caption, page: scene.page, tiling: scene.tiling, cells, photos: stored, blend: scene.blend, tint: scene.tint,
      });
      const blob = new Blob([buildHtml({ manifest, ...pictures, script })], { type: "text/html" });
      if (blob.size > MAX_FILE_BYTES * 1.1) throw new Error(`The file came out at ${formatMb(blob.size)}, too big to open reliably on a phone. Choose a smaller size.`);
      url = URL.createObjectURL(blob);
      file = new File([blob], "explorable-mosaic.html", { type: "text/html" });
      els.exploreDownload.href = url;
      els.exploreDownload.download = file.name;
      els.exploreTry.href = url;
      els.exploreMeta.textContent = `${file.name} · ${formatMb(blob.size)} · ${stored.length.toLocaleString("en-NZ")} photos${sharp ? `, ${sharp.toLocaleString("en-NZ")} with larger copies` : ""}.`;
      els.exploreShare.hidden = !navigator.canShare?.({ files: [file] });
      show("done");
    } catch (err) {
      show("setup");
      if (controller.signal.aborted) return;
      console.error(err);
      fail(err.message || "Couldn't make the file.");
    }
  }

  els.exploreQuality.addEventListener("change", describe);
  els.exploreMakeBtn.addEventListener("click", make);
  els.exploreCancelBtn.addEventListener("click", () => busy?.abort());
  els.exploreAgainBtn.addEventListener("click", () => {
    forget();
    show("setup");
  });
  els.exploreShare.addEventListener("click", () => navigator.share({ files: [file] }).catch(() => {}));
  els.exploreCloseBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
  dialog.addEventListener("close", () => {
    busy?.abort();
    forget();
    scene = null;
  });

  return { open };
}
