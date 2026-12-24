import { createJpegEncoder } from "./jpeg-encoder.js";

/** One picture at a time: start, rows (as often as needed), finish. Every message gets one answer. */
let encoder = null;

self.onmessage = ({ data }) => {
  try {
    if (data.type === "start") encoder = createJpegEncoder(data);
    else if (data.type === "rows") encoder.write(data.rows);
    const chunks = data.type === "finish" ? encoder.finish() : encoder.take();
    if (data.type === "finish") encoder = null;
    self.postMessage({ chunks }, chunks.map((c) => c.buffer));
  } catch (err) {
    encoder = null;
    self.postMessage({ error: err && err.message ? err.message : String(err) });
  }
};
