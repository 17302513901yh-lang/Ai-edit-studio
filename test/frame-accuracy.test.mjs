// Every frame of a render is the source frame the edit asks for. The source carries its frame number in the picture.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-frames-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { findFfmpegTools, pictureSeek } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';
const W = 384, H = 216, BITS = 12;

function numbered(file, frames, rate) {
  const raw = Buffer.alloc(W * H * frames, 60);
  for (let n = 0; n < frames; n++) for (let b = 0; b < BITS; b++) for (let y = 80; y < 136; y++) raw.fill((n >> b) & 1 ? 235 : 16, n * W * H + y * W + b * 32, n * W * H + y * W + (b + 1) * 32);
  const r = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', rate, '-i', 'pipe:0', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', file], { input: raw, maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, String(r.stderr));
}
function read(file) {
  const raw = spawnSync(tools.ffmpeg, ['-v', 'error', '-i', file, '-vf', `scale=${W}:${H}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 29 }).stdout, out = [];
  for (let o = 0; o + W * H <= raw.length; o += W * H) { let n = 0; for (let b = 0; b < BITS; b++) if (raw[o + 108 * W + b * 32 + 16] > 125) n |= 1 << b; out.push(n); }
  return out;
}

test('a cut on a frame shows that frame, also when its time in milliseconds is rounded up', { skip }, async () => {
  assert.equal(pictureSeek(0), '0.0000'); assert.equal(pictureSeek(2.267), '2.2664');
  const file = path.join(root, 'numbered.mp4'); numbered(file, 900, '30');
  // first frames 5, 28, 51 …: a third of these times round up in milliseconds (68/30 = 2.26667 → 2.267)
  const plan = Array.from({ length: 30 }, (_, i) => ({ first: 5 + i * 29, frames: 16 + i % 5 })), ms = n => Math.round(n / 30 * 1000) / 1000;
  assert.ok(plan.filter(p => ms(p.first) > p.first / 30).length >= 8);
  const p = await studio.createProject({ name: 'Frames', inputs: [file], options: { fadeIn: 0, fadeOut: 0 } });
  const saved = await studio.saveProject(p.id, { revision: 1, clips: plan.map(x => ({ sourceIndex: 0, start: ms(x.first), end: ms(x.first + x.frames) })) });
  await studio.exportProject(p.id, { revision: saved.revision, preview: true });
  const { project: done } = await studio.waitProject(p.id, { timeoutSeconds: 200 }); assert.equal(done.status, 'ready', done.message);
  const want = plan.flatMap(x => Array.from({ length: x.frames }, (_, k) => x.first + k)), got = read(done.exports.at(-1).output);
  assert.deepEqual(got.slice(0, want.length), want);
  assert.ok(Math.abs(got.length - want.length) <= 1);
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
