/** The hanging guide: one A4 page that says which panel goes where. No DOM. */
import { MM, Content, createPdf, fitText, wrapText } from "./pdf.js";
import { BLEED_MM, ddmmyyyy } from "./print-pdf.js";
import { cmText } from "./wall-piece.js";

const A4 = { width: 210 * MM, height: 297 * MM };
const EDGE = 15 * MM;
/** The middle of a picture, as galleries hang them. */
export const EYE_CM = 145;

/** Each frame's outside edges, in cm from the top left of the whole piece. */
export function framePositions({ panels, edgeCm }) {
  return panels.map((p) => ({
    number: p.number, row: p.row, col: p.col,
    left: p.xCm, top: p.yCm, width: p.widthCm + edgeCm * 2, height: p.heightCm + edgeCm * 2,
  }));
}

/** @param {{wall:object, preview:Blob, title:string, names:object, bleed?:boolean, date?:Date}} o preview is the whole wall as one JPEG */
export async function hangingGuidePdf({ wall, preview, title, names, bleed = false, date = new Date() }) {
  const pdf = createPdf({ title: `Hanging guide: ${title}`, date });
  const image = await pdf.jpeg(preview);
  const page = new Content();
  const width = A4.width - EDGE * 2;
  const cm = cmText;
  let y = A4.height - EDGE - 20;
  page.text("Hanging guide", EDGE, y, 22, { bold: true });
  y -= 17;
  page.text(fitText(`${wall.layoutLabel} · ${wall.panelLabel} · seen from the front`, width, 11), EDGE, y, 11, { gray: 0.35 });

  // The wall to scale, with room for its measurements above and to the left.
  const frames = framePositions(wall);
  const side = 13 * MM;
  const top = y - 26;
  const k = Math.min((width - side * 2) / wall.outerWidthCm, (100 * MM) / wall.outerHeightCm);
  const [w, h] = [wall.outerWidthCm * k, wall.outerHeightCm * k];
  const x0 = (A4.width - w) / 2;
  const y0 = top - h;
  page.stroke(0.45, 0.6);
  page.line(x0, top + 6, x0 + w, top + 6);
  for (const x of [x0, x0 + w]) page.line(x, top + 3, x, top + 9);
  page.text(`${cm(wall.outerWidthCm)} cm`, x0 + w / 2, top + 10, 10, { bold: true, align: "center" });
  page.stroke(0.45, 0.6);
  page.line(x0 - 6, y0, x0 - 6, top);
  for (const v of [y0, top]) page.line(x0 - 9, v, x0 - 3, v);
  page.text(`${cm(wall.outerHeightCm)} cm`, x0 - 11, top - h / 2 - 3, 10, { bold: true, align: "right" });

  const px = wall.widthCm * k;
  const py = wall.heightCm * k;
  const e = wall.edgeCm * k;
  frames.forEach((f, i) => {
    const p = wall.panels[i];
    const [fx, fy] = [x0 + f.left * k, top - (f.top + f.height) * k];
    page.fill(0.25).rect(fx, fy, f.width * k, f.height * k);
    page.save().clip(fx + e, fy + e, p.widthCm * k, p.heightCm * k);
    page.image(image, x0 + e, top - e - py, px, py);
    page.restore();
    const [mx, my] = [fx + (f.width * k) / 2, fy + (f.height * k) / 2];
    page.fill(1).rect(mx - 12, my - 12, 24, 24);
    page.text(String(f.number), mx, my - 6, 17, { bold: true, align: "center" });
  });
  y = y0 - 20;

  const line = (text, size, opts = {}, x = EDGE) => {
    y -= size * 1.3;
    page.text(text, x, y, size, opts);
  };
  const paragraph = (text, size, x = EDGE, room = width, opts = {}) => {
    for (const l of wrapText(text, room, size, opts.bold)) line(l, size, opts, x);
  };

  const sizes = [...new Set(frames.map((f) => `${cm(f.width)} × ${cm(f.height)} cm`))].join(" and ");
  paragraph(`Leave ${cm(wall.gapCm)} cm between frames. The whole piece is ${cm(wall.outerWidthCm)} × ${cm(wall.outerHeightCm)} cm.`, 13, EDGE, width, { bold: true });
  y -= 3;
  paragraph(
    (wall.edgeCm ? `This allows for frames with a ${cm(wall.edgeCm)} cm edge, so ${sizes} on the outside. ` : "This is for panels with no frame edge. ") +
      `The pictures are ${cm(wall.apartCm)} cm apart, and the part of the photo behind each gap is left out on purpose, so lines carry on from one panel to the next.`,
    10, EDGE, width, { gray: 0.25 }
  );
  y -= 9;

  line("Where each frame goes", 12, { bold: true });
  y -= 2;
  paragraph("Measured to each frame's top left corner, from the top left corner of the whole piece.", 9, EDGE, width, { gray: 0.35 });
  y -= 2;
  // Three to a line keeps nine panels short.
  for (let i = 0; i < frames.length; i += 3) {
    y -= 13;
    frames.slice(i, i + 3).forEach((f, n) => {
      const x = EDGE + (width / 3) * n;
      page.text(`${f.number}`, x, y, 10, { bold: true });
      page.text(`${cm(f.left)} cm across, ${cm(f.top)} cm down`, x + 12, y, 10);
    });
  }
  y -= 10;

  line("Hanging it", 12, { bold: true });
  const above = EYE_CM + wall.outerHeightCm / 2;
  const tips = [
    `Paper template: cut a sheet of paper to the size of each frame (${sizes}), number it, and mark where the hook sits. Tape the sheets up with ${cm(wall.gapCm)} cm gaps, step back, then put the nails through the marks and tear the paper away.`,
    above > 225
      ? `This piece is ${cm(wall.outerHeightCm)} cm tall, and many ceilings are 240 cm. Measure the wall first, and leave at least 10 cm clear above it.`
      : `For the middle at eye level (${EYE_CM} cm), the top edge goes ${cm(above)} cm from the floor. Above a sofa, keep 15 to 20 cm clear instead.`,
    "Start with the middle panel or row, use a spirit level, and work outwards.",
    "The number and place are in each file's name, for example " + `${names[bleed ? "pdf" : "jpeg"](wall.panels.at(-1)).replace(/\.\w+$/, "")}. ` + "Pencil the number on the back of each print.",
    `Order every panel together, on the same paper, at actual size (100%)${bleed ? `, trimmed on the marks (the files have ${BLEED_MM} mm bleed)` : ""}, so the colours match and the lines meet.`,
  ];
  for (const tip of tips) {
    y -= 4;
    page.fill(0).rect(EDGE, y - 9, 3, 3);
    paragraph(tip, 10, EDGE + 10, width - 10);
  }
  page.text(`Made with Mosaic on ${ddmmyyyy(date)}`, EDGE, EDGE - 14, 8, { gray: 0.5 });
  pdf.page({ ...A4, content: page });
  return pdf.finish();
}
