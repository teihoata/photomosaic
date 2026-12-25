/**
 * Keeps the keyboard's place when a control is switched off or put away, and
 * says things to screen readers. No look of its own.
 */

/** Where focus goes when a control can't hold it, by id: the first usable one. */
const STAND_INS = {
  demoBtn: ["prepWrap"],
  resumeBtn: ["prepWrap", "targetBox", "shapeText", "buildTitle"],
  freshBtn: ["demoBtn"],
  forgetBtn: ["choosePhotosBtn", "buildTitle"],
  albumBtn: ["prepWrap"],
  clearLibBtn: ["choosePhotosBtn"],
  cancelPrepBtn: ["choosePhotosBtn"],
  solveBtn: ["showTargetBtn", "choosePhotosBtn"],
  exportBtn: ["exportWrap"],
  fitDpiBtn: ["exportWrap", "exportBtn"],
  pdfBtn: ["exportWrap"],
  cancelExportBtn: ["exportBtn", "pdfBtn"],
  zoomOutBtn: ["zoomInBtn"],
  zoomFitBtn: ["zoomInBtn"],
  cropResetBtn: ["zoomInBtn"],
  buildZoomOutBtn: ["buildZoomInBtn"],
  buildFitBtn: ["buildZoomInBtn"],
  buildMakeBtn: ["buildTitle"],
  exploreMakeBtn: ["exploreWork", "exploreDownload"],
  exploreCancelBtn: ["exploreDownload", "exploreMakeBtn"],
  exploreAgainBtn: ["exploreMakeBtn"],
  giftMakeBtn: ["giftWork", "giftDownload"],
  giftCancelBtn: ["giftDownload", "giftMakeBtn"],
  giftAgainBtn: ["giftMakeBtn"],
  revealMakeBtn: ["revealBar", "revealDownload"],
  revealCancelBtn: ["revealDownload", "revealMakeBtn"],
  revealAgainBtn: ["revealMakeBtn"],
  // The progress areas, once their work ends.
  prepWrap: ["choosePhotosBtn"],
  exportWrap: ["exportBtn", "pdfBtn"],
  exploreWork: ["exploreDownload", "exploreMakeBtn"],
  giftWork: ["giftDownload", "giftMakeBtn"],
  revealBar: ["revealDownload", "revealMakeBtn"],
};

/** What starts, shows or stops the making of something. */
const WORK = new Set([
  "demoBtn", "resumeBtn", "albumBtn", "exportBtn", "fitDpiBtn", "pdfBtn", "exploreMakeBtn", "giftMakeBtn", "revealMakeBtn",
  "prepWrap", "exportWrap", "exploreWork", "giftWork", "revealBar",
  "cancelPrepBtn", "cancelExportBtn", "exploreCancelBtn", "giftCancelBtn", "revealCancelBtn",
]);

const usable = (el) => Boolean(el && el.isConnected && !el.disabled && el.getClientRects().length);

export function keepFocus(doc = document) {
  let last = null; // what holds focus, or last did
  let from = null; // what a stand-in is standing in for
  let moving = false;
  let pointed = false; // the last button was pressed with a mouse or finger
  doc.addEventListener("focusin", (e) => {
    // Tab from a progress area to its Cancel keeps the way back.
    if (!moving && !last?.contains(e.target)) from = null;
    last = e.target;
  });
  // A key press makes a click with no count.
  doc.addEventListener("click", (e) => (pointed = e.detail > 0), true);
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
    // After a click or tap, no button is handed focus: Space would set it off
    // instead of scrolling.
    if (pointed && WORK.has(last.id) && !next.matches("a, .progress-wrap")) return;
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
