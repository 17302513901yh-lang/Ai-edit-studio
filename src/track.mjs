// Subject tracking: follow a box (a face, a licence plate, a car, a HUD element) through a shot by matching its
// picture frame by frame. No model and no recognition: the caller points at the subject once, and the tracker
// says how sure it was at every moment. Used for a moving blur and for a crop that follows the subject.
//
// Tracks are stored in SOURCE time and fractions of the SOURCE picture, so they follow every later cut, speed
// change, reorder and format by themselves.
import { spawn } from 'node:child_process';
import { StudioError } from './paths.mjs';
import { findFfmpegTools } from './ffmpeg.mjs';
import { endWithJob, jobStopped, killProcess } from './process.mjs';
import { interpolateKeys, framingMap } from '../public/edit-ops.js';

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const r4 = n => Math.round(n * 10000) / 10000, r3 = n => Math.round(n * 1000) / 1000;
const GRID = 28;                       // samples per side of the matched picture
const SURE = 0.72, LOST = 0.55, BACK = 0.72; // correlation: from SURE on the template may learn, under LOST the subject is gone, from BACK on it is found again anywhere
const GLIMPSE = 4; // frames: how long a subject that comes back into view may be recognised only half

/** Greyscale frames of a source range, small enough to match quickly and large enough for a plate. */
export function decodeTrackFrames(file, start, duration, { aspect = 16 / 9, fps = 15, box = null, long = 480, tools = findFfmpegTools(), maxBytes = 220e6 } = {}) {
  const even = v => Math.max(16, Math.round(v / 2) * 2);
  // A small subject (a plate) is read at a larger size, so that it is placed as exactly as a large one.
  if (box) long = Math.max(long, Math.min(1280, Math.round(44 / Math.max(0.01, Math.min(box.w * Math.min(1, aspect), box.h * Math.min(1, 1 / aspect) * 1.6)))));
  let W = aspect >= 1 ? even(long) : even(long * aspect), H = aspect >= 1 ? even(long / aspect) : even(long);
  let rate = fps;
  while (W * H * rate * duration > maxBytes && rate > 6) rate -= 1;
  while (W * H * rate * duration > maxBytes && W > 160) { W = even(W * 0.85); H = even(H * 0.85); }
  return new Promise((resolve, reject) => {
    const child = endWithJob(spawn(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-ss', start.toFixed(3), '-t', duration.toFixed(3), '-protocol_whitelist', 'file,pipe', '-threads', '2', '-i', file,
      '-an', '-vf', `fps=${rate},scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { windowsHide: true }));
    const chunks = []; let size = 0, err = '';
    const timer = setTimeout(() => { killProcess(child); reject(new StudioError('TRACK_TIMEOUT', 'Reading the shot took too long.')); }, 5 * 60_000);
    child.stdout.on('data', c => { chunks.push(c); size += c.length; if (size > maxBytes * 1.2) killProcess(child); });
    child.stderr.on('data', c => { err = (err + c).slice(-1500); });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', () => {
      clearTimeout(timer);
      if (child.stoppedByJob) return reject(jobStopped());
      const buffer = Buffer.concat(chunks), frames = [];
      for (let o = 0; o + W * H <= buffer.length; o += W * H) frames.push(buffer.subarray(o, o + W * H));
      if (frames.length < 2) return reject(new StudioError('TRACK_FAILED', `Too few frames to follow anything. ${err.trim()}`.trim()));
      resolve({ frames, width: W, height: H, fps: rate });
    });
  });
}

// ---------------------------------------------------------------- matching

/** The middle of the box counts more than its edges, where the background shows. */
const WEIGHTS = (() => {
  const w = new Float32Array(GRID * GRID); let sum = 0;
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
    const dx = (i + 0.5) / GRID * 2 - 1, dy = (j + 0.5) / GRID * 2 - 1;
    sum += w[j * GRID + i] = Math.max(0.15, 1 - 0.55 * (dx * dx + dy * dy));
  }
  for (let k = 0; k < w.length; k++) w[k] /= sum;
  return w;
})();
/** Weighted, brightness- and contrast-normalised picture of a box (centre cx,cy; size w,h in pixels). */
function patch(frame, W, H, cx, cy, w, h, out = new Float32Array(GRID * GRID)) {
  let mean = 0;
  for (let j = 0; j < GRID; j++) {
    const y = clamp(cy + ((j + 0.5) / GRID - 0.5) * h - 0.5, 0, H - 1.001), y0 = y | 0, fy = y - y0;
    for (let i = 0; i < GRID; i++) {
      const x = clamp(cx + ((i + 0.5) / GRID - 0.5) * w - 0.5, 0, W - 1.001), x0 = x | 0, fx = x - x0, o = y0 * W + x0;
      const v = (frame[o] * (1 - fx) + frame[o + 1] * fx) * (1 - fy) + (frame[o + W] * (1 - fx) + frame[o + W + 1] * fx) * fy;
      const k = j * GRID + i; out[k] = v; mean += v * WEIGHTS[k];
    }
  }
  let variance = 0;
  for (let k = 0; k < out.length; k++) { out[k] -= mean; variance += out[k] * out[k] * WEIGHTS[k]; }
  const sd = Math.sqrt(variance), inv = sd > 1e-3 ? 1 / sd : 0;
  for (let k = 0; k < out.length; k++) out[k] *= inv;
  out.sd = sd;
  return out;
}
function correlate(a, b) { let s = 0; for (let k = 0; k < a.length; k++) s += a[k] * b[k] * WEIGHTS[k]; return s; }

/** Follow one direction through `frames` from index `from`; writes {cx, cy, w, h, score, lost} per frame. */
function follow({ frames, width: W, height: H }, box, from, step, out, until = null) {
  const first = patch(frames[from], W, H, box.cx, box.cy, box.w, box.h);
  const learned = Float32Array.from(first), scratch = new Float32Array(GRID * GRID);
  let { cx, cy } = box, scale = 1, vx = 0, vy = 0, missing = 0, weak = 0;
  const at = (f, x, y, s) => {
    patch(f, W, H, x, y, box.w * s, box.h * s, scratch);
    const a = correlate(scratch, learned), b = correlate(scratch, first);
    // The picture that was pointed at always counts: a template that only learns ends up following the edge of
    // the wall the subject walked behind, and is very sure about it.
    scratch.first = b;
    // Correlation ignores contrast, so a faint shadow can look like the subject: far less contrast counts against it.
    const contrast = scratch.sd / first.sd;
    return (0.6 * a + 0.4 * b) * (contrast < 0.5 ? 0.4 + 1.2 * contrast : 1);
  };
  const search = (f, x0, y0, s, radiusX, radiusY, stride) => {
    let best = { x: x0, y: y0, v: -2 };
    for (let y = y0 - radiusY; y <= y0 + radiusY + 1e-6; y += stride) {
      if (y < 0 || y > H) continue;
      for (let x = x0 - radiusX; x <= x0 + radiusX + 1e-6; x += stride) {
        if (x < 0 || x > W) continue;
        // A small pull to the expected place: two look-alikes should not make the box jump.
        const d = Math.hypot(x - x0, y - y0) / Math.hypot(radiusX, radiusY), v = at(f, x, y, s) - 0.06 * d * d;
        if (v > best.v) best = { x, y, v };
      }
    }
    return best;
  };
  for (let i = from + step; i >= 0 && i < frames.length && i !== until; i += step) {
    const f = frames[i], bw = box.w * scale, bh = box.h * scale;
    const px = cx + vx, py = cy + vy, grow = 1 + Math.min(3, missing * 0.25);
    const reachX = Math.min(W / 2, (Math.max(10, bw * 0.55) + Math.abs(vx) * 0.6) * grow), reachY = Math.min(H / 2, (Math.max(10, bh * 0.55) + Math.abs(vy) * 0.6) * grow);
    const stride = Math.max(2, Math.min(bw, bh) / 9);
    let best = search(f, px, py, scale, reachX, reachY, stride);
    for (let r = stride / 2; r >= 0.5; r /= 2) best = search(f, best.x, best.y, scale, r * 1.5, r * 1.5, r);
    let score = at(f, best.x, best.y, scale), nextScale = scale;
    // Gone for a moment: it can come back anywhere (from behind something, or from outside the picture).
    weak = score < SURE ? weak + 1 : 0;
    if (until === null && score < SURE && (missing >= 2 ? missing % 2 === 0 : weak % 8 === 7)) {
      const wide = Math.max(2, Math.min(bw, bh) / 5);
      let found = search(f, W / 2, H / 2, scale, W / 2, H / 2, wide);
      for (let r = wide / 2; r >= 0.5; r /= 2) found = search(f, found.x, found.y, scale, r * 2, r * 2, r);
      const v = at(f, found.x, found.y, scale);
      if (v >= BACK && v > score + (missing ? 0 : 0.12)) {
        // It was somewhere else all along: the doubtful stretch before this was not the subject.
        if (!missing && Math.hypot(found.x - cx, found.y - cy) > Math.min(bw, bh)) for (let k = i - step, n = weak; n > 1 && out[k]; k -= step, n--) out[k].lost = true;
        best = found; score = v; missing = Math.max(missing, 1);
      }
    }
    for (const k of [0.94, 0.97, 1.03, 1.06]) {
      const s = clamp(scale * k, 0.25, 4), v = at(f, best.x, best.y, s);
      if (v > score + 0.004) { score = v; nextScale = s; }
    }
    if (nextScale !== scale) { best = search(f, best.x, best.y, nextScale, 1, 1, 0.5); score = at(f, best.x, best.y, nextScale); }
    // Walking back, a glimpse is doubtful for a few frames only. Longer is the edge of what it was hidden behind.
    if (until !== null && weak > GLIMPSE) return;
    // Once gone, a weak match is not enough: it would settle on some piece of background.
    if (score >= (until !== null ? 0.64 : missing >= 2 ? 0.68 : LOST)) {
      if (!missing) { vx = vx * 0.4 + (best.x - cx) * 0.6; vy = vy * 0.4 + (best.y - cy) * 0.6; } else { vx = 0; vy = 0; }
      cx = best.x; cy = best.y; scale = nextScale; missing = 0;
      if (score >= SURE) {
        at(f, cx, cy, scale);
        if (scratch.first >= 0.75) for (let k = 0; k < learned.length; k++) learned[k] = learned[k] * 0.94 + scratch[k] * 0.06;
      }
      out[i] = { cx, cy, w: box.w * scale, h: box.h * scale, score, lost: false };
    } else {
      // Walking out of the picture: keep going at the same pace until it is outside, half a face is still a face.
      const inside = px + bw / 2 > 0 && px - bw / 2 < W && py + bh / 2 > 0 && py - bh / 2 < H, onEdge = px - bw / 2 < 1 || px + bw / 2 > W - 1 || py - bh / 2 < 1 || py + bh / 2 > H - 1;
      if (inside && onEdge && Math.hypot(vx, vy) > 0.3 && missing < 45) { cx = px; cy = py; missing++; out[i] = { cx, cy, w: bw, h: bh, score: Math.max(0, score), lost: true }; continue; }
      // Gone (behind something, outside, a cut): keep the last place and look in a wider area.
      if (until !== null) return; // walking back to the moment it reappeared: stop where it is gone
      missing++; vx *= 0.5; vy *= 0.5;
      out[i] = { cx, cy, w: box.w * scale, h: box.h * scale, score: Math.max(0, score), lost: true };
    }
  }
}

/** Points that a straight line between their neighbours explains within `tolerance` are dropped (Douglas–Peucker). */
export function simplifyKeys(keys, tolerance = 0.0025) {
  if (keys.length <= 2) return keys;
  const keep = new Uint8Array(keys.length); keep[0] = keep[keys.length - 1] = 1;
  const stack = [[0, keys.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let worst = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const p = (keys[i][0] - keys[a][0]) / (keys[b][0] - keys[a][0]);
      let e = 0; for (let k = 1; k < keys[i].length; k++) e = Math.max(e, Math.abs(keys[i][k] - (keys[a][k] + (keys[b][k] - keys[a][k]) * p)));
      if (e > worst) { worst = e; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return keys.filter((_, i) => keep[i]);
}

/**
 * Follow `box` ({x, y, w, h} fractions of the picture, top-left) that is right at frame `index`, forwards and
 * backwards. Returns { keys: [[t, x, y, w, h]…] (source seconds), lost: [[from, to]…], coverage, confidence, minScore }.
 */
export function trackBox(decoded, box, index, { start = 0 } = {}) {
  const { frames, width: W, height: H, fps } = decoded;
  const px = { cx: (box.x + box.w / 2) * W, cy: (box.y + box.h / 2) * H, w: box.w * W, h: box.h * H };
  if (px.w < 6 || px.h < 6) throw new StudioError('TRACK_TOO_SMALL', 'The box is too small to follow. Take a larger box around the subject (at least about 1.5% of the picture width).');
  const i0 = Math.max(0, Math.min(frames.length - 1, index));
  const look = patch(frames[i0], W, H, px.cx, px.cy, px.w, px.h);
  if (look.sd < 5) throw new StudioError('TRACK_PLAIN', 'The box holds an even area without detail, so there is nothing to recognise. Take in an edge, eyes, text or a corner of the subject.');
  const rows = new Array(frames.length); rows[i0] = { ...px, score: 1, lost: false };
  follow(decoded, px, i0, 1, rows); follow(decoded, px, i0, -1, rows);
  // It is recognised again a little after it comes back into view: walk back from there, so that the first
  // glimpses are covered too (that is what a hidden face or plate needs).
  for (const [side, step] of [[1, -1], [-1, 1]]) for (let i = i0 + side; i > 0 && i < rows.length - 1; i += side) {
    if (rows[i].lost && !rows[i + side].lost) {
      let end = i; while (rows[end]?.lost) end -= side;
      const back = []; follow(decoded, rows[i + side], i + side, step, back, end);
      for (let k = i; k !== end && back[k]; k -= side) rows[k] = back[k];
    }
  }
  // One sample of jitter is smoothed away; a real move is not.
  const smooth = rows.map((r, i) => {
    const a = rows[i - 1] ?? r, b = rows[i + 1] ?? r, m = k => (a[k] + 2 * r[k] + b[k]) / 4;
    return { ...r, cx: m('cx'), cy: m('cy'), w: m('w'), h: m('h') };
  });
  const lost = []; let from = null;
  rows.forEach((r, i) => { if (r.lost && from === null) from = i; if (!r.lost && from !== null) { lost.push([from, i - 1]); from = null; } });
  if (from !== null) lost.push([from, rows.length - 1]);
  const found = rows.filter(r => !r.lost), scores = found.map(r => r.score).sort((a, b) => a - b);
  const coverage = found.length / rows.length, low = scores[Math.floor(scores.length * 0.1)] ?? 0;
  const keys = smooth.map((r, i) => [start + i / fps, (r.cx - r.w / 2) / W, (r.cy - r.h / 2) / H, r.w / W, r.h / H]);
  let tolerance = 0.002, simple = simplifyKeys(keys, tolerance);
  while (simple.length > 200) { tolerance *= 1.5; simple = simplifyKeys(keys, tolerance); }
  return {
    keys: simple.map(k => [r3(k[0]), ...k.slice(1).map(r4)]), samples: frames.length, fps,
    lost: lost.map(([a, b]) => [r3(start + a / fps), r3(start + (b + 1) / fps)]), coverage: r3(coverage), lowScore: r3(low),
    confidence: coverage < 0.75 || low < 0.6 ? 'low' : coverage < 0.97 || low < 0.75 ? 'medium' : 'high',
  };
}

// ---------------------------------------------------------------- stored tracks

export const TRACK_USES = Object.freeze(['blur', 'pixelate', 'box', 'none']);
export const MAX_TRACKS = 20;
export function normalizeTracks(rows = []) {
  if (!Array.isArray(rows) || rows.length > MAX_TRACKS) throw new Error(`At most ${MAX_TRACKS} tracks.`);
  const seen = new Set();
  return rows.map((t, i) => {
    const bad = what => new Error(`Track ${i + 1}: ${what}`);
    const id = String(t?.id ?? '');
    if (!/^[a-z0-9]{1,24}$/.test(id) || seen.has(id)) throw bad('needs its own id (a–z, 0–9).');
    seen.add(id);
    const sourceIndex = Number(t.sourceIndex);
    if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex > 23) throw bad('unknown source.');
    if (!Array.isArray(t.keys) || !t.keys.length || t.keys.length > 400) throw bad('needs 1 to 400 keys.');
    let last = -1;
    const keys = t.keys.map(k => {
      if (!Array.isArray(k) || k.length !== 5 || !k.every(Number.isFinite)) throw bad('a key is [source second, x, y, w, h].');
      if (k[0] <= last) throw bad('keys must be in order of time.');
      if (k[0] > 7200 || k[1] < -1 || k[1] > 2 || k[2] < -1 || k[2] > 2 || !(k[3] > 0 && k[3] <= 2 && k[4] > 0 && k[4] <= 2)) throw bad('a key is outside the picture.');
      last = k[0]; return [r3(k[0]), ...k.slice(1).map(r4)];
    });
    const mode = t.mode ?? 'blur';
    if (!TRACK_USES.includes(mode)) throw bad(`mode ${TRACK_USES.join(', ')}.`);
    const color = t.color === undefined || t.color === '' ? '#000000' : String(t.color).toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(color)) throw bad('color must be #rrggbb.');
    const unit = (v, d, name, max = 1) => { const x = v === undefined ? d : Number(v); if (!Number.isFinite(x) || x < 0 || x > max) throw bad(`${name} must be 0–${max}.`); return r3(x); };
    return { id, label: String(t.label ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 60), sourceIndex, mode, strength: unit(t.strength, 0.7, 'strength'), color, pad: unit(t.pad, 0.15, 'pad', 1),
      ...(t.whole ? { whole: true } : {}), ...(Array.isArray(t.lost) && t.lost.length ? { lost: t.lost.slice(0, 40).map(([a, b]) => [r3(Number(a) || 0), r3(Number(b) || 0)]) } : {}), keys };
  });
}

/** How a shot shows its source at part `p` (0–1) of the shot: the map source → frame, with zoom, pan and follow. */
export function framingAt(clip, transform, p, outAspect, { cover = false, path = null } = {}) {
  const a = Number(clip.sourceAspect) || 16 / 9;
  if (transform.framing !== 'fill') return framingMap(a, outAspect, { cover });
  const e = p * p * (3 - 2 * p), mix = (x, y, k) => x + (y - x) * k;
  const f = path ? interpolateKeys(path, p * clip.duration) : null;
  return framingMap(a, outAspect, { cover: true, zoom: f && f.length > 3 ? f[3] : mix(transform.zoom, transform.zoomEnd, p), focusX: f ? f[1] : mix(transform.focusX, transform.focusXEnd, e), focusY: f ? f[2] : mix(transform.focusY, transform.focusYEnd, e) });
}

/**
 * The tracked areas of a programme in the coordinates of one output: per shot that shows the tracked footage a
 * moving box { mode, strength, color, start, end, path: [[t, x, y, w, h]…] } in timeline seconds and fractions
 * of the output frame. `frameOf(clip, p)` gives the map source → output at part p of the shot.
 */
export function trackedRegions(tracks, clips, windows, frameOf) {
  const out = [];
  clips.forEach((clip, i) => {
    const [ws, we] = windows[i], speed = clip.speed || 1;
    for (const track of tracks) {
      if (track.mode === 'none' || track.sourceIndex !== clip.sourceIndex) continue;
      const a = Math.max(clip.start, track.keys[0][0]), b = Math.min(clip.end, track.keys.at(-1)[0] + 0.1);
      if (!(b - a > 0.01)) continue;
      // Sample at the keys, and often enough that a zoom or a pan of the shot itself is followed too.
      const times = new Set([a, b]);
      for (const k of track.keys) if (k[0] > a && k[0] < b) times.add(k[0]);
      const extra = Math.min(200, Math.ceil((b - a) / 0.25)); for (let k = 1; k < extra; k++) times.add(a + (b - a) * k / extra);
      const pad = track.pad ?? 0.15, stab = clip.stabilize > 0 ? 0.04 : 0;
      let run = [], before = null;
      const flush = () => { if (run.length > 1) out.push({ mode: track.mode, strength: track.strength, color: track.color, start: run[0][0], end: run.at(-1)[0], path: simplifyKeys(run, 0.0015) }); run = []; };
      for (const s of [...times].sort((x, y) => x - y)) {
        let [, x, y, w, h] = interpolateKeys(track.keys, s);
        x -= w * pad / 2 + stab; y -= h * pad / 2 + stab; w *= 1 + pad; h *= 1 + pad; w += stab * 2; h += stab * 2;
        if (clip.mirror) x = 1 - x - w;
        const t = ws + (s - clip.start) / speed, m = frameOf(clip, clamp((s - clip.start) / (clip.end - clip.start)));
        const X0 = m.kx * x + m.bx, Y0 = m.ky * y + m.by, X1 = X0 + m.kx * w, Y1 = Y0 + m.ky * h;
        const point = [Math.min(t, we), X0, Y0, X1 - X0, Y1 - Y0];
        // Outside the frame nothing is drawn; the step across the edge is, on both sides.
        if (X1 <= 0.002 || X0 >= 0.998 || Y1 <= 0.002 || Y0 >= 0.998) { if (run.length) { run.push(point); flush(); } before = point; continue; }
        if (!run.length && before) run.push(before);
        run.push(point); before = null;
      }
      flush();
    }
  });
  return out;
}

/** Pieces of a path whose box size changes at most ~30%: each is drawn with one fixed size. */
function sizePieces(path, maxPoints = 90) {
  const pieces = []; let cur = [path[0]], lo = [path[0][3], path[0][4]], hi = [...lo];
  for (const p of path.slice(1)) {
    lo = [Math.min(lo[0], p[3]), Math.min(lo[1], p[4])]; hi = [Math.max(hi[0], p[3]), Math.max(hi[1], p[4])];
    cur.push(p);
    if (hi[0] > lo[0] * 1.3 || hi[1] > lo[1] * 1.3 || cur.length >= maxPoints) { pieces.push(cur); cur = [p]; lo = [p[3], p[4]]; hi = [...lo]; }
  }
  if (cur.length > 1) pieces.push(cur);
  return pieces;
}
/** FFmpeg expression (variable `name`) through [[t, v]…]: straight lines between points, held outside them. */
export function pathExpression(points, name = 't') {
  if (points.length === 1) return String(points[0][1]);
  const n = v => Number(v.toFixed(4)), parts = [`lt(${name},${n(points[0][0])})*${n(points[0][1])}`];
  for (let i = 1; i < points.length; i++) {
    const [a, x] = points[i - 1], [b, y] = points[i];
    if (b - a < 1e-4) continue;
    parts.push(`gte(${name},${n(a)})*lt(${name},${n(b)})*(${n(x)}+${((y - x) / (b - a)).toFixed(5)}*(${name}-${n(a)}))`);
  }
  parts.push(`gte(${name},${n(points.at(-1)[0])})*${n(points.at(-1)[1])}`);
  return parts.join('+').replaceAll('+-', '-');
}

/** Filtergraph lines that cover moving areas on pad `input`; same contract as regionFilter in pro.mjs. */
export function movingRegionFilter(moving, { input, width, height, offset = 0, duration, hidden = [], prefix = 'mv' }) {
  const lines = []; let current = input, k = 0;
  for (const g of moving) for (const piece of sizePieces(g.path)) {
    const a = Math.max(0, piece[0][0] - offset), b = Math.min(duration, piece.at(-1)[0] - offset);
    if (!(b - a > 0.005)) continue;
    const even = v => Math.max(4, Math.ceil(v / 2) * 2);
    const w = Math.min(width, even(Math.max(...piece.map(p => p[3])) * width)), h = Math.min(height, even(Math.max(...piece.map(p => p[4])) * height));
    const place = (p, size, full, i) => clamp((p[i] + p[i + 2] / 2) * full - size / 2, 0, full - size);
    const x = pathExpression(piece.map(p => [p[0] - offset, place(p, w, width, 1)])), y = pathExpression(piece.map(p => [p[0] - offset, place(p, h, height, 2)]));
    const under = hidden.map(([p, q]) => [p - offset, q - offset]).filter(([p, q]) => q > p && p < b && q > a);
    const enable = `enable='gte(t,${(a - 0.0005).toFixed(4)})*lt(t,${(b + 0.0005).toFixed(4)})${under.map(([p, q]) => `*not(between(t,${p.toFixed(3)},${q.toFixed(3)}))`).join('')}'`;
    const cover = g.mode === 'box' ? `drawbox=x=0:y=0:w=iw:h=ih:color=0x${g.color.slice(1)}:t=fill`
      : g.mode === 'pixelate' ? (() => { const cell = Math.max(4, Math.round(Math.min(w, h) * (0.04 + 0.16 * g.strength))); return `scale=${Math.max(2, Math.round(w / cell))}:${Math.max(2, Math.round(h / cell))}:flags=area,scale=${w}:${h}:flags=neighbor`; })()
        : (() => { const radius = Math.max(1, Math.min(Math.floor(Math.min(w, h) / 4) - 1, Math.round(Math.min(w, h) * (0.05 + 0.2 * g.strength)))); return `boxblur=luma_radius=${radius}:luma_power=2:chroma_radius=${Math.max(1, Math.floor(radius / 2))}:chroma_power=2`; })();
    lines.push(`[${current}]split=2[${prefix}${k}a][${prefix}${k}b]`);
    lines.push(`[${prefix}${k}b]crop=${w}:${h}:x='${x}':y='${y}',${cover}[${prefix}${k}c]`);
    lines.push(`[${prefix}${k}a][${prefix}${k}c]overlay=x='${x}':y='${y}':${enable}[${prefix}${k}]`);
    current = `${prefix}${k}`; k++;
  }
  return { lines, output: current };
}

/**
 * The focus path of a crop that follows a track: [[second of the shot, focusX, focusY]…]. Moves like a camera
 * operator: the subject's path is smoothed over about a second, so the frame glides instead of shaking along.
 */
export function followPath(track, clip, transform, outAspect) {
  const a = Number(clip.sourceAspect) || 16 / 9, speed = clip.speed || 1, D = clip.duration, n = Math.max(2, Math.min(600, Math.ceil(D * 10) + 1));
  const centre = Array.from({ length: n }, (_, i) => {
    const t = D * i / (n - 1), [, x, y, w, h] = interpolateKeys(track.keys, clip.start + t * speed);
    return [t, clip.mirror ? 1 - (x + w / 2) : x + w / 2, y + h / 2];
  });
  const sigma = 0.45, reach = Math.ceil(sigma * 2.5 / (D / (n - 1)));
  const path = centre.map(([t], i) => {
    let sw = 0, sx = 0, sy = 0;
    for (let k = -reach; k <= reach; k++) { const c = centre[clamp(i + k, 0, n - 1)], g = Math.exp(-0.5 * ((k * D / (n - 1)) / sigma) ** 2); sw += g; sx += g * c[1]; sy += g * c[2]; }
    const p = D ? t / D : 0, zoom = transform.zoom + (transform.zoomEnd - transform.zoom) * p, cover = Math.max(outAspect / a, 1) * zoom;
    const winX = outAspect / (a * cover), winY = 1 / cover; // part of the source picture that is in the frame
    const focus = (c, win) => (win >= 0.999 ? 0.5 : clamp((c - win / 2) / (1 - win)));
    return [t, r4(focus(sx / sw, winX)), r4(focus(sy / sw, winY))];
  });
  return simplifyKeys(path, 0.006).slice(0, 120);
}
