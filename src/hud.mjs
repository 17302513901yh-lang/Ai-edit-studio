// Finds the parts of a recording that stand still while the picture behind them moves: a map, a score, a health bar,
// the frame of a face cam. Edges that keep their place and direction in frames minutes apart belong to such a part;
// edges of the world behind it average out. Measured, not recognised: it cannot say what a part is.
import { frameRgb, pooled } from './watch.mjs';
import { findFfmpegTools } from './ffmpeg.mjs';

const W = 256, H = 144, CELL = 4, CW = W / CELL, CH = H / CELL;
const r3 = v => Math.round(v * 1000) / 1000;

const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** frames: greyscale pictures (Uint8Array W × H). → { parts: [{x, y, w, h, score}], still } in fractions of the picture. */
export function stillParts(frames, { max = 6 } = {}) {
  const n = frames.length, sumX = new Float32Array(W * H), sumY = new Float32Array(W * H), sum = new Float32Array(W * H);
  for (const f of frames) for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x, gx = f[i + 1] - f[i - 1], gy = f[i + W] - f[i - W];
    sumX[i] += gx; sumY[i] += gy; sum[i] += Math.hypot(gx, gy);
  }
  const fixed = new Uint8Array(W * H); let strong = 0, still = 0;
  for (let i = 0; i < W * H; i++) {
    const mean = sum[i] / n; if (mean < 10) continue; strong++;
    if (Math.hypot(sumX[i], sumY[i]) / n > 12 && Math.hypot(sumX[i], sumY[i]) / sum[i] > 0.8) { fixed[i] = 1; still++; }
  }
  // Most edges stand still: a camera on a tripod or a slide, not a layer on top of a moving picture.
  if (!strong || still / strong > 0.6) return { parts: [], still: strong ? r3(still / strong) : 1 };
  const cells = new Uint8Array(CW * CH), count = new Uint16Array(CW * CH);
  // the pixels per cell too, so a part is as tight as its edges and not as its cells
  const px = Array.from({ length: CW * CH }, () => [W, H, -1, -1]);
  for (let i = 0; i < W * H; i++) if (fixed[i]) { const x = i % W, y = Math.floor(i / W), c = Math.floor(y / CELL) * CW + Math.floor(x / CELL), p = px[c]; count[c]++; p[0] = Math.min(p[0], x); p[1] = Math.min(p[1], y); p[2] = Math.max(p[2], x); p[3] = Math.max(p[3], y); }
  for (let i = 0; i < cells.length; i++) if (count[i] >= 2) cells[i] = 1;
  const seen = new Uint8Array(cells.length), boxes = [];
  for (let s = 0; s < cells.length; s++) {
    if (!cells[s] || seen[s]) continue;
    const queue = [s], b = { x0: CW, y0: CH, x1: 0, y1: 0, edges: 0, px: [W, H, -1, -1] }; seen[s] = 1;
    while (queue.length) {
      const c = queue.pop(), cx = c % CW, cy = Math.floor(c / CW); b.edges += count[c]; b.px = union(b.px, px[c]);
      b.x0 = Math.min(b.x0, cx); b.x1 = Math.max(b.x1, cx); b.y0 = Math.min(b.y0, cy); b.y1 = Math.max(b.y1, cy);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= CW || y >= CH) continue; const k = y * CW + x; if (cells[k] && !seen[k]) { seen[k] = 1; queue.push(k); } }
    }
    boxes.push(b);
  }
  // Parts inside or right next to each other are one part (the digits in a score, the picture in its frame).
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < boxes.length && !again; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j]; if (a.x0 > b.x1 + 1 || b.x0 > a.x1 + 1 || a.y0 > b.y1 + 1 || b.y0 > a.y1 + 1) continue;
      boxes[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), edges: a.edges + b.edges, px: union(a.px, b.px) }; boxes.splice(j, 1); again = true; break;
    }
  }
  const parts = boxes.map(b => ({ x: b.px[0] / W, y: b.px[1] / H, w: (b.px[2] - b.px[0] + 1) / W, h: (b.px[3] - b.px[1] + 1) / H, edges: b.edges }))
    .filter(p => p.w >= 0.04 && p.h >= 0.03 && p.w * p.h <= 0.22 && p.h <= 0.55 && p.edges >= 14)
    .sort((a, b) => b.w * b.h - a.w * a.h).slice(0, max)
    .map(p => ({ x: r3(p.x), y: r3(p.y), w: r3(p.w), h: r3(p.h), score: Math.min(100, Math.round(p.edges / (2 * (p.w * W + p.h * H)) * 100)) }));
  return { parts, still: r3(still / strong) };
}

/** Looks at up to `count` frames spread over [from, to] of a recording. */
export async function findHud(file, { from = 0, to, count = 36, tools = findFfmpegTools() }) {
  const times = Array.from({ length: count }, (_, i) => from + (to - from) * (i + 0.5) / count);
  const frames = (await pooled(times, async t => { try { const rgb = await frameRgb(file, t, { w: W, h: H }, tools), g = new Uint8Array(W * H); for (let i = 0; i < g.length; i++) g[i] = (rgb[i * 3] * 77 + rgb[i * 3 + 1] * 150 + rgb[i * 3 + 2] * 29) >> 8; return g; } catch (e) { if (e.code === 'JOB_STOPPED') throw e; return null; } })).filter(Boolean);
  if (frames.length < 8) return { parts: [], still: null, frames: frames.length };
  return { ...stillParts(frames), frames: frames.length };
}

/**
 * Insets that bring back what a centred upright crop of this aspect loses: the largest parts that fall (mostly) outside
 * it, at most one at the top and one at the bottom, small ones at half the width.
 */
export function insetsFor(parts, srcAspect, { aspect = 9 / 16, focusX = 0.5 } = {}) {
  const window = Math.min(1, aspect / srcAspect), left = (1 - window) * focusX, right = left + window, out = [];
  const lost = parts.filter(p => Math.max(0, Math.min(right, p.x + p.w) - Math.max(left, p.x)) < p.w * 0.7).sort((a, b) => b.w * b.h - a.w * a.h);
  for (const p of lost) {
    const position = p.y + p.h / 2 < 0.5 ? 'top' : 'bottom', free = [position, position === 'top' ? 'bottom' : 'top'].find(k => !out.some(o => o.position === k));
    if (!free) break;
    out.push({ x: p.x, y: p.y, w: p.w, h: p.h, position: free, size: p.w * p.h > 0.03 ? 1 : 0.6 });
  }
  return out;
}
