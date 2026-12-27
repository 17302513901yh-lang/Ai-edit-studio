// Less room echo: measured on a voice-like signal in a computed room, so the clean answer is known.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-echo-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { Dereverb } = await import('../src/dereverb.mjs');
const { normalizeAudioRepair, audioRepairChain, echoAdvice } = await import('../src/polish.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';
const RATE = 48000;
const random = seed => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

/** Voice-like: short voiced syllables with formants, and pauses. */
function voice(seconds) {
  const out = new Float64Array(seconds * RATE), rnd = random(5); let t = 0.2;
  while (t < seconds - 0.7) {
    const length = 0.09 + rnd() * 0.14, pitch = 100 + rnd() * 50, formants = [400 + rnd() * 400, 1100 + rnd() * 900, 2500 + rnd() * 700];
    const from = Math.floor(t * RATE), n = Math.floor(length * RATE);
    for (let h = 1; h * pitch < 5000; h++) {
      const f = h * pitch, level = formants.reduce((s, c, k) => s + Math.exp(-(((f - c) / (120 + 60 * k)) ** 2)) / (k + 1), 0.02) * 0.12;
      for (let i = 0; i < n; i++) out[from + i] += level * Math.sin(2 * Math.PI * f * i / RATE + h) * Math.min(1, i / 480, (n - i) / 480);
    }
    t += length + (rnd() < 0.3 ? 0.35 + rnd() * 0.3 : 0.03 + rnd() * 0.05);
  }
  return out;
}
/** The same voice in a room: many random reflections that die away in t60 seconds. */
function inRoom(dry, t60) {
  const rnd = random(9), taps = Array.from({ length: 700 }, () => { const at = 0.004 + rnd() * t60; return [Math.floor(at * RATE), (rnd() < 0.5 ? -1 : 1) * 10 ** (-3 * at / t60)]; });
  const k = 1 / Math.sqrt(taps.reduce((s, [, g]) => s + g * g, 0)), wet = Float64Array.from(dry), early = Float64Array.from(dry);
  for (const [d, g] of taps) for (let i = d; i < dry.length; i++) { const v = dry[i - d] * g * k; wet[i] += v; if (d < 0.05 * RATE) early[i] += v; }
  return { wet, early };
}
const stereo = x => { const s = new Float32Array(x.length * 2); for (let i = 0; i < x.length; i++) { s[i * 2] = x[i]; s[i * 2 + 1] = x[i] * 0.5; } return s; };
const run = (work, s) => { const parts = []; for (let i = 0; i < s.length; i += 9998) { const o = work.push(s.subarray(i, i + 9998)); if (o) parts.push(Float32Array.from(o)); } const o = work.push(new Float32Array(0), true); if (o) parts.push(Float32Array.from(o)); return Float32Array.from(parts.flatMap(p => [...p])); };
const measure = s => { const m = new Dereverb({ measureOnly: true }); run(m, s); return m.meter.result(); };
/** Level in the pauses of the clean voice, against the level of the voice, in dB. */
const tail = (clean, x) => { let p = 0, pn = 0, v = 0, vn = 0; for (let a = 0; a + 2400 <= clean.length; a += 2400) { let c = 0, e = 0; for (let i = a; i < a + 2400; i++) { c += clean[i] ** 2; e += x[i] ** 2; } if (c < 1e-9) { p += e; pn++; } else if (c / 2400 > 1e-3) { v += e; vn++; } } return 10 * Math.log10((p / pn) / (v / vn)); };

test('echo: the room is measured, its tail gets weaker, the voice, the length and the stereo picture stay', () => {
  const clean = voice(12), dryRoom = measure(stereo(clean)), { wet, early } = inRoom(clean, 0.8), room = measure(stereo(wet));
  assert.ok(dryRoom.t60 === null || dryRoom.t60 < 0.3, `dry ${JSON.stringify(dryRoom)}`); assert.ok(room.t60 > 0.45 && room.t60 < 1.1, JSON.stringify(room));
  const out = run(new Dereverb({ t60: room.t60, strength: 0.7 }), stereo(wet));
  assert.equal(out.length, wet.length * 2);
  const left = Float64Array.from({ length: wet.length }, (_, i) => out[i * 2]), before = tail(clean, wet), after = tail(clean, left);
  assert.ok(after < before - 2.5, `the pauses: ${before.toFixed(1)} → ${after.toFixed(1)} dB`);
  const error = x => { let e = 0, r = 0, xy = 0, xx = 0; for (let i = 0; i < x.length; i++) { xy += x[i] * early[i]; xx += x[i] ** 2; } const g = xy / xx; for (let i = 0; i < x.length; i++) { e += (g * x[i] - early[i]) ** 2; r += early[i] ** 2; } return 10 * Math.log10(r / e); };
  assert.ok(error(left) > error(wet) + 0.4, `closer to the voice without the late echo: ${error(wet).toFixed(1)} → ${error(left).toFixed(1)} dB`);
  for (let i = 1000; i < out.length; i += 9973 * 2) assert.ok(Math.abs(out[i - i % 2 + 1] - out[i - i % 2] * 0.5) < 1e-4, 'both sides get the same reduction');
  const untouched = run(new Dereverb({ t60: 0.2, strength: 0 }), stereo(clean)); let diff = 0, all = 0; for (let i = 0; i < untouched.length; i += 2) { diff += (untouched[i] - clean[i / 2]) ** 2; all += clean[i / 2] ** 2; }
  assert.ok(10 * Math.log10(all / diff) > 15, 'a dry voice is hardly changed');
});

test('echo: settings are checked, and steady sound is not mistaken for a room', () => {
  assert.deepEqual(normalizeAudioRepair({ echo: 0.5 }), { hum: 0, declick: false, declip: false, denoise: 0, echo: 0.5 }); assert.equal(audioRepairChain({ echo: 0.5 }), '');
  assert.deepEqual(normalizeAudioRepair({ hum: 50 }), { hum: 50, declick: false, declip: false, denoise: 0 }, 'saved projects keep their shape');
  assert.throws(() => normalizeAudioRepair({ echo: 2 }), /echo/); assert.equal(echoAdvice(null), 0); assert.equal(echoAdvice(0.3), 0); assert.ok(echoAdvice(0.8) > 0.3 && echoAdvice(3) <= 0.9);
  assert.equal(measure(stereo(Float64Array.from({ length: RATE * 5 }, (_, i) => 0.2 * Math.sin(i / 20)))).t60, null);
});

test('echo in the studio: advice, a cleaned copy per recording, the same timing in the render, the original untouched', { skip, timeout: 240_000 }, async () => {
  const clean = voice(14), { wet } = inRoom(clean, 0.9), peak = wet.reduce((m, v) => Math.max(m, Math.abs(v)), 0), raw = path.join(root, 'voice.f32'), file = path.join(root, 'talk.mp4');
  await fs.writeFile(raw, Buffer.from(Float32Array.from(wet, v => v / peak * 0.6).buffer));
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=14', '-f', 'f32le', '-ar', String(RATE), '-ac', '1', '-i', raw, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
  assert.equal(made.status, 0, String(made.stderr)); const before = await fs.stat(file);
  const p = await studio.createProject({ name: 'Talk', inputs: [file], options: { fadeIn: 0, fadeOut: 0, loudnessTarget: 'off' } });
  const saved = await studio.saveProject(p.id, { revision: 1, clips: [{ sourceIndex: 0, start: 1, end: 6 }, { sourceIndex: 0, start: 7, end: 13 }] });
  const advice = await studio.audioRepairProject(p.id, { action: 'analyze' });
  assert.ok(advice.sources[0].roomSeconds > 0.45, JSON.stringify(advice.sources[0])); assert.ok(advice.sources[0].echo > 0); assert.equal(advice.sources[0].advice.echo, 0, 'without a transcript it is not applied by itself');
  const sound = async rev => { await studio.exportProject(p.id, { revision: rev, preview: true }); const { project: done } = await studio.waitProject(p.id, { timeoutSeconds: 200 }); assert.equal(done.status, 'ready', done.message); const b = spawnSync(tools.ffmpeg, ['-v', 'error', '-i', done.exports.at(-1).output, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { maxBuffer: 1 << 28 }).stdout; return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - b.length % 4)); };
  const plain = await sound(saved.revision), edit = await studio.audioRepairProject(p.id, { action: 'apply', revision: saved.revision, echo: 0.8 }), dry = await sound(edit.project.revision);
  assert.equal(dry.length, plain.length);
  const cut = Float64Array.from([...clean.subarray(RATE, 6 * RATE), ...clean.subarray(7 * RATE, 13 * RATE)]);
  assert.ok(tail(cut, dry) < tail(cut, plain) - 3, `${tail(cut, plain).toFixed(1)} → ${tail(cut, dry).toFixed(1)} dB`);
  assert.equal((await fs.readdir(path.join(root, 'studio', 'projects', p.id, 'dry'))).length, 1);
  const after = await fs.stat(file); assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs]);
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
