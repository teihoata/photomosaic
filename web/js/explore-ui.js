/**
 * The explorable mosaic dialog: choose a size, see what the file will weigh,
 * build it on this device and offer it. Nothing is uploaded.
 */
import { announcer } from "./a11y.js";
import { yieldToBrowser } from "./imaging.js";
import { timeLeft } from "./library.js";
import { dataUri, largeCopy, loadFontData, loadScript, renderPictures, shrink } from "./explore-build.js";
import {
  EXPLORE_MODULES, MAX_FILE_BYTES, QUALITIES, buildHtml, buildManifest, dedupeAssigned, fitQuality, fontCss,
} from "./explore-pack.js";

const SAMPLE = 12;

export const formatMb = (bytes) => (bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

export function createExploreDialog(els, getScene) {
  const dialog = els.exploreDialog;
  const say = announcer(els.exploreDialog);
  const stopped = (text) => {
    els.exploreStopped.textContent = text;
    els.exploreStopped.hidden = !text;
    if (text) say(text);
  };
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
    const typeface = fontCss(await loadFontData()).length;
    const found = [];
    for (const quality of QUALITIES) {
      const thumbs = [];
      for (const tile of sample) thumbs.push(await shrink(tile.blob, quality.side, quality.q));
      const larges = [];
      if (quality.large) for (const tile of withSource.slice(0, 4)) larges.push(await largeCopy(tile, quality.large, quality.q));
      signal.throwIfAborted();
      // The page's code, its typeface, the picture of the whole mosaic and a few bytes a tile.
      const fixedBytes = 1.5 * 1024 * 1024 + typeface + scene.tiling.count * 20;
      const plan = fitQuality(quality, { thumbBytes: average(thumbs), largeBytes: average(larges) }, { photos: photos.length, originals: withSource.length, fixedBytes });
      found.push({ id: quality.id, label: quality.label, ...plan });
    }
    return found;
  }

  async function open() {
    say("");
    scene = getScene();
    plans = null;
    forget();
    fail("");
    stopped("");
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
    let said = false;
    const step = async (text, pct) => {
      if (!said) say(text);
      said = true;
      els.exploreStatus.textContent = text;
      els.exploreProgress.value = pct;
      await yieldToBrowser();
      controller.signal.throwIfAborted();
    };
    fail("");
    stopped("");
    show("work");
    try {
      await step("Getting ready…", 1);
      const script = await loadScript(EXPLORE_MODULES);
      const font = await loadFontData();
      const pictures = await renderPictures(scene, step);
      const { photos, cells } = dedupeAssigned(scene.assigned);
      const stored = [];
      let sharp = 0;
      const started = performance.now();
      for (const [n, i] of photos.entries()) {
        controller.signal.throwIfAborted(); // Cancel answers after this photo, not ten on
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
        if (n % 10 === 9) {
          const left = timeLeft(n + 1, photos.length, performance.now() - started);
          await step(`Adding photo ${n + 1} of ${photos.length}…${left ? ` ${left}` : ""}`, 35 + (n / photos.length) * 60);
        }
      }
      await step("Writing the file…", 97);
      const manifest = buildManifest({
        title: scene.title, caption: scene.caption, page: scene.page, tiling: scene.tiling, cells, photos: stored, blend: scene.blend, tint: scene.tint, shape: scene.shape,
      });
      const blob = new Blob([buildHtml({ manifest, ...pictures, script, font })], { type: "text/html" });
      if (blob.size > MAX_FILE_BYTES * 1.1) throw new Error(`The file came out at ${formatMb(blob.size)}, too big to open reliably on a phone. Choose a smaller size.`);
      url = URL.createObjectURL(blob);
      file = new File([blob], "explorable-mosaic.html", { type: "text/html" });
      els.exploreDownload.href = url;
      els.exploreDownload.download = file.name;
      els.exploreTry.href = url;
      els.exploreMeta.textContent = `${file.name} · ${formatMb(blob.size)} · ${stored.length.toLocaleString("en-NZ")} photos${sharp ? `, ${sharp.toLocaleString("en-NZ")} with larger copies` : ""}.`;
      els.exploreShare.hidden = !navigator.canShare?.({ files: [file] });
      show("done");
      say(els.exploreMeta.textContent);
    } catch (err) {
      show("setup");
      if (controller.signal.aborted) {
        if (els.exploreDialog.open) stopped("Stopped. No file was made.");
        return;
      }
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
