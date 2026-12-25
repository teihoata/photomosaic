/**
 * "Build it": the main photo as a pattern of studs, beads, dots or stitches.
 * It has its own preview and panel beside the photo mosaic's, and shares only
 * the main photo. Everything runs on this device, in pattern-worker.js.
 */
import { CENTRED, clampCrop, cropRect, dragCrop, zoomCrop } from "./crop.js";
import { PROBE, facesInCrop } from "./detail-map.js";
import { attachGestures } from "./gestures.js";
import { makeCanvas } from "./imaging.js";
import {
  CRAFTS, DITHERS, MAX_COLOURS, MIN_COLOURS, PALETTES, PATTERN_DEFAULTS, SAMPLE, boardAt, costOf, finishPattern, partsCsv, planPattern, probeGrid, suggestBoards,
} from "./pattern.js";
import { rgbToOklab } from "./pattern-palettes.js";
import { paintPattern } from "./pattern-paint.js";
import { cmSize, money, packName, packPages, tint } from "./pattern-pdf.js";
import { FIT, hitCell, maxScale, panBy, visibleCells, zoomAt } from "./viewer.js";

const whole = (n) => n.toLocaleString("en-NZ");
const css = (rgb) => `rgb(${rgb.join(" ")})`;
const freshEdits = () => ({ merges: [], locked: [] });

/**
 * @param {Record<string, HTMLElement>} els by id
 * @param {{getPhoto:()=>object|null, linkTo:Function, onChange:()=>void}} app
 *   getPhoto gives { bitmap, width, height, faces }; onChange says something worth saving changed
 */
export function createBuildStudio(els, { getPhoto, linkTo, onChange }) {
  let on = false;
  let choice = { ...PATTERN_DEFAULTS };
  let edits = {}; // per craft: merges and locked colours, by name
  let prices = {}; // per craft, once changed
  let crop = CENTRED;
  let plan = planPattern(choice);
  let planError = "";
  let raw = null; // from the worker, before merges
  let pattern = null;
  let view = FIT;
  let moving = false; // the photo is shown, to be placed
  let picked = -1; // the colour chosen in the parts list
  let raf = 0;
  let timer = 0;
  let urls = [];
  let readKey = ""; // which photo, crop and size the worker has read
  let photoVersion = 0;
  let wanted = 0; // goes up with every change that needs a new pattern
  let made = 0; // the change the pattern on screen has caught up with

  /** The pattern matches every choice on screen, and the worker is free for the pack. */
  const ready = () => Boolean(pattern && getPhoto() && !planError && made === wanted && !timer && !running && !waiting);

  const craft = () => CRAFTS[choice.craft];
  const own = () => (edits[choice.craft] ??= freshEdits());
  const price = () => prices[choice.craft] ?? craft().price;

  // --- Worker: one job at a time, and only the newest pattern waits. A pack is
  // only sent while nothing else is going, so the two never push each other out.
  let worker = null;
  let running = null;
  let waiting = null;
  let lastId = 0;
  function send(job) {
    if (running) {
      waiting = job;
      return;
    }
    if (!worker) {
      worker = new Worker(new URL("./pattern-worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => {
        if (!running || data.id !== running.id) return;
        if (data.progress !== undefined) return running.onProgress?.(data.progress);
        finish(data);
      };
      worker.onerror = (e) => {
        e.preventDefault?.();
        worker.terminate();
        worker = null;
        readKey = "";
        finish({ error: "The pattern maker stopped. Reload the page and try again." });
      };
    }
    running = job;
    job.id = ++lastId;
    const { message, transfer } = job.make();
    worker.postMessage({ ...message, id: job.id }, transfer ?? []);
  }
  function finish(data) {
    const job = running;
    running = null;
    job.done(data);
    if (waiting && !running) {
      const next = waiting;
      waiting = null;
      send(next);
    }
    showFacts();
  }

  /** The photo as cropped, drawn small, as plain pixels. */
  function pixels(photo, width, height) {
    const canvas = makeCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#ffffff"; // behind a see-through picture
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = "high";
    const r = cropRect(photo.width, photo.height, plan.cols / plan.rows, crop);
    ctx.drawImage(photo.bitmap, r.x, r.y, r.w, r.h, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  }

  function make() {
    clearTimeout(timer);
    timer = 0;
    if (!on || !getPhoto() || planError) return;
    const asked = plan;
    const at = photoVersion;
    let version;
    send({
      make() {
        version = wanted;
        const photo = getPhoto();
        const message = { type: "pattern", choice: { ...choice, locked: own().locked } };
        const key = [photoVersion, plan.cols, plan.rows, crop.cx, crop.cy, crop.zoom].join("|");
        if (key === readKey) return { message };
        readKey = key;
        const { cols, rows } = plan;
        const grid = probeGrid(cols, rows);
        const box = cropRect(photo.width, photo.height, cols / rows, crop);
        const probe = { ...grid, data: pixels(photo, grid.cols * PROBE, grid.rows * PROBE), faces: facesInCrop(photo.faces ?? [], box, photo.width, photo.height) };
        const data = pixels(photo, cols * SAMPLE, rows * SAMPLE);
        return { message: { ...message, input: { data, cols, rows, probe } }, transfer: [data.buffer, probe.data.buffer] };
      },
      done({ cells, error }) {
        if (error) return say(error);
        // The photo or size moved on while this was being made.
        if (at !== photoVersion || asked.craft !== plan.craft || cells.length !== plan.pieces || asked.cols !== plan.cols) return;
        raw = cells;
        made = version;
        settle();
      },
    });
  }

  function makeSoon(delay = 60) {
    wanted++;
    dropFiles();
    clearTimeout(timer);
    timer = setTimeout(make, delay);
    showFacts();
  }

  /** Merges are applied here, so they show at once. */
  function settle() {
    pattern = finishPattern(plan, raw, own().merges);
    if (picked >= 0 && !pattern.colours.some((c) => c.index === picked)) picked = -1;
    drawSoon();
    showParts();
    showFacts();
    if (!moving) say(`Pattern ready: ${whole(pattern.pieces)} ${craft().pieces} in ${pattern.colours.length} colours.`);
    onChange();
  }

  const say = (text) => (els.buildStatus.textContent = text);

  // --- Preview --------------------------------------------------------------
  function drawSoon() {
    raf ||= requestAnimationFrame(() => {
      raf = 0;
      draw();
    });
  }

  function draw() {
    if (!on) return;
    const photo = getPhoto();
    els.buildFrame.style.setProperty("--ratio", plan.cols / plan.rows);
    els.buildPlaceholder.hidden = Boolean(photo && (pattern || moving));
    els.buildPlaceholderText.textContent = planError || (photo ? "Making your pattern…" : "Choose your main photo to begin, or try the demo.");
    const canvas = els.buildCanvas;
    const zoom = moving ? crop.zoom : view.scale;
    els.buildTools.hidden = !photo;
    els.buildMoveBtn.disabled = !photo || Boolean(planError);
    els.buildMoveBtn.textContent = moving ? "Show pattern" : "Move photo";
    els.buildZoomOutBtn.disabled = zoom <= 1;
    els.buildFitBtn.disabled = zoom <= 1;
    canvas.style.touchAction = moving || view.scale > 1 ? "none" : "pan-y";
    canvas.classList.toggle("zoomed", moving || view.scale > 1);
    els.buildHint.textContent = moving ? "Drag and zoom your photo to place it." : "Zoom in to see the pieces. Tap one to pick its colour.";
    if (!photo || (!pattern && !moving)) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const boxW = Math.round((canvas.clientWidth || 600) * dpr);
    const { cols, rows, across, down } = plan;
    const ctx = canvas.getContext("2d");
    const resize = (w, h) => {
      if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    };
    if (moving) {
      resize(boxW, Math.round((boxW * rows) / cols));
      const r = cropRect(photo.width, photo.height, cols / rows, crop);
      ctx.imageSmoothingQuality = "high";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(photo.bitmap, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
      canvas.setAttribute("aria-label", "Your main photo. Drag or use the arrow keys to move it, plus and minus to zoom, 0 to reset.");
      return;
    }
    // A newer size is on its way; keep the last picture until it lands.
    if (pattern.cols !== cols || pattern.rows !== rows) return;
    if (view.scale === 1) {
      // Whole pixels per piece, so every one looks the same; the page scales it.
      const px = Math.max(5, Math.min(40, Math.ceil(boxW / cols), Math.floor(Math.sqrt(9e6 / (cols * rows)))));
      const { data, width, height } = paintPattern(pattern, px, undefined, picked);
      resize(width, height);
      ctx.putImageData(new ImageData(data, width, height), 0, 0);
    } else {
      resize(boxW, Math.round((boxW * rows) / cols));
      const part = visibleCells(view, cols, rows);
      const cell = (canvas.width * view.scale) / cols;
      const px = Math.max(5, Math.min(96, Math.round(cell)));
      const { data, width, height } = paintPattern(pattern, px, part, picked);
      const small = makeCanvas(width, height);
      small.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(small, part.c0 * cell - view.x * view.scale * canvas.width, part.r0 * cell - view.y * view.scale * canvas.height, (width / px) * cell, (height / px) * cell);
    }
    // Where one board ends and the next begins.
    const [W, H] = [canvas.width, canvas.height];
    ctx.lineWidth = Math.max(1, W / 700);
    ctx.strokeStyle = "rgba(255,255,255,.55)";
    ctx.beginPath();
    for (let c = 1; c < across; c++) {
      const x = (c / across - view.x) * view.scale * W;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    for (let r = 1; r < down; r++) {
      const y = (r / down - view.y) * view.scale * H;
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();
    canvas.setAttribute("aria-label", `Pattern preview, ${cols} by ${rows} ${craft().pieces}. Plus and minus zoom, arrow keys move, Enter names the middle piece.`);
  }

  const shape = () => [getPhoto().width, getPhoto().height, plan.cols / plan.rows];
  function setCrop(next) {
    crop = next;
    drawSoon();
    makeSoon(250);
  }
  const pan = (du, dv) => {
    if (!getPhoto()) return;
    if (moving) return setCrop(dragCrop(crop, du, dv, ...shape()));
    if (view.scale <= 1) return;
    view = panBy(view, du, dv, maxScale(plan.cols));
    drawSoon();
  };
  const zoom = (factor, u = 0.5, v = 0.5) => {
    if (!getPhoto()) return;
    if (moving) return setCrop(zoomCrop(crop, factor, u, v, ...shape()));
    view = zoomAt(view, factor, u, v, maxScale(plan.cols));
    drawSoon();
  };
  const fit = () => {
    if (!getPhoto()) return;
    if (moving) return setCrop(clampCrop(CENTRED, ...shape()));
    view = FIT;
    drawSoon();
  };

  function tap(u, v) {
    if (moving || !pattern || pattern.cols !== plan.cols || pattern.rows !== plan.rows) return;
    const at = hitCell(view, u, v, plan.cols, plan.rows);
    if (at < 0) return;
    const [r, c] = [Math.floor(at / plan.cols), at % plan.cols];
    const n = Math.floor(r / plan.boardRows) * plan.across + Math.floor(c / plan.boardCols);
    const colour = pattern.colours.find((k) => k.index === pattern.cells[at]);
    pick(picked === colour.index ? -1 : colour.index);
    say(`${colour.name}, symbol ${colour.symbol}. ${craft().board[0].toUpperCase()}${craft().board.slice(1)} ${boardAt(pattern, n).number}, row ${(r % plan.boardRows) + 1}, column ${(c % plan.boardCols) + 1}.`);
  }

  // --- Size, cost and parts --------------------------------------------------
  function showFacts() {
    const c = craft();
    els.buildSizeError.hidden = !planError;
    els.buildSizeError.textContent = planError;
    els.buildTotal.textContent = planError ? "" : `${cmSize(plan.widthCm)} × ${cmSize(plan.heightCm)} cm · ${whole(plan.pieces)} ${c.pieces} · ${plan.boards} ${plan.boards === 1 ? c.board : c.boards}`;
    els.buildMeta.textContent = planError ? "" : `${plan.cols} × ${plan.rows} ${c.pieces}`;
    els.buildCaption.innerHTML = `<i>Your pattern</i>, in ${c.label.toLowerCase()}.`;
    const shown = Boolean(pattern && getPhoto() && !planError);
    els.buildMakeBtn.disabled = !ready();
    els.buildMakeHint.textContent = shown ? `A ${packPages(pattern)}-page PDF to print on A4, a parts list for a spreadsheet, and a picture of the finished piece.` : "Choose your main photo first.";
    if (!shown) {
      els.buildCost.textContent = "";
      return;
    }
    const { pieces, dollars } = costOf(pattern, price());
    els.buildCost.textContent = `About ${money(dollars)} for ${whole(pieces)} ${c.pieces}, with 5% spare. ${c.boards[0].toUpperCase()}${c.boards.slice(1)} are extra.`;
  }

  function pick(index) {
    picked = index;
    drawSoon();
    showParts();
  }

  function showParts() {
    els.buildParts.hidden = !pattern;
    if (!pattern) return;
    const { merges, locked } = own();
    els.buildPartsCount.textContent = `${pattern.colours.length} colours`;
    els.buildUndoBtn.hidden = !merges.length;
    els.buildUndoBtn.textContent = merges.length ? `Undo merging ${merges.at(-1).from}` : "";
    els.partEdit.remove();
    const focused = document.activeElement?.closest?.("#buildList button")?.dataset.index;
    els.buildList.replaceChildren(
      ...pattern.colours.map((c) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "part";
        btn.dataset.index = c.index;
        btn.setAttribute("aria-expanded", String(c.index === picked));
        const swatch = document.createElement("span");
        swatch.className = "part-swatch";
        swatch.style.background = `linear-gradient(90deg, ${css(tint(c.rgb))} 50%, ${css(c.rgb)} 50%)`;
        swatch.textContent = c.symbol;
        const name = document.createElement("span");
        name.className = "part-name";
        name.textContent = c.name;
        if (locked.includes(c.name)) {
          const lock = document.createElement("em");
          lock.textContent = "locked";
          name.append(" ", lock);
        }
        const count = document.createElement("span");
        count.className = "part-count";
        count.textContent = whole(c.count);
        const get = document.createElement("span");
        get.className = "part-count part-get";
        get.textContent = whole(c.spare);
        btn.append(swatch, name, count, get);
        btn.setAttribute("aria-label", `${c.name}${locked.includes(c.name) ? ", locked" : ""}, symbol ${c.symbol}, ${whole(c.count)} ${craft().pieces}, ${whole(c.spare)} with spare`);
        li.append(btn);
        if (c.index === picked) li.append(els.partEdit);
        return li;
      })
    );
    if (focused) els.buildList.querySelector(`[data-index="${focused}"]`)?.focus({ preventScroll: true });
    if (picked < 0) return;
    const colour = pattern.colours.find((c) => c.index === picked);
    const isLocked = locked.includes(colour.name);
    els.partInfo.textContent = `${colour.hex} · red ${colour.rgb[0]}, green ${colour.rgb[1]}, blue ${colour.rgb[2]}${colour.skeins ? ` · ${colour.skeins} ${colour.skeins === 1 ? "skein" : "skeins"}` : ""}`;
    els.partLock.checked = isLocked;
    const from = rgbToOklab(colour.rgb);
    const far = (c) => Math.hypot(...rgbToOklab(c.rgb).map((v, i) => v - from[i]));
    const others = pattern.colours.filter((c) => c !== colour).sort((a, b) => far(a) - far(b));
    els.partInto.replaceChildren(...others.map((c, i) => new Option(`${c.symbol}  ${c.name}${i ? "" : " (closest)"}`, c.name)));
    els.partInto.disabled = els.partMergeBtn.disabled = isLocked || !others.length;
  }

  function merge() {
    const from = pattern.colours.find((c) => c.index === picked);
    const to = pattern.colours.find((c) => c.name === els.partInto.value);
    if (!from || !to || own().locked.includes(from.name)) return;
    own().merges.push({ from: from.name, to: to.name });
    picked = -1; // show the result, not one colour of it
    dropFiles();
    settle();
    say(`${from.name} merged into ${to.name}: ${whole(from.count + to.count)} ${craft().pieces}.`);
    els.buildList.querySelector(`[data-index="${to.index}"]`)?.focus({ preventScroll: true });
  }

  // --- The files -------------------------------------------------------------
  function dropFiles() {
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    els.buildLinks.replaceChildren();
    els.buildProgress.hidden = true;
  }

  function makePack() {
    if (!ready()) return;
    dropFiles();
    const making = pattern;
    const title = els.buildTitle.value.trim() || "My pattern";
    const cost = price();
    els.buildProgress.hidden = false;
    els.buildProgress.value = 0;
    say("Making the instruction pack…");
    send({
      make: () => ({ message: { type: "pack", pattern: making, title, price: cost } }),
      onProgress: (share) => (els.buildProgress.value = share * 100),
      done({ pdf, picture, error }) {
        els.buildProgress.hidden = true;
        if (error) return say(error);
        // Changed while it was being made: those files would be wrong.
        if (making !== pattern || cost !== price() || title !== (els.buildTitle.value.trim() || "My pattern")) return say("The pattern changed, so the pack wasn't kept. Make it again.");
        const base = packName(title, making.craft);
        const add = (blob, name, text, primary) => {
          const url = URL.createObjectURL(blob);
          urls.push(url);
          els.buildLinks.append(linkTo(url, blob, name, text, primary));
        };
        add(pdf, `${base}.pdf`, "Download the instruction pack", true);
        add(new Blob([partsCsv(making)], { type: "text/csv" }), `${base}_parts.csv`, "Download the parts list (CSV)");
        add(picture, `${base}.jpg`, "Download the picture");
        say("Your instruction pack is ready.");
      },
    });
    showFacts();
  }

  // --- Choices ----------------------------------------------------------------
  function replan({ fitPhoto = false } = {}) {
    const photo = getPhoto();
    if (fitPhoto && photo) Object.assign(choice, suggestBoards(choice.craft, choice.board, photo.width / photo.height));
    try {
      plan = planPattern(choice);
      planError = "";
    } catch (err) {
      planError = err.message;
      dropFiles();
    }
    if (!planError && raw && raw.length === plan.pieces && pattern?.craft === plan.craft && pattern.cols === plan.cols) {
      // Same grid, so only its look or real size changed.
      settle();
    }
    view = FIT;
    picked = -1;
    showParts();
    fillFields();
    showFacts();
    drawSoon();
    makeSoon();
  }

  function fillFields() {
    const c = craft();
    els[`craft-${choice.craft}`].checked = true;
    els.buildNote.textContent = c.note;
    els.buildShapeField.hidden = c.shapes.length < 2;
    for (const s of ["round", "square"]) els[`piece-${s}`].checked = plan.shape === s;
    els.buildBoard.replaceChildren(...c.sizes.map((s) => new Option(s.label, s.id)));
    if (!c.sizes.some((s) => s.id === choice.board)) choice.board = c.sizes[0].id;
    els.buildBoard.value = choice.board;
    els.buildAcrossLabel.textContent = `${c.boards[0].toUpperCase()}${c.boards.slice(1)} across`;
    els.buildDownLabel.textContent = `${c.boards[0].toUpperCase()}${c.boards.slice(1)} down`;
    if (!planError) [els.buildAcross.value, els.buildDown.value] = [choice.across, choice.down];
    els.buildColours.value = choice.colours;
    els.buildColoursOut.textContent = choice.colours;
    els[`dither-${choice.dither}`].checked = true;
    els.buildFaces.checked = choice.faceCare;
    els.buildPriceLabel.textContent = `Price per ${c.piece} (NZ$)`;
    els.buildPrice.value = price();
  }

  function set(changes, { size = false } = {}) {
    Object.assign(choice, changes);
    if (size) return replan({ fitPhoto: "craft" in changes || "board" in changes });
    makeSoon();
  }

  function wire() {
    for (const id of Object.keys(CRAFTS)) {
      els[`craft-${id}`].addEventListener("change", () => {
        raw = pattern = null;
        picked = -1;
        showParts();
        set({ craft: id, board: CRAFTS[id].sizes[0].id, shape: CRAFTS[id].shapes[0] }, { size: true });
      });
    }
    for (const s of ["round", "square"]) els[`piece-${s}`].addEventListener("change", () => set({ shape: s }, { size: true }));
    els.buildBoard.addEventListener("change", () => set({ board: els.buildBoard.value }, { size: true }));
    for (const [id, key] of [["buildAcross", "across"], ["buildDown", "down"]]) els[id].addEventListener("change", () => set({ [key]: Number(els[id].value) }, { size: true }));
    els.buildColours.addEventListener("input", () => {
      els.buildColoursOut.textContent = els.buildColours.value;
      set({ colours: Number(els.buildColours.value) });
    });
    for (const d of Object.keys(DITHERS)) els[`dither-${d}`].addEventListener("change", () => set({ dither: d }));
    els.buildFaces.addEventListener("change", () => set({ faceCare: els.buildFaces.checked }));
    els.buildPrice.addEventListener("input", () => {
      const n = Number(els.buildPrice.value);
      prices[choice.craft] = n >= 0 && n <= 1000 ? n : 0;
      dropFiles();
      showFacts();
      onChange();
    });
    els.buildTitle.addEventListener("input", () => {
      dropFiles();
      onChange();
    });
    els.buildList.addEventListener("click", (e) => {
      const btn = e.target.closest("button.part");
      if (btn) pick(picked === Number(btn.dataset.index) ? -1 : Number(btn.dataset.index));
    });
    els.partLock.addEventListener("change", () => {
      const { name } = pattern.colours.find((c) => c.index === picked);
      const { locked } = own();
      if (els.partLock.checked) locked.push(name);
      else locked.splice(locked.indexOf(name), 1);
      showParts();
      makeSoon();
      els.partLock.focus({ preventScroll: true });
    });
    els.partMergeBtn.addEventListener("click", merge);
    els.buildUndoBtn.addEventListener("click", () => {
      const { from } = own().merges.pop();
      dropFiles();
      settle();
      const back = pattern.colours.find((c) => c.name === from);
      if (els.buildUndoBtn.hidden && back) els.buildList.querySelector(`[data-index="${back.index}"]`)?.focus({ preventScroll: true });
    });
    els.buildMakeBtn.addEventListener("click", makePack);
    els.buildMoveBtn.addEventListener("click", () => {
      moving = !moving;
      drawSoon();
    });
    els.buildZoomInBtn.addEventListener("click", () => zoom(moving ? 1.2 : 1.6));
    els.buildZoomOutBtn.addEventListener("click", () => zoom(1 / (moving ? 1.2 : 1.6)));
    els.buildFitBtn.addEventListener("click", fit);
    attachGestures(els.buildCanvas, { pan, zoom, tap, end: () => {} });
    els.buildCanvas.addEventListener("keydown", (e) => {
      const step = moving ? 0.03 : 0.1;
      const way = moving ? 1 : -1; // arrows push the photo, but look around the pattern
      const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (move) {
        if (!moving && view.scale <= 1) return;
        pan(move[0] * way, move[1] * way);
      } else if (e.key === "+" || e.key === "=") zoom(1.3);
      else if (e.key === "-") zoom(1 / 1.3);
      else if (e.key === "0") fit();
      else if (e.key === "Enter" || e.key === " ") tap(0.5, 0.5); // the piece in the middle
      else return;
      e.preventDefault();
    });
    new ResizeObserver(() => on && drawSoon()).observe(els.buildFrame);
  }

  function forget() {
    raw = pattern = null;
    picked = -1;
    moving = false;
    view = FIT;
    showParts();
  }

  els.buildColours.min = MIN_COLOURS;
  els.buildColours.max = MAX_COLOURS;
  wire();
  fillFields();
  showFacts();

  return {
    get on() {
      return on;
    },
    get pattern() {
      return pattern;
    },

    /** Show or hide the mode. The caller hides the mosaic's own parts. */
    show(yes) {
      on = yes;
      els.buildStage.hidden = els.buildPanel.hidden = !yes;
      if (yes) {
        showFacts();
        drawSoon();
        make();
      }
    },

    /** A new main photo, or none. Merges and locks belonged to the old one. */
    photoChanged() {
      photoVersion++;
      crop = CENTRED;
      edits = {};
      forget();
      replan({ fitPhoto: true });
    },

    settings: () => structuredClone({ on, choice, edits, prices, crop, title: els.buildTitle.value }),

    /** Back to a saved pattern, after photoChanged(). Anything unreadable falls back to the usual. */
    restore(saved) {
      if (!saved) return;
      const known = (name) => Object.values(PALETTES).some((p) => p.some((c) => c.name === name));
      const s = saved.choice ?? {};
      choice = {
        craft: CRAFTS[s.craft] ? s.craft : PATTERN_DEFAULTS.craft, board: String(s.board), shape: s.shape, across: s.across, down: s.down,
        colours: Math.min(MAX_COLOURS, Math.max(MIN_COLOURS, Number(s.colours) || PATTERN_DEFAULTS.colours)),
        dither: s.dither in DITHERS ? s.dither : PATTERN_DEFAULTS.dither, faceCare: s.faceCare !== false,
      };
      edits = {};
      for (const id of Object.keys(CRAFTS)) {
        const e = saved.edits?.[id];
        if (e) edits[id] = { merges: (e.merges ?? []).filter((m) => known(m.from) && known(m.to)), locked: (e.locked ?? []).filter(known) };
      }
      prices = { ...saved.prices };
      crop = saved.crop ?? CENTRED;
      els.buildTitle.value = saved.title ?? "";
      forget();
      replan();
    },
  };
}
