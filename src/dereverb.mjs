// Less echo of the room in a recording: late reverberation is estimated and subtracted, on this computer, without a model.
//
// A room keeps sounding after a word has stopped, and that tail dies away at a fixed rate (its reverberation time, T60).
// So what is heard now contains what was heard a moment ago, only weaker, by an amount T60 tells. That part is taken out
// per frequency (statistical model of Lebart, Boucher and Denbigh, 2001). T60 is measured from the recording itself:
// no sound can stop faster than the room lets it, so the fastest decays that occur show the room.
//
// What it cannot do: bring back a voice that is far away from the microphone, or take out the first reflections.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { once } from 'node:events';
import { endWithJob, jobStopped, killProcess } from './process.mjs';
import { StudioError } from './paths.mjs';
import { findFfmpegTools } from './ffmpeg.mjs';

export const DRY_VERSION = 1;
const RATE = 48000, N = 2048, HOP = 512, BINS = N / 2 + 1, FRAME = HOP / RATE;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), r2 = v => Math.round(v * 100) / 100;

// ---------------------------------------------------------------- transform (complex, in place, size N)
const REV = new Uint32Array(N), COS = new Float64Array(N / 2), SIN = new Float64Array(N / 2), WINDOW = new Float64Array(N);
for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); REV[i] = r; WINDOW[i] = Math.sin(Math.PI * i / N); }
for (let i = 0; i < N / 2; i++) { COS[i] = Math.cos(2 * Math.PI * i / N); SIN[i] = -Math.sin(2 * Math.PI * i / N); }
function transform(re, im, inverse = false) {
  for (let i = 0; i < N; i++) { const j = REV[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let j = 0; j < half; j++) {
      const wr = COS[j * step], wi = inverse ? -SIN[j * step] : SIN[j * step];
      for (let a = j; a < N; a += size) { const b = a + half, xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr; re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; }
    }
  }
}

// ---------------------------------------------------------------- measuring the room
const BANDS = [[350, 700], [700, 1400], [1400, 2800], [2800, 5600]].map(b => b.map(f => Math.round(f * N / RATE)));
/** Collects the level per band and frame, and reads the reverberation time from the way sounds stop. */
export class RoomMeter {
  constructor() { this.levels = BANDS.map(() => []); }
  add(power) { BANDS.forEach(([a, b], k) => { let s = 0; for (let i = a; i < b; i++) s += power[i]; this.levels[k].push(10 * Math.log10(s + 1e-12)); }); }
  /** { t60, decays } in seconds; t60 is null when too few sounds stop clearly (music, constant noise, a short clip). */
  result() {
    const bands = [];
    let decays = 0;
    for (const raw of this.levels) {
      if (raw.length < 40) continue;
      const db = raw.map((_, i) => { let t = 0, n = 0; for (let k = Math.max(0, i - 2); k <= Math.min(raw.length - 1, i + 2); k++) { t += raw[k]; n++; } return t / n; }), sorted = [...db].sort((a, b) => a - b);
      const floor = sorted[Math.floor(sorted.length * 0.05)], loud = sorted[Math.floor(sorted.length * 0.9)], times = [];
      for (let i = 1; i < db.length - 8; i++) {
        if (!(db[i] >= db[i - 1] && db[i] > db[i + 1] && db[i] > loud - 15)) continue;
        let j = i; while (j + 1 < db.length && (db[j + 1] < db[j] || (j + 2 < db.length && db[j + 2] < db[j] - 0.3))) j++;
        // leave out the first 3 frames (the voice itself stopping) and everything within 6 dB of the noise
        const a = i + 3; let b = j; while (b > a && db[b] < floor + 6) b--;
        if (b - a < 5 || db[a] - db[b] < 8) { i = j; continue; }
        let sx = 0, sy = 0, sxx = 0, sxy = 0; const n = b - a + 1;
        for (let k = a; k <= b; k++) { const x = (k - a) * FRAME; sx += x; sy += db[k]; sxx += x * x; sxy += x * db[k]; }
        const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
        if (slope < -15) times.push(-60 / slope);
        i = j;
      }
      decays += times.length;
      if (times.length >= 4) { times.sort((x, y) => x - y); bands.push(times[Math.floor(times.length * 0.4)]); }
    }
    if (bands.length < 2) return { t60: null, decays };
    bands.sort((x, y) => x - y);
    return { t60: r2(clamp(bands[Math.floor(bands.length / 2)], 0.05, 3)), decays };
  }
}

// ---------------------------------------------------------------- taking it out
/**
 * Works through interleaved stereo float samples in blocks. Left and right go through one transform (as the real and the
 * imaginary part) and get the same reduction, so the stereo picture stays where it is. Output is as long as the input.
 */
export class Dereverb {
  constructor({ t60, strength = 0.6, measureOnly = false }) {
    this.measureOnly = measureOnly; this.meter = measureOnly ? new RoomMeter() : null;
    this.delay = Math.round(0.055 / FRAME); // what sounds within about 55 ms belongs to the word itself
    const s = clamp(strength, 0, 1);
    this.decay = measureOnly ? 0 : Math.exp(-2 * (3 * Math.LN10 / t60) * this.delay * FRAME);
    this.over = 0.6 + 1.1 * s; this.floor = 10 ** (-(6 + 14 * s) / 20);
    this.inL = new Float64Array(N); this.inR = new Float64Array(N); this.fill = N - HOP; this.skip = N - HOP;
    this.outL = new Float64Array(N); this.outR = new Float64Array(N);
    this.smooth = null; this.past = []; this.gain = new Float64Array(BINS).fill(1); this.samples = 0; this.written = 0;
    this.re = new Float64Array(N); this.im = new Float64Array(N); this.power = new Float64Array(BINS); this.next = new Float64Array(BINS);
  }
  frame() {
    const { re, im, power, inL, inR } = this;
    for (let i = 0; i < N; i++) { re[i] = inL[i] * WINDOW[i]; im[i] = inR[i] * WINDOW[i]; }
    transform(re, im);
    for (let k = 0; k < BINS; k++) { const m = (N - k) % N; power[k] = (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]) / 2; }
    if (this.measureOnly) { this.meter.add(power); return; }
    this.smooth ??= Float64Array.from(power);
    const smooth = this.smooth, old = this.past.length >= this.delay ? this.past.shift() : null, { next, gain } = this;
    for (let k = 0; k < BINS; k++) {
      smooth[k] = 0.45 * smooth[k] + 0.55 * power[k];
      const late = old ? this.over * this.decay * old[k] : 0;
      next[k] = Math.max(this.floor, Math.sqrt(Math.max(0, 1 - late / (smooth[k] + 1e-12))));
    }
    const keep = old ?? new Float64Array(BINS); keep.set(smooth); this.past.push(keep);
    // Neighbouring frequencies and moments share their reduction a little: without it single tones start to warble.
    for (let k = 0; k < BINS; k++) {
      const wide = 0.25 * next[Math.max(0, k - 1)] + 0.5 * next[k] + 0.25 * next[Math.min(BINS - 1, k + 1)];
      gain[k] = wide > gain[k] ? 0.3 * gain[k] + 0.7 * wide : 0.55 * gain[k] + 0.45 * wide;
      re[k] *= gain[k]; im[k] *= gain[k]; if (k && k < N / 2) { re[N - k] *= gain[k]; im[N - k] *= gain[k]; }
    }
    transform(re, im, true);
    // window twice at 75 % overlap: the squares add up to 2
    for (let i = 0; i < N; i++) { const w = WINDOW[i] / (2 * N); this.outL[i] += re[i] * w; this.outR[i] += im[i] * w; }
  }
  /** @param {Float32Array} block interleaved stereo → Float32Array with the samples that are finished */
  push(block, last = false) {
    const out = this.measureOnly ? null : new Float32Array(block.length + N * 4); let used = 0;
    const step = () => {
      this.frame();
      if (!this.measureOnly) {
        for (let i = 0; i < HOP; i++) { if (this.skip > 0) { this.skip--; continue; } if (last && this.written >= this.samples) break; out[used++] = this.outL[i]; out[used++] = this.outR[i]; this.written++; }
        this.outL.copyWithin(0, HOP); this.outL.fill(0, N - HOP); this.outR.copyWithin(0, HOP); this.outR.fill(0, N - HOP);
      }
      this.inL.copyWithin(0, HOP); this.inR.copyWithin(0, HOP); this.fill = N - HOP;
    };
    for (let i = 0; i + 1 < block.length; i += 2) { this.inL[this.fill] = block[i]; this.inR[this.fill] = block[i + 1]; this.samples++; if (++this.fill === N) step(); }
    if (last) for (let k = 0; k < N / HOP && (this.measureOnly ? k < 1 : this.written < this.samples); k++) { this.inL.fill(0, this.fill); this.inR.fill(0, this.fill); step(); }
    return this.measureOnly ? null : out.subarray(0, used);
  }
}

/** The sound of a file as blocks of interleaved stereo float samples at 48 kHz. */
async function* soundOf(file, { tools = findFfmpegTools(), start = 0, seconds = null } = {}) {
  const child = endWithJob(spawn(tools.ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', ...(start > 0 ? ['-ss', start.toFixed(3)] : []), '-i', file, ...(seconds ? ['-t', seconds.toFixed(3)] : []),
    '-vn', '-map', '0:a:0', '-af', 'aresample=48000:async=1:first_pts=0', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { windowsHide: true }));
  let err = '', failure = null; child.stderr.on('data', c => { err = (err + c).slice(-1500); }); child.once('error', e => { failure = e; });
  const closed = new Promise(r => child.once('close', r));
  let rest = Buffer.alloc(0), any = false;
  try {
    for await (const chunk of child.stdout) {
      const data = rest.length ? Buffer.concat([rest, chunk]) : chunk, whole = data.length - data.length % 8; rest = data.subarray(whole);
      if (whole) { any = true; yield new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + whole)); }
    }
    const code = await closed;
    if (child.stoppedByJob) throw jobStopped();
    if (failure || (code !== 0 && !any)) throw new StudioError('INVALID_AUDIO', `The sound could not be read. ${failure?.message ?? err.trim()}`.trim());
  } finally { if (child.exitCode === null) killProcess(child); }
}

/** The reverberation time of a recording, from its first minutes: { t60, decays }. */
export async function measureRoom(file, { seconds = 180, tools } = {}) {
  const meter = new Dereverb({ measureOnly: true });
  for await (const block of soundOf(file, { seconds, tools })) meter.push(block);
  return meter.meter.result();
}

/** Writes (a part of) the recording's sound with less room echo as a 16-bit 48 kHz stereo WAV of the same length. */
export async function writeDry(file, output, { t60, strength, start = 0, seconds = null, duration = 0, tools, onProgress } = {}) {
  const work = new Dereverb({ t60, strength }), out = fs.createWriteStream(output), head = Buffer.alloc(44);
  let bytes = 0, seen = 0, failure = null; out.on('error', e => { failure = e; });
  const write = async data => {
    if (failure) throw failure; if (!data.length) return;
    const pcm = Buffer.allocUnsafe(data.length * 2); for (let i = 0; i < data.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767))), i * 2);
    bytes += pcm.length; if (!out.write(pcm)) await once(out, 'drain');
  };
  try {
    out.write(head);
    for await (const block of soundOf(file, { tools, start, seconds })) { await write(work.push(block)); seen += block.length / 2 / RATE; if (duration) onProgress?.(Math.min(1, seen / duration)); }
    await write(work.push(new Float32Array(0), true));
  } catch (e) { out.destroy(); throw e; }
  await new Promise((ok, no) => { out.once('error', no); out.end(ok); });
  const size = Math.min(bytes, 0xffffffff - 36); // over 4 GB (6 hours) FFmpeg reads to the end of the file
  head.write('RIFF', 0); head.writeUInt32LE(size + 36, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(size, 40);
  const fd = await fs.promises.open(output, 'r+'); try { await fd.write(head, 0, 44, 0); } finally { await fd.close(); }
  return { seconds: bytes / 4 / RATE };
}
