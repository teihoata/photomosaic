/**
 * Drag, pinch, wheel and tap on one element, reported in fractions of its box.
 * One finger still scrolls the page unless the element's touch-action says no.
 */
const SLOP = 6;

/**
 * Whether a wheel event means zoom rather than the page scrolling.
 * Ctrl/Cmd held zooms, and a trackpad pinch arrives as a wheel with ctrlKey set.
 */
export function wheelZooms(e) {
  return e.ctrlKey || e.metaKey;
}

/** `plainWheel` is for a full-screen viewer, where there is no page to scroll. */
export function attachGestures(el, { pan, zoom, tap, end, plainWheel = false }) {
  const pointers = new Map();
  let travelled = 0;
  let multi = false;
  let tapped = false;
  const box = () => el.getBoundingClientRect();
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (pointers.size === 0) {
      tapped = false;
      travelled = 0;
      multi = false;
    } else {
      multi = true;
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    el.setPointerCapture(e.pointerId);
  });

  el.addEventListener("pointermove", (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const r = box();
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    const before = pointers.size === 2 ? spread() : null;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    travelled += Math.abs(dx) + Math.abs(dy);
    if (before) {
      const after = spread();
      pan((after.x - before.x) / r.width, (after.y - before.y) / r.height);
      if (before.d > 0 && after.d > 0) zoom(after.d / before.d, (after.x - r.left) / r.width, (after.y - r.top) / r.height);
    } else if (pointers.size === 1 && travelled > SLOP) {
      pan(dx / r.width, dy / r.height);
    }
  });

  const finish = (e, cancelled) => {
    if (!pointers.delete(e.pointerId) || pointers.size) return;
    const r = box();
    tapped = !cancelled && !multi && travelled <= SLOP;
    if (tapped) tap((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    else end();
  };
  el.addEventListener("pointerup", (e) => finish(e, false));
  el.addEventListener("pointercancel", (e) => finish(e, true));

  // After a finger's tap the browser sends a mouse click to whatever is under the
  // finger by then: a button in the card the tap just opened. Stop that click.
  el.addEventListener("touchend", (e) => tapped && e.cancelable && e.preventDefault());

  // Two fingers are always ours: without this the page scrolls while pinching.
  el.addEventListener("touchmove", (e) => e.touches.length > 1 && e.preventDefault(), { passive: false });

  // A plain wheel belongs to the page: only Ctrl/Cmd (or a trackpad pinch) zooms.
  el.addEventListener(
    "wheel",
    (e) => {
      if (!plainWheel && !wheelZooms(e)) return;
      const r = box();
      const step = e.deltaMode === 1 ? 16 : 1;
      // A mouse wheel moves 100 at a time, so without Ctrl it needs a gentler rate.
      const rate = wheelZooms(e) ? 0.01 : 0.003;
      const factor = Math.exp(-Math.max(-200, Math.min(200, e.deltaY * step)) * rate);
      // Keep the browser's own page zoom out of it even at the zoom limit.
      e.preventDefault();
      zoom(factor, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      end();
    },
    { passive: false }
  );
}
