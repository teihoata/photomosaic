/**
 * Browser canvas JPEG encoders do not write a useful print density into the
 * JFIF header (they leave units=0, 1x1). This patches the JFIF APP0 segment
 * after SOI so print labs see the intended size, such as 40 x 50 cm at 300 DPI.
 */
export async function setJpegDpi(blob, dpi) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("The exported file is not a JPEG.");
  }
  const d = Math.max(1, Math.min(65535, Math.round(dpi)));
  return patchJpegDpiBytes(bytes, d);
}

function patchJpegDpiBytes(bytes, dpi) {
  // If the first marker after SOI is APP0 JFIF, patch it in place.
  if (
    bytes.length > 18 &&
    bytes[2] === 0xff &&
    bytes[3] === 0xe0 &&
    bytes[6] === 0x4a && // J
    bytes[7] === 0x46 && // F
    bytes[8] === 0x49 && // I
    bytes[9] === 0x46 && // F
    bytes[10] === 0x00
  ) {
    const out = new Uint8Array(bytes);
    out[13] = 1; // units = dots per inch
    out[14] = (dpi >> 8) & 0xff;
    out[15] = dpi & 0xff;
    out[16] = (dpi >> 8) & 0xff;
    out[17] = dpi & 0xff;
    return new Blob([out], { type: "image/jpeg" });
  }

  // Otherwise insert a minimal JFIF APP0 segment right after SOI.
  const app0 = new Uint8Array([
    0xff, 0xe0,
    0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01,
    0x01,
    (dpi >> 8) & 0xff, dpi & 0xff,
    (dpi >> 8) & 0xff, dpi & 0xff,
    0x00, 0x00,
  ]);
  const out = new Uint8Array(bytes.length + app0.length);
  out.set(bytes.subarray(0, 2), 0);
  out.set(app0, 2);
  out.set(bytes.subarray(2), 2 + app0.length);
  return new Blob([out], { type: "image/jpeg" });
}
