// A face cam, map or score of the source shown again on top of a vertical crop.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-insets-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { insetBox } = await import('../public/edit-ops.js');
const { normalizeInsets } = await import('../src/pro.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';

test('insets: checked, and placed inside an upright frame in the shape of the source part', () => {
  assert.deepEqual(normalizeInsets([{ x: 0.7, y: 0, w: 0.3, h: 0.3 }]), [{ x: 0.7, y: 0, w: 0.3, h: 0.3, position: 'top', size: 1 }]);
  for (const bad of [{ x: 0.9, y: 0, w: 0.3, h: 0.3 }, { x: 0, y: 0, w: 0.3, h: 0.3, position: 'middle' }, { x: 0, y: 0, w: 0.3, h: null }, { x: 0, y: 0, w: 0.3, h: 0.3, size: 2 }, { x: 0, y: 0, w: 0.3, h: 0.3, sourceIndex: -1 }]) assert.throws(() => normalizeInsets([bad]), /Inset 1/);
  assert.throws(() => normalizeInsets([1, 2, 3, 4]), /At most 3/);
  const full = insetBox({ w: 0.3, h: 0.3, size: 1, position: 'top' }, 16 / 9, 1080, 1920);
  assert.deepEqual([full.x, full.y, full.w], [0, 0, 1]); assert.ok(Math.abs(full.h * 1920 - 1080 * 9 / 16) <= 2);
  const small = insetBox({ w: 0.2, h: 0.2, size: 0.4, position: 'bottom-right' }, 16 / 9, 1080, 1920);
  assert.ok(small.x + small.w < 1 && small.y + small.h < 1 && small.x > 0.5 && small.y > 0.5);
  assert.ok(insetBox({ w: 0.1, h: 0.9, size: 1, position: 'top' }, 16 / 9, 1080, 1920).h <= 0.5, 'never more than half the height');
});

test('insets: drawn in vertical renders only, follow mirroring and speed, and keep hidden what is hidden', { skip, timeout: 240_000 }, async () => {
  // grey picture; the corner at the top right is red with a green right half
  const file = path.join(root, 'hud.mp4');
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:s=1280x720:r=30:d=6,drawbox=x=960:y=0:w=160:h=180:color=0xD02020:t=fill,drawbox=x=1120:y=0:w=160:h=180:color=0x20C020:t=fill', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  assert.equal(made.status, 0, String(made.stderr));
  const inset = { x: 0.75, y: 0, w: 0.25, h: 0.25, position: 'top', size: 1 };
  const p = await studio.createProject({ name: 'HUD', inputs: [file], options: { fadeIn: 0, fadeOut: 0, look: 'neutral', insets: [inset] } });
  const base = { sourceIndex: 0, framing: 'fill', focusX: 0.2, focusY: 0.5 };
  let saved = await studio.saveProject(p.id, { revision: 1, clips: [{ ...base, id: 'a', start: 0, end: 2 }, { ...base, id: 'b', start: 2, end: 4, mirror: true, transition: 'fade', transitionSeconds: 0.4 }, { ...base, id: 'c', start: 4, end: 6, speed: 2 }] });
  assert.deepEqual(saved.options.insets, [inset]);
  const render = async shape => { await studio.exportProject(p.id, { revision: saved.revision, preview: true, previewFormat: shape }); const done = (await studio.waitProject(p.id, { timeoutSeconds: 200 })).project; assert.equal(done.status, 'ready', done.message); return done.exports.at(-1).output; };
  const colour = (out, time, fx, fy) => { const d = spawnSync(tools.ffmpeg, ['-v', 'error', '-ss', String(time), '-i', out, '-frames:v', '1', '-vf', 'scale=90:160,format=rgb24', '-f', 'rawvideo', '-']).stdout, i = (Math.round(fy * 160) * 90 + Math.round(fx * 90)) * 3; const [r, g, b] = d.subarray(i, i + 3); return r > 150 && g < 90 ? 'red' : g > 150 && r < 90 ? 'green' : r < 40 && g < 40 && b < 40 ? 'black' : Math.abs(r - g) < 25 ? 'grey' : `${r},${g},${b}`; };
  const upright = await render('vertical');
  assert.deepEqual([colour(upright, 1, 0.25, 0.1), colour(upright, 1, 0.75, 0.1), colour(upright, 1, 0.5, 0.6)], ['red', 'green', 'grey']);
  assert.deepEqual([colour(upright, 3, 0.25, 0.1), colour(upright, 3, 0.75, 0.1)], ['green', 'red'], 'a mirrored shot mirrors its inset');
  assert.deepEqual([colour(upright, 4.2, 0.25, 0.1), colour(upright, 4.2, 0.75, 0.1)], ['red', 'green'], 'a faster shot keeps it to its end');
  const wide = await render('landscape'); assert.equal(colour(wide, 1, 0.25, 0.1), 'grey');
  // the green half is hidden in the edit, so it is hidden in the inset as well: fixed area, then a followed one
  saved = await studio.editProject(p.id, { revision: saved.revision, operations: [{ op: 'replace', clips: [{ sourceIndex: 0, id: 'a', start: 0, end: 2 }] }, { op: 'set_options', options: { regions: [{ x: 0.87, y: 0, w: 0.13, h: 0.26, mode: 'box' }] } }] }).then(r => r.project);
  const hidden = await render('vertical'); assert.deepEqual([colour(hidden, 1, 0.25, 0.1), colour(hidden, 1, 0.75, 0.1)], ['red', 'black']);
  saved = await studio.editProject(p.id, { revision: saved.revision, operations: [{ op: 'set_options', options: { regions: [], tracks: [{ id: 't1', sourceIndex: 0, mode: 'box', color: '#000000', pad: 0, keys: [[0, 0.875, 0, 0.125, 0.25], [2, 0.875, 0, 0.125, 0.25]] }] } }] }).then(r => r.project);
  const followed = await render('vertical'); assert.deepEqual([colour(followed, 1, 0.25, 0.1), colour(followed, 1, 0.75, 0.1)], ['red', 'black']);
  // a long edit is rendered in segments: the area belongs to its time in the whole edit, not in the segment
  const parts = Array.from({ length: 6 }, (_, i) => ({ ...base, id: `s${i}`, start: i, end: i + 1 }));
  saved = await studio.editProject(p.id, { revision: saved.revision, operations: [{ op: 'replace', clips: parts }, { op: 'set_options', options: { tracks: [], regions: [{ x: 0.87, y: 0, w: 0.13, h: 0.26, mode: 'box', start: 4, end: 5 }], segmentedRender: 'on' } }] }).then(r => r.project);
  const long = await render('vertical'); assert.deepEqual([3.5, 4.5, 5.5].map(t => colour(long, t, 0.75, 0.1)), ['green', 'black', 'green']);
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
