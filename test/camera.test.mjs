// Camera points inside a shot: what the render shows at a moment is what the points say, and hidden areas stay put.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-camera-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { applyOperations, cameraAt, cameraPath, normalizeCamera, coreClips, framingMap } = await import('../public/edit-ops.js');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';
const ctx = { sources: [{ duration: 20 }] }, set = (clips, props) => applyOperations({ clips, options: {} }, [{ op: 'set', clip: 0, ...props }], ctx).clips;
const points = [[2, 1, 0.5, 0.5], [4, 2, 0.1, 0.2], [6, 1.5, 0.9, 0.8]];

test('camera points: checked, eased in between, at rest outside, and kept in footage time through trims and splits', () => {
  for (const bad of [[[1, 3, 0.5, 0.5]], [[1, 1, 0.5]], [[1, 1, 0.5, 0.5], [1.01, 1, 0.5, 0.5]], [[1, 1, -1, 0.5]], 'x']) assert.throws(() => normalizeCamera(bad), /camera/);
  const [c] = set([{ id: 'a', sourceIndex: 0, start: 1, end: 7 }], { camera: [points[2], points[0], points[1]] });
  assert.equal(c.framing, 'fill'); assert.deepEqual(c.camera, points);
  assert.deepEqual(cameraAt(c, 1), { zoom: 1, focusX: 0.5, focusY: 0.5 }); assert.deepEqual(cameraAt(c, 4), { zoom: 2, focusX: 0.1, focusY: 0.2 }); assert.deepEqual(cameraAt(c, 3), { zoom: 1.5, focusX: 0.3, focusY: 0.35 }); assert.deepEqual(cameraAt(c, 9), { zoom: 1.5, focusX: 0.9, focusY: 0.8 });
  const cut = applyOperations({ clips: [c], options: {} }, [{ op: 'split', clip: 'a', sourceTime: 3 }, { op: 'trim', clip: 0, start: 1.5 }], ctx).clips;
  assert.deepEqual(cut.map(x => cameraAt(x, 3)), [cameraAt(c, 3), cameraAt(c, 3)], 'both halves show what the whole shot showed');
  const path = cameraPath({ ...c, speed: 2 }); assert.deepEqual([path[0][0], path.at(-1)[0]], [0, 3]); assert.ok(path.some(p => p[0] === 1.5 && p[3] === 2), 'half the time at double speed'); assert.ok(path.length < 40);
});

test('camera points replace the other ways to move a crop, and the last choice wins', () => {
  const base = [{ id: 'a', sourceIndex: 0, start: 1, end: 7 }], withCamera = set(base, { camera: points });
  assert.equal(set(withCamera, { zoom: 1.4 })[0].camera, undefined); assert.equal(set(withCamera, { follow: 't1' })[0].camera, undefined); assert.equal(set(withCamera, { framing: 'fit' })[0].camera, undefined); assert.equal(set(withCamera, { camera: [] })[0].camera, undefined);
  assert.equal(set(set(base, { follow: 't1' }), { camera: points })[0].follow, undefined); assert.deepEqual(set(withCamera, { gain: 0.5 })[0].camera, points); assert.deepEqual(coreClips(withCamera)[0].camera, points);
});

test('camera points in the render: the planned part of the picture at every moment, wide and upright; a hidden area does not move with the camera', { skip, timeout: 240_000 }, async () => {
  // the picture tells where you look: red grows from left to right, green from top to bottom
  const file = path.join(root, 'map.mp4'), size = 'nullsrc=s=640x360:r=30:d=8,format=gbrp,geq=r=X*255/W:g=Y*255/H:b=60';
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', size, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-pix_fmt', 'yuv444p', file]); assert.equal(made.status, 0, String(made.stderr));
  const p = await studio.createProject({ name: 'Camera', inputs: [file], options: { fadeIn: 0, fadeOut: 0, look: 'neutral' } });
  let saved = await studio.saveProject(p.id, { revision: 1, clips: [{ id: 'a', sourceIndex: 0, start: 1, end: 7, framing: 'fill', camera: points }] }); assert.deepEqual(saved.plan.clips[0].camera, points);
  const render = async shape => { await studio.exportProject(p.id, { revision: saved.revision, preview: true, previewFormat: shape }); const { project } = await studio.waitProject(p.id, { timeoutSeconds: 200 }); assert.equal(project.status, 'ready', project.message); return project.exports.at(-1).output; };
  const pixel = (out, t, fx, fy) => { const d = spawnSync(tools.ffmpeg, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'scale=90:90,format=rgb24', '-f', 'rawvideo', '-']).stdout, i = (Math.round(fy * 89) * 90 + Math.round(fx * 89)) * 3; return [d[i] / 255, d[i + 1] / 255, d[i + 2]]; };
  for (const [shape, aspect] of [['landscape', 16 / 9], ['vertical', 9 / 16]]) {
    const out = await render(shape);
    for (const t of [0.3, 2, 3, 4.1, 5.8]) {
      const cam = cameraAt(saved.plan.clips[0], 1 + t), m = framingMap(16 / 9, aspect, { cover: true, ...cam }), [x, y] = pixel(out, t, 0.5, 0.5), want = [(0.5 - m.bx) / m.kx, (0.5 - m.by) / m.ky];
      assert.ok(Math.abs(x - want[0]) < 0.035 && Math.abs(y - want[1]) < 0.035, `${shape} at ${t}: sees ${x.toFixed(2)},${y.toFixed(2)}, planned ${want.map(v => v.toFixed(2))}`);
    }
  }
  saved = (await studio.editProject(p.id, { revision: saved.revision, operations: [{ op: 'set_options', options: { regions: [{ x: 0.6, y: 0.6, w: 0.2, h: 0.2, mode: 'box', color: '#0000ff' }] } }] })).project;
  const wide = await render('landscape'); const blue = (t, x, y) => pixel(wide, t, x, y)[2] > 200;
  for (const t of [0.3, 2, 3, 4.1, 5.8]) assert.deepEqual([blue(t, 0.7, 0.7), blue(t, 0.55, 0.7), blue(t, 0.85, 0.7), blue(t, 0.7, 0.55), blue(t, 0.7, 0.85)], [true, false, false, false, false], `at ${t}`);
  // upright: the same place of the source is covered, wherever the camera looks
  const tall = await render('vertical');
  for (const t of [0.5, 2.4, 3, 5.5]) {
    const cam = { cover: true, ...cameraAt(saved.plan.clips[0], 1 + t) }, wideMap = framingMap(16 / 9, 16 / 9, cam), tallMap = framingMap(16 / 9, 9 / 16, cam), at = v => [((v[0] - wideMap.bx) / wideMap.kx) * tallMap.kx + tallMap.bx, ((v[1] - wideMap.by) / wideMap.ky) * tallMap.ky + tallMap.by], [x, y] = at([0.7, 0.7]);
    if (x > 0.02 && x < 0.98 && y > 0.02 && y < 0.98) assert.ok(pixel(tall, t, x, y)[2] > 200, `upright at ${t}: ${x.toFixed(2)},${y.toFixed(2)}`);
  }
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
