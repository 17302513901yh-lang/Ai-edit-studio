// What changes from shot to shot, measured on real frames around the cuts of a render.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-flow-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';

test('cuts: a colour jump in one view, a hop, and movement that turns around; a cut to another view and a running shot are left alone', { skip, timeout: 240_000 }, async () => {
  // one wide drawn landscape, filmed as: still · the same still but brighter · another part of it · running left · running right
  const land = path.join(root, 'land.png'), file = path.join(root, 'takes.mp4');
  let made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=s=2400x360:start_scale=1.2', '-frames:v', '1', '-vf', 'boxblur=2', land]); assert.equal(made.status, 0, String(made.stderr));
  const part = (x, extra = '') => `crop=640:360:x='${x}':y=0${extra},setsar=1,format=yuv420p`;
  made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-loop', '1', '-framerate', '24', '-t', '20', '-i', land, '-filter_complex',
    `[0]split=5[a][b][c][d][e];[a]trim=0:4,${part('800')}[a1];[b]trim=0:4,${part('806', ',eq=brightness=0.16')}[b1];[c]trim=0:4,${part('1500')}[c1];[d]trim=0:4,${part('900+t*180')}[d1];[e]trim=0:4,${part('1500-t*180')}[e1];[a1][b1][c1][d1][e1]concat=n=5[v]`,
    '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-g', '24', file]); assert.equal(made.status, 0, String(made.stderr));
  const p = await studio.createProject({ name: 'Takes', inputs: [file], options: { fadeIn: 0, fadeOut: 0, look: 'neutral' } });
  const watched = async clips => {
    const now = await studio.getProject(p.id), saved = await studio.saveProject(p.id, { revision: now.revision, clips: clips.map(([start, end], i) => ({ id: `s${i}`, sourceIndex: 0, start, end })) });
    await studio.exportProject(p.id, { revision: saved.revision, preview: true }); const { project: done } = await studio.waitProject(p.id, { timeoutSeconds: 200 }); assert.equal(done.status, 'ready', done.message);
    const { watched: w, issues } = await studio.watchProject(p.id, {}); return { cuts: w.cuts, codes: issues.filter(i => ['COLOR_JUMP', 'SAME_VIEW_CUT', 'DIRECTION_CHANGE'].includes(i.code)).map(i => `${i.code}@${i.time}`), issues };
  };
  const seen = await watched([[0.5, 2], [4.5, 6], [8.5, 10], [12.5, 14], [16.5, 18]]);
  assert.deepEqual(seen.codes, ['COLOR_JUMP@1.5', 'DIRECTION_CHANGE@6'], JSON.stringify(seen.issues.map(i => i.message))); assert.deepEqual(seen.cuts, { total: 4, measured: 4 });
  // the same still view from two moments far apart: a hop; a shot that only was split runs on and is no cut to the eye
  const hop = await watched([[0.2, 1.4], [8.5, 10], [2.6, 3.8]]); assert.deepEqual(hop.codes, []);
  const other = await watched([[12.2, 13], [13, 13.8], [0.2, 1], [3.1, 3.9]]); assert.deepEqual(other.codes, ['SAME_VIEW_CUT@2.4']);
  const fix = other.issues.find(i => i.code === 'SAME_VIEW_CUT').fix; assert.equal(fix.auto, 'creative'); assert.equal(fix.operations[0].clip, 's3');
  const edited = await studio.editProject(p.id, { revision: (await studio.getProject(p.id)).revision, operations: fix.operations }); assert.equal(edited.project.plan.clips[3].zoom, 1.18);
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
