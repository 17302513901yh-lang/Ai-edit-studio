// Measuring pictures for colour work: a waveform (how bright, from left to right) and a vectorscope (which colour, how
// strong) of the frame in the monitor. Pure functions on RGBA pixels, so they can be tested without a browser.

/** Colour difference signals (BT.709), −0.5 … 0.5. */
export function chroma(r, g, b) { const y = 0.2126 * r + 0.7152 * g + 0.0722 * b; return { y: y / 255, cb: (b - y) / 1.8556 / 255, cr: (r - y) / 1.5748 / 255 }; }

/** Counts per column and level: Float32Array(columns × levels), level 0 = black at the bottom. */
export function waveform(pixels, width, height, columns = 160, levels = 100) {
  const out = new Float32Array(columns * levels);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) { const v = chroma(pixels[i], pixels[i + 1], pixels[i + 2]).y; out[Math.min(columns - 1, Math.floor(x * columns / width)) * levels + Math.min(levels - 1, Math.floor(v * levels))]++; }
  return out;
}
/** Counts on a square of size × size; the middle is grey, blue is to the right and red is up. */
export function vectorscope(pixels, size = 120) {
  const out = new Float32Array(size * size);
  for (let i = 0; i + 3 < pixels.length; i += 4) { const { cb, cr } = chroma(pixels[i], pixels[i + 1], pixels[i + 2]); out[Math.min(size - 1, Math.floor((0.5 - cr) * size)) * size + Math.min(size - 1, Math.floor((0.5 + cb) * size))]++; }
  return out;
}
/** The direction skin of every tone falls in, more or less strong: 123° on the vectorscope. */
export const SKIN_ANGLE = 123 * Math.PI / 180;

/** The few numbers worth reading: share of crushed and clipped pixels, middle brightness, colour cast of the greys. */
export function pictureStats(pixels) {
  const n = Math.floor(pixels.length / 4), levels = new Uint32Array(256); let dark = 0, bright = 0, cb = 0, cr = 0, grey = 0;
  for (let i = 0; i < n * 4; i += 4) {
    const c = chroma(pixels[i], pixels[i + 1], pixels[i + 2]); levels[Math.min(255, Math.floor(c.y * 255 + 0.5))]++;
    if (c.y < 0.012) dark++; if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) >= 254) bright++;
    if (c.y > 0.15 && c.y < 0.9 && Math.hypot(c.cb, c.cr) < 0.06) { cb += c.cb; cr += c.cr; grey++; }
  }
  let seen = 0, middle = 0; while (middle < 255 && (seen += levels[middle]) < n / 2) middle++;
  const known = grey > n * 0.03, warm = known ? (cr - cb) / grey : null, green = known ? -(cr + cb) / grey : null;
  return { middle: Math.round(middle / 2.55), crushed: Math.round(1000 * dark / n) / 10, clipped: Math.round(1000 * bright / n) / 10, cast: !known ? null : Math.max(Math.abs(warm), Math.abs(green)) < 0.018 ? 'none' : Math.abs(warm) >= Math.abs(green) ? (warm > 0 ? 'warm' : 'cool') : green > 0 ? 'green' : 'magenta' };
}
