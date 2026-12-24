/**
 * The printable gift card: one A6 page (148 × 105 mm) that folds in half to an
 * A7 card, printed on one side. Front on the right, QR code on the back. No DOM.
 */
import { Content, MM, createPdf, wrapText, fitText } from "./pdf.js";
import { qrMatrix } from "./qr.js";

export const CARD_MM = Object.freeze({ width: 148, height: 105 });
const HALF = CARD_MM.width / 2;
const QR_MM = 42;

/** Only a web address goes in the code: anything else would not open on a phone. */
export function cardAddress(text) {
  const s = String(text ?? "").trim();
  if (!s) return "";
  const url = URL.canParse(s) ? new URL(s) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.href.length > 300) return null;
  return url.href;
}

/**
 * @param {object} p to: the recipient; address: "" for a card with no code;
 *   picture: a JPEG Blob of the mosaic; lasts: how long the link works
 */
export async function giftCardPdf({ to = "", address = "", picture = null, lasts = "", date = new Date() }) {
  const pdf = createPdf({ title: "Gift card", date });
  const page = new Content();
  const front = (HALF + HALF / 2) * MM;
  const back = (HALF / 2) * MM;
  const wide = (HALF - 14) * MM;
  const y = (mmFromTop) => (CARD_MM.height - mmFromTop) * MM;

  const lines = (text, x, top, size, options = {}) => {
    const rows = wrapText(text, wide, size, options.bold).slice(0, 4);
    rows.forEach((row, i) => page.text(fitText(row, wide, size, options.bold), x, y(top) - i * size * 1.3, size, { align: "center", ...options }));
    return rows.length;
  };

  // Front.
  if (picture) {
    const image = await pdf.jpeg(picture);
    const scale = Math.min(wide / image.width, (62 * MM) / image.height);
    const [w, h] = [image.width * scale, image.height * scale];
    page.image(image, front - w / 2, y(10) - h, w, h);
  }
  lines("A present", front, picture ? 82 : 45, 15);
  if (to) lines(`for ${to}`, front, picture ? 89 : 54, 13, { bold: true });

  // Back.
  if (address) {
    const grid = qrMatrix(address);
    const module = (QR_MM * MM) / grid.length;
    const left = back - (QR_MM * MM) / 2;
    const top = y(20);
    page.fill(0);
    grid.forEach((row, r) => {
      // Runs of dark modules as one rectangle, so no hairlines show between them.
      for (let c = 0; c < row.length; c++) {
        if (!row[c]) continue;
        let end = c;
        while (row[end + 1]) end++;
        page.rect(left + c * module, top - (r + 1) * module, (end - c + 1) * module, module);
        c = end;
      }
    });
    lines("Scan to unwrap your present", back, 71, 10, { bold: true });
    lines(address, back, 80, 6, { gray: 0.35 });
    if (lasts) lines(lasts, back, 91, 6.5, { gray: 0.35 });
  } else {
    lines("Your present is waiting", back, 45, 12, { bold: true });
    lines("Open the file we sent you in a web browser to unwrap it.", back, 55, 9, { gray: 0.25 });
  }

  // Fold marks at the edges only.
  page.stroke(0.6, 0.4);
  page.line(HALF * MM, y(0), HALF * MM, y(4));
  page.line(HALF * MM, 0, HALF * MM, 4 * MM);
  pdf.page({ width: CARD_MM.width * MM, height: CARD_MM.height * MM, content: page });
  return pdf.finish();
}
