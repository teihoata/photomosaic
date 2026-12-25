/**
 * Keeps the keyboard's place when a control is switched off or put away, and
 * says things to screen readers. No look of its own.
 */

/** Where focus goes when a control can't hold it, by id: the first usable one. */
const STAND_INS = {
  demoBtn: ["cancelPrepBtn"],
  resumeBtn: ["cancelPrepBtn", "targetBox", "shapeText", "buildTitle"],
  freshBtn: ["demoBtn"],
  forgetBtn: ["choosePhotosBtn", "buildTitle"],
  albumBtn: ["cancelPrepBtn"],
  clearLibBtn: ["choosePhotosBtn"],
  cancelPrepBtn: ["choosePhotosBtn"],
  solveBtn: ["showTargetBtn", "choosePhotosBtn"],
  exportBtn: ["cancelExportBtn"],
  fitDpiBtn: ["cancelExportBtn", "exportBtn"],
  pdfBtn: ["cancelExportBtn"],
  cancelExportBtn: ["exportBtn", "pdfBtn"],
  zoomOutBtn: ["zoomInBtn"],
  zoomFitBtn: ["zoomInBtn"],
  cropResetBtn: ["zoomInBtn"],
  buildZoomOutBtn: ["buildZoomInBtn"],
  buildFitBtn: ["buildZoomInBtn"],
  buildMakeBtn: ["buildTitle"],
  exploreMakeBtn: ["exploreCancelBtn", "exploreDownload"],
  exploreCancelBtn: ["exploreDownload", "exploreMakeBtn"],
  exploreAgainBtn: ["exploreMakeBtn"],
  giftMakeBtn: ["giftCancelBtn", "giftDownload"],
  giftCancelBtn: ["giftDownload", "giftMakeBtn"],
  giftAgainBtn: ["giftMakeBtn"],
  revealMakeBtn: ["revealCancelBtn", "revealDownload"],
  revealCancelBtn: ["revealDownload", "revealMakeBtn"],
  revealAgainBtn: ["revealMakeBtn"],
};

const usable = (el) => Boolean(el && el.isConnected && !el.disabled && el.getClientRects().length);

export function keepFocus(doc = document) {
  let last = null; // what holds focus, or last did
  let from = null; // what a stand-in is standing in for
  let moving = false;
  doc.addEventListener("focusin", (e) => {
    last = e.target;
    if (!moving) from = null;
  });
  // A click elsewhere is the person leaving on purpose.
  doc.addEventListener("pointerdown", () => (last = from = null));
  const check = () => {
    const at = doc.activeElement;
    if (!last || (at !== last && at !== doc.body)) return;
    // Back to where they were, as soon as it works again.
    const back = from && from !== last && usable(from) ? from : null;
    if (usable(last) && !(back && at === last)) return;
    const next = back || (STAND_INS[last.id] || []).map((id) => doc.getElementById(id)).find(usable);
    if (!next) return;
    const origin = back ? null : from || last;
    moving = true;
    next.focus({ preventScroll: true });
    moving = false;
    from = origin;
  };
  new MutationObserver(check).observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "hidden"] });
}

/** A hidden live region inside `parent`. The same words twice are said once. */
export function announcer(parent) {
  const region = parent.ownerDocument.createElement("p");
  region.className = "sr";
  region.setAttribute("role", "status");
  parent.append(region);
  return (text) => {
    if (region.textContent !== text) region.textContent = text;
  };
}
