/**
 * Drag, pinch, wheel and tap on one element, reported in fractions of its box.
 * One finger still scrolls the page unless the element's touch-action says no.
 */
const SLOP = 6;

export function attachGestures(el, { pan, zoom, tap, end }) {
  const pointers = new Map();
  let travelled = 0;
  let multi = false;
  const box = () => el.getBoundingClientRect();
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (pointers.size === 0) {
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
    if (!cancelled && !multi && travelled <= SLOP) tap((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    else end();
  };
  el.addEventListener("pointerup", (e) => finish(e, false));
  el.addEventListener("pointercancel", (e) => finish(e, true));

  // Two fingers are always ours: without this the page scrolls while pinching.
  el.addEventListener("touchmove", (e) => e.touches.length > 1 && e.preventDefault(), { passive: false });

  el.addEventListener(
    "wheel",
    (e) => {
      const r = box();
      const step = e.deltaMode === 1 ? 16 : 1;
      const factor = Math.exp(-Math.max(-200, Math.min(200, e.deltaY * step)) * (e.ctrlKey ? 0.01 : 0.002));
      // Only swallow the scroll if it changed something, so a fitted preview doesn't trap the page.
      if (zoom(factor, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)) {
        e.preventDefault();
        end();
      }
    },
    { passive: false }
  );
}
