/**
 * The "Make it a gift" dialog: words, favourite moments and the tile the reveal
 * starts on. It builds the gift file on this device. Uploading for a private
 * link lives in gift-link.js, which is loaded only when the site offers links.
 */
import { announcer } from "./a11y.js";
import { yieldToBrowser } from "./imaging.js";
import { timeLeft } from "./library.js";
import { dataUri, largeCopy, loadFontData, loadScript, renderPictures, shrink } from "./explore-build.js";
import { nearestShown } from "./tiling.js";
import { hiddenTiles } from "./shape-paint.js";
import { MAX_FILE_BYTES, QUALITIES, buildManifest, dedupeAssigned, fitQuality, fontCss } from "./explore-pack.js";
import { FILE_LASTS, GIFT_MODULES, MAX_MOMENTS, SITE_URL, buildGiftHtml, cleanGift, tileFor } from "./gift-pack.js";
import { cardAddress, giftCardPdf } from "./gift-card.js";

const PAGE = 48;
const quality = QUALITIES.find((q) => q.id === "standard");

export function createGiftDialog(els, getScene, getLinks = () => null) {
  const dialog = els.giftDialog;
  const say = announcer(els.giftDialog);
  const stopped = (text) => {
    els.giftStopped.textContent = text;
    els.giftStopped.hidden = !text;
    if (text) say(text);
  };
  let scene = null;
  let photos = []; // library indices of the photos in the mosaic
  let shown = 0;
  let busy = null;
  let built = null; // { manifest, still, target, gift, file }
  const urls = new Map(); // tile object -> object URL
  const made = []; // object URLs of the downloads
  // Choices are kept by photo, so they survive closing the dialog.
  const pins = new Map(); // tile object -> caption
  let starter = null;
  let panel = null;

  const show = (part) => {
    els.giftSetup.hidden = part !== "setup";
    els.giftWork.hidden = part !== "work";
    els.giftDone.hidden = part !== "done";
  };
  const fail = (message) => {
    els.giftError.textContent = message;
    els.giftError.hidden = !message;
    if (message) els.giftError.scrollIntoView({ block: "nearest" });
  };
  const urlFor = (tile) => {
    let url = urls.get(tile);
    if (!url) urls.set(tile, (url = URL.createObjectURL(tile.blob)));
    return url;
  };
  const dropBuilt = () => {
    for (const url of made.splice(0)) URL.revokeObjectURL(url);
    built = null;
  };
  const picking = () => (els["giftPick-start"].checked ? "start" : "moments");

  function mark(button) {
    const tile = scene.tiles[photos[button.dataset.n]];
    const on = picking() === "start" ? starter === tile : pins.has(tile);
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("first", starter === tile);
  }
  const markAll = () => els.giftGrid.querySelectorAll("button").forEach(mark);

  function addThumbs() {
    for (const end = Math.min(photos.length, shown + PAGE); shown < end; shown++) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.n = shown;
      button.setAttribute("aria-label", `Photo ${shown + 1} of ${photos.length}`);
      const image = new Image();
      image.alt = "";
      image.loading = "lazy";
      image.src = urlFor(scene.tiles[photos[shown]]);
      button.append(image);
      els.giftGrid.append(button);
      mark(button);
    }
    els.giftMore.hidden = shown >= photos.length;
  }

  function listPins() {
    const rows = [...pins].map(([tile, caption], i) => {
      const row = document.createElement("li");
      const image = new Image();
      image.alt = "";
      image.src = urlFor(tile);
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 80;
      input.value = caption;
      input.placeholder = "Say something about it";
      input.setAttribute("aria-label", `Caption for moment ${i + 1}`);
      input.addEventListener("input", () => pins.set(tile, input.value));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "small ghost";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove moment ${i + 1}`);
      remove.addEventListener("click", () => {
        pins.delete(tile);
        listPins();
        markAll();
        const next = els.giftPins.querySelectorAll("button");
        (next[Math.min(i, next.length - 1)] ?? els.giftGrid.querySelector("button"))?.focus();
      });
      row.append(image, input, remove);
      return row;
    });
    els.giftPins.replaceChildren(...rows);
    els.giftPickNote.textContent = picking() === "start"
      ? "Tap the photo the reveal zooms out from. It gets a gold edge."
      : `${pins.size} of ${MAX_MOMENTS} moments pinned. They are shown in this order before the big picture.`;
  }

  function choose(button) {
    const tile = scene.tiles[photos[button.dataset.n]];
    if (picking() === "start") starter = tile;
    else if (pins.has(tile)) pins.delete(tile);
    else if (pins.size < MAX_MOMENTS) pins.set(tile, "");
    else {
      els.giftPickNote.textContent = `${MAX_MOMENTS} is the most. Remove one to pin another.`;
      return;
    }
    markAll();
    listPins();
  }

  async function assemble(signal) {
    const step = async (text, pct) => {
      els.giftStatus.textContent = text;
      els.giftProgress.value = pct;
      await yieldToBrowser();
      signal.throwIfAborted();
    };
    await step("Getting ready…", 1);
    const script = await loadScript(GIFT_MODULES);
    const font = await loadFontData();
    const pictures = await renderPictures({ ...scene, caption: scene.caption }, step);
    const { cells } = dedupeAssigned(scene.assigned);
    const tiles = photos.map((i) => scene.tiles[i]);
    const moments = [...pins].map(([tile, caption]) => ({ photo: tiles.indexOf(tile), caption })).filter((m) => m.photo >= 0);
    const hidden = scene.shape ? hiddenTiles(scene.shape, scene.tiling) : null;
    const chosen = starter ? tileFor(cells, tiles.indexOf(starter), scene.tiling, hidden) : -1;
    const middle = scene.tiling.owner[Math.floor(scene.tiling.urows * 0.42) * scene.tiling.ucols + Math.floor(scene.tiling.ucols / 2)];
    const start = chosen >= 0 ? chosen : nearestShown(scene.tiling, hidden, middle);
    const gift = cleanGift(
      { to: els.giftTo.value, from: els.giftFrom.value, message: els.giftMessage.value, start, moments },
      { photos: photos.length, tiles: scene.tiling.count }
    );
    // Moments and the starting photo are seen big, so they get a larger copy where we can.
    const featured = new Set([cells[gift.start], ...gift.moments.map((m) => m.photo)]);
    const sample = [];
    for (const tile of tiles.filter((_, i) => i % Math.max(1, Math.floor(tiles.length / 12)) === 0).slice(0, 12)) sample.push(await shrink(tile.blob, quality.side, quality.q));
    const plan = fitQuality(quality, { thumbBytes: sample.reduce((n, b) => n + b.size, 0) / sample.length, largeBytes: 0 },
      { photos: photos.length, fixedBytes: 2.2 * 1024 * 1024 + fontCss(font).length + scene.tiling.count * 20 });
    if (!plan.fits) throw new Error("That's too many different photos to open reliably on a phone. Choose fewer tiles and try again.");
    const stored = [];
    const started = performance.now();
    for (const [n, tile] of tiles.entries()) {
      controller.signal.throwIfAborted(); // Cancel answers after this photo, not ten on
      const photo = { thumb: await dataUri(await shrink(tile.blob, plan.side, plan.q)) };
      if (featured.has(n)) {
        try {
          photo.large = await dataUri(tile.source ? await largeCopy(tile, 480, 0.84) : await shrink(tile.blob, 200, 0.86));
        } catch {
          /* the original is gone: the thumbnail is shown instead */
        }
      }
      stored.push(photo);
      if (n % 10 === 9) {
        const left = timeLeft(n + 1, tiles.length, performance.now() - started);
        await step(`Adding photo ${n + 1} of ${tiles.length}…${left ? ` ${left}` : ""}`, 35 + (n / tiles.length) * 60);
      }
    }
    await step("Wrapping it…", 97);
    const manifest = buildManifest({
      title: "A present for you", caption: scene.caption, page: scene.page, tiling: scene.tiling, cells, photos: stored, blend: scene.blend, tint: scene.tint, shape: scene.shape,
    });
    return { manifest, ...pictures, script, gift, font };
  }

  async function make() {
    const controller = (busy = new AbortController());
    fail("");
    stopped("");
    show("work");
    say("Getting ready…");
    try {
      const parts = await assemble(controller.signal);
      const makeUrl = /^https?:$/.test(location.protocol) && !/^(localhost|127\.)/.test(location.hostname) ? new URL("./", location.href).href : SITE_URL;
      const blob = new Blob([buildGiftHtml({ ...parts, lasts: FILE_LASTS, makeUrl })], { type: "text/html" });
      if (blob.size > MAX_FILE_BYTES * 1.2) throw new Error("The file came out too big to open reliably on a phone. Choose fewer tiles and try again.");
      dropBuilt();
      const url = URL.createObjectURL(blob);
      made.push(url);
      const file = new File([blob], "a-present.html", { type: "text/html" });
      built = { ...parts, file };
      els.giftDownload.href = url;
      els.giftDownload.download = file.name;
      els.giftTry.href = url;
      els.giftMeta.textContent = `${file.name} · ${(blob.size / 1048576).toFixed(1)} MB · ${photos.length.toLocaleString("en-NZ")} photos. ${FILE_LASTS}`;
      els.giftShare.hidden = !navigator.canShare?.({ files: [file] });
      els.giftCardLinks.replaceChildren();
      els.giftAddress.value = "";
      show("done");
      say(els.giftMeta.textContent);
      panel?.reset();
    } catch (err) {
      show("setup");
      if (controller.signal.aborted) {
        if (els.giftDialog.open) stopped("Stopped. The present wasn't wrapped.");
        return;
      }
      console.error(err);
      fail(err.message || "Couldn't make the present.");
    }
  }

  async function makeCard() {
    const address = cardAddress(els.giftAddress.value);
    els.giftCardLinks.replaceChildren();
    if (address === null) return fail("That web address doesn't look right. It should start with https://, or leave the box empty.");
    fail("");
    try {
      const picture = await (await fetch(built.still)).blob();
      const lasts = panel?.lastsFor(address) ?? "";
      const pdf = await giftCardPdf({ to: built.gift.to, address, picture, lasts });
      const url = URL.createObjectURL(pdf);
      made.push(url);
      const link = document.createElement("a");
      link.className = "download primary";
      link.href = url;
      link.download = "gift-card.pdf";
      link.textContent = address ? "Download gift card (with QR code)" : "Download gift card (no QR code)";
      els.giftCardLinks.append(link);
      say(link.textContent);
    } catch (err) {
      console.error(err);
      fail("Couldn't make the card.");
    }
  }

  function open() {
    say("");
    scene = getScene();
    photos = dedupeAssigned(scene.assigned).photos;
    const here = new Set(photos.map((i) => scene.tiles[i]));
    for (const tile of pins.keys()) if (!here.has(tile)) pins.delete(tile);
    if (!here.has(starter)) starter = null;
    dropBuilt();
    fail("");
    stopped("");
    show("setup");
    shown = 0;
    els.giftGrid.replaceChildren();
    addThumbs();
    listPins();
    dialog.showModal();
    // Offered only when the site's server says so; the code isn't even fetched otherwise.
    const links = getLinks();
    if (links && !panel) panel = links.mount(els.giftLinkSlot, { getBuilt: () => built, address: els.giftAddress, fail });
    panel?.refresh();
  }

  els.giftGrid.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (button) choose(button);
  });
  els.giftMore.addEventListener("click", () => {
    const first = shown;
    addThumbs();
    if (els.giftMore.hidden) els.giftGrid.children[first]?.focus();
  });
  for (const id of ["giftPick-moments", "giftPick-start"]) {
    els[id].addEventListener("change", () => {
      markAll();
      listPins();
    });
  }
  els.giftMakeBtn.addEventListener("click", make);
  els.giftCancelBtn.addEventListener("click", () => busy?.abort());
  els.giftAgainBtn.addEventListener("click", () => {
    dropBuilt();
    show("setup");
  });
  els.giftShare.addEventListener("click", () => navigator.share({ files: [built.file] }).catch(() => {}));
  els.giftCardBtn.addEventListener("click", makeCard);
  els.giftCloseBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    busy?.abort();
    dropBuilt();
    els.giftGrid.replaceChildren();
    els.giftPins.replaceChildren();
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    scene = null;
  });

  return { open };
}
