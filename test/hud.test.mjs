// Parts of the picture that stand still over moving footage are found and put on top of a vertical crop.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-hud-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { stillParts, insetsFor } = await import('../src/hud.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';
const W = 256, H = 144;

/** Frames of a world that moves, with optional still boxes [x, y, w, h] in pixels drawn over it. */
function frames(boxes, { moving = true, n = 24 } = {}) {
  return Array.from({ length: n }, (_, k) => {
    const f = new Uint8Array(W * H), s = moving ? k * 13 : 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) f[y * W + x] = 128 + 60 * Math.sin((x + s) / 7) * Math.cos((y + s * 0.6) / 6) + 40 * Math.sin((x * 2 - y + s * 2) / 11);
    for (const [bx, by, bw, bh] of boxes) for (let y = by; y < by + bh; y++) for (let x = bx; x < bx + bw; x++) { const edge = x - bx < 2 || y - by < 2 || bx + bw - x <= 2 || by + bh - y <= 2; f[y * W + x] = edge ? 250 : 40 + (k * 31 + x * 3) % 60; }
    return f;
  });
}

test('hud: still parts are found where they are; a moving world and a still camera report none', () => {
  const { parts } = stillParts(frames([[200, 6, 48, 36], [8, 116, 60, 10]]));
  assert.equal(parts.length, 2);
  const [cam, bar] = parts; for (const [p, want] of [[cam, [200 / W, 6 / H, 48 / W, 36 / H]], [bar, [8 / W, 116 / H, 60 / W, 10 / H]]]) [p.x, p.y, p.w, p.h].forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.04, `${JSON.stringify(p)} vs ${want}`));
  assert.deepEqual(stillParts(frames([])).parts, []);
  const tripod = stillParts(frames([[200, 6, 48, 36]], { moving: false })); assert.deepEqual(tripod.parts, []); assert.ok(tripod.still > 0.6);
});

test('hud: only what the crop loses goes on top, one at the top and one at the bottom', () => {
  const cam = { x: 0.78, y: 0.03, w: 0.2, h: 0.26 }, bar = { x: 0.02, y: 0.8, w: 0.2, h: 0.06 }, score = { x: 0.42, y: 0.01, w: 0.16, h: 0.08 }, map = { x: 0.02, y: 0.03, w: 0.12, h: 0.2 };
  assert.deepEqual(insetsFor([cam, bar, score, map], 16 / 9).map(i => [i.x, i.position]), [[0.78, 'top'], [0.02, 'bottom']]);
  assert.deepEqual(insetsFor([score], 16 / 9), []); assert.deepEqual(insetsFor([cam], 9 / 16), [], 'an upright recording loses nothing');
});

test('hud in the studio: find changes nothing, apply is one revision with the face cam on top', { skip, timeout: 120_000 }, async () => {
  const file = path.join(root, 'game.mp4');
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'cellauto=s=640x360:r=10:rule=110', '-filter_complex', '[0]boxblur=2,scroll=h=0.017:v=0.011,drawbox=x=500:y=16:w=120:h=90:color=0x303030:t=fill,drawbox=x=500:y=16:w=120:h=90:color=white:t=4', '-t', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  assert.equal(made.status, 0, String(made.stderr));
  const p = await studio.createProject({ name: 'Game', inputs: [file] }), saved = await studio.saveProject(p.id, { revision: 1, clips: [{ sourceIndex: 0, start: 2, end: 8 }] });
  const found = await studio.reframeProject(p.id, { revision: saved.revision, hud: 'find' });
  assert.equal(found.sources[0].parts.length, 1, JSON.stringify(found.sources[0])); assert.equal((await studio.getProject(p.id)).revision, saved.revision);
  const done = await studio.reframeProject(p.id, { revision: saved.revision, hud: 'apply' });
  assert.equal(done.applied, 1); assert.equal(done.project.revision, saved.revision + 1);
  const [i] = done.project.options.insets; assert.ok(Math.abs(i.x - 500 / 640) < 0.03 && Math.abs(i.w - 120 / 640) < 0.05 && i.position === 'top', JSON.stringify(i));
  await assert.rejects(studio.reframeProject(p.id, { revision: done.project.revision, hud: 'yes' }), { code: 'INVALID_ARGUMENTS' });
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
