// Editing memory: off by default, learned only from what was really kept, visible and removable.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-taste-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const taste = await import('../src/taste.mjs');
const { PLATFORMS } = await import('../src/autoedit.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';
const start = (extra = {}) => taste.startOf({ platform: 'tiktok', options: PLATFORMS.tiktok.options, averageShot: 2, ...extra });
const kept = (extra = {}) => ({ ...PLATFORMS.tiktok.options, ...extra });

test('memory: three edits that agree make a preference; fewer, mixed or unchanged ones do not', () => {
  let m = taste.emptyTaste(); assert.equal(m.enabled, false);
  const add = (project, options, averageShot = 2, s = start()) => { m = taste.addNote(m, { project, start: s, options, averageShot }); };
  add('a', kept({ captionPosition: 'low' }), 3); add('b', kept({ captionPosition: 'low' }), 3.2); assert.deepEqual(taste.learned(m, 'tiktok'), []);
  add('b', kept({ captionPosition: 'low' }), 3.2); assert.deepEqual(taste.learned(m, 'tiktok'), [], 'the same project counts once');
  add('c', kept({ captionPosition: 'low', look: 'noir' }), 2.8);
  assert.deepEqual(taste.learned(m, 'tiktok').map(x => [x.key, x.value, x.times, x.of]), [['captionPosition', 'low', 3, 3], ['pace', 1.5, 3, 3]]);
  assert.deepEqual(taste.learned(m, 'shorts'), [], 'per platform');
  add('d', kept(), 2); add('e', kept(), 2); assert.deepEqual(taste.learned(m, 'tiktok'), [], '3 of 5 is not a habit');
  // an edit that already started from the learned pace and was left alone still means "longer", not "as usual"
  assert.equal(taste.addNote(taste.emptyTaste(), { project: 'x', start: start({ paceScale: 1.5, averageShot: 3 }), options: kept(), averageShot: 3 }).notes[0].pace, 1.5);
  // what a brand decided is not a choice of this edit
  assert.equal(start({ fixed: ['captionStyle'] }).options.captionStyle, undefined);
});

test('memory: forgetting removes the evidence; a damaged file is not trusted', () => {
  let m = taste.emptyTaste(); for (const p of ['a', 'b', 'c']) m = taste.addNote(m, { project: p, start: start(), options: kept({ look: 'noir' }), averageShot: 1.2 });
  assert.equal(taste.learned(m, 'tiktok').length, 2); assert.deepEqual(taste.learned(taste.forget(m, 'look'), 'tiktok').map(x => x.key), ['pace']);
  assert.equal(taste.learned(taste.forget(m, 'shorts:look'), 'tiktok').length, 2); assert.equal(taste.forget(m, '__proto__'), null);
  assert.deepEqual(taste.normalizeTaste({ enabled: 'yes', notes: [null, { platform: 'nope', kept: {} }, { platform: 'tiktok', kept: { look: { a: 1 }, secret: 'x' }, pace: 99 }] }), { schemaVersion: 1, enabled: false, notes: [{ at: '', project: '', platform: 'tiktok', kept: {} }] });
});

test('memory in the studio: nothing is kept while it is off; when on, the next auto-edit starts from what was kept and says so', { skip, timeout: 300_000 }, async () => {
  const file = path.join(root, 'day.mp4');
  assert.equal(spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=30', '-f', 'lavfi', '-i', "aevalsrc='(0.05+0.4*lt(mod(t,9),4))*sin(2*PI*300*t)':d=30", '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]).status, 0);
  const auto = async () => { const p = await studio.createProject({ name: 'Day', inputs: [file] }); await studio.autoEditProject(p.id, { revision: 1, platform: 'tiktok', duration: 8, reframe: false }); const { project } = await studio.waitProject(p.id, { timeoutSeconds: 120 }); assert.equal(project.status === 'failed', false, project.message); return project; };
  const finish = async p => { const e = await studio.editProject(p.id, { revision: p.revision, operations: [{ op: 'set_options', options: { captionPosition: 'low', look: 'noir' } }] }); await studio.exportProject(p.id, { revision: e.project.revision, formats: ['vertical720'] }); const { project } = await studio.waitProject(p.id, { timeoutSeconds: 120 }); assert.equal(project.status, 'ready', project.message); };
  await finish(await auto()); assert.deepEqual([(await studio.editingMemory()).enabled, (await studio.editingMemory()).edits], [false, 0]);
  await studio.editingMemory({ set: 'on' });
  for (let i = 0; i < 3; i++) await finish(await auto());
  const known = await studio.editingMemory(); assert.equal(known.edits, 3); assert.deepEqual(known.learned.map(x => `${x.key}=${x.value}`).sort(), ['captionPosition=low', 'look=noir']);
  const next = await auto(); assert.equal(next.options.look, 'noir'); assert.equal(next.options.captionPosition, 'low'); assert.ok(next.autoEdit.steps.some(s => /from your editing memory: .*look noir \(3 of 3 edits\)/.test(s)), JSON.stringify(next.autoEdit.steps));
  await studio.editingMemory({ forget: 'look' }); assert.equal((await auto()).options.look, PLATFORMS.tiktok.options.look);
  assert.equal((await studio.editingMemory({ set: 'off' })).enabled, false); assert.equal((await auto()).options.captionPosition, PLATFORMS.tiktok.options.captionPosition);
  assert.equal((await studio.editingMemory({ set: 'clear' })).edits, 0); await assert.rejects(studio.editingMemory({ forget: 'name' }), { code: 'INVALID_ARGUMENTS' });
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
