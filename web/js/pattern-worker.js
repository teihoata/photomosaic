/** Patterns and instruction packs, made off the page so it never stutters. */
import { prepareCells, quantise } from "./pattern.js";
import { patternJpeg, patternPdf } from "./pattern-pdf.js";

let prepared = null; // the photo as it was last read

self.onmessage = async ({ data: job }) => {
  try {
    if (job.type === "pattern") {
      if (job.input) prepared = prepareCells(job.input.data, job.input.cols, job.input.rows, job.input.probe);
      const started = performance.now();
      const cells = quantise(prepared, job.choice);
      self.postMessage({ id: job.id, cells, faces: prepared.faces.length, ms: performance.now() - started }, [cells.buffer]);
    } else {
      const onProgress = (done, total) => self.postMessage({ id: job.id, progress: done / total });
      const pdf = await patternPdf(job.pattern, { title: job.title, price: job.price, onProgress });
      self.postMessage({ id: job.id, pdf, picture: patternJpeg(job.pattern, 2400, 92) });
    }
  } catch (err) {
    self.postMessage({ id: job.id, error: err?.message || String(err) });
  }
};
