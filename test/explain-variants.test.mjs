// Why each shot is there, and versions of an edit that really differ.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-why-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { rankInSource, originOf, explainClips } = await import('../src/explain.mjs');
const { editSimilarity, buildAutoEdit, buildVariants, measureEdit, bestPer } = await import('../src/autoedit.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const { curvesFor } = await import('../public/insights.js');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';

/** A recording of `seconds` whose motion and sound rise and fall in waves, with a scene change every 7 s. */
const recording = (seconds = 120, name = 'day.mp4') => ({ name, duration: seconds, hasAudio: true, black: [], scenes: Array.from({ length: Math.floor(seconds / 7) }, (_, i) => (i + 1) * 7),
  motion: Array.from({ length: seconds * 2 }, (_, i) => ({ time: i / 2, value: 4 + 3 * Math.sin(i / 9) + (i % 37) / 20 })), audio: Array.from({ length: seconds * 2 }, (_, i) => ({ time: i / 2, value: -30 + 8 * Math.sin(i / 11) })) });

test('explain: a rank against the same recording, only where there is something to compare with', () => {
  const series = Array.from({ length: 40 }, (_, i) => i);
  assert.equal(rankInSource(series, [], 18, 20), 100); assert.equal(rankInSource(series, [], 0, 2), 0);
  assert.equal(rankInSource(Array(40).fill(5), [], 4, 6), 50, 'an even recording has no strong part');
  assert.equal(rankInSource(series, [], 0, 15), null, 'most of the recording');
  assert.equal(rankInSource(Array(40).fill(null), [], 0, 2), null, 'not measured is not zero');
});

test('explain: origin, rule, measurements and the cut are told apart; nothing is invented', () => {
  const source = recording(), clip = { id: 'a', sourceIndex: 0, start: 14, end: 17 }, other = { id: 'b', sourceIndex: 0, start: 40.3, end: 43 };
  const revisions = [
    { revision: 4, author: 'editor', summary: 'Look changed', at: 't4', clips: [clip, other] },
    { revision: 3, author: 'agent', summary: 'Trimmed', at: 't3', clips: [clip, { ...other, end: 43 }] },
    { revision: 2, author: 'agent', summary: 'First cut', at: 't2', clips: [clip, { ...other, end: 45 }] },
    { revision: 1, author: 'editor', summary: 'Created', at: 't1', clips: [] }];
  assert.equal(originOf(clip, revisions).revision, 2); assert.equal(originOf(other, revisions).revision, 3);
  const words = [{ text: 'hello', start: 40, end: 40.6 }, { text: 'world.', start: 41, end: 41.5 }];
  const [a, b] = explainClips({ clips: [clip, other], sources: [source], curves: curvesFor([source]), beats: [0, 1.5, 3.02], transcripts: { 0: { words } }, revisions, reasons: { a: 'opening: test rule' } });
  assert.equal(a.why.rule, 'opening: test rule'); assert.equal(a.why.measured.cut.sceneChange, 14); assert.ok(a.why.measured.strongerThanPercent >= 0);
  assert.equal(b.why.rule, undefined); assert.equal(b.why.measured.cut.insideWord, 'hello'); assert.equal(b.why.measured.cut.offBeatMs, -20); assert.equal(b.why.measured.said, 'hello world.');
  assert.match(b.why.text, /inside the word "hello".*since revision 3 by agent: Trimmed/);
  const bare = explainClips({ clips: [clip], sources: [{ name: 'x', duration: 60 }] })[0].why;
  assert.deepEqual(bare, { text: 'Nothing is recorded or measured about this shot.' });
});

test('variants: they differ from the edit and from each other, stay inside the footage, and are measured the same way', () => {
  const sources = [recording(120), recording(90, 'night.mp4')], input = { sources, goal: { platform: 'shorts' }, beats: [], transcripts: {} };
  const main = buildAutoEdit(input), made = buildVariants(input, main);
  assert.equal(made.length, 2); assert.equal(Object.keys(main.reasons).length, main.clips.length);
  const all = [main, ...made];
  for (const v of all) for (const c of v.clips) { assert.ok(c.start >= 0 && c.end <= sources[c.sourceIndex].duration); assert.ok(all.filter(x => x !== v).every(x => editSimilarity(v.clips, x.clips) < 0.8)); }
  assert.ok(made.some(v => v.kind === 'structure'));
  const ordered = made.find(v => v.label === 'Told in order');
  if (ordered) assert.ok(ordered.clips.every((c, i) => !i || c.sourceIndex > ordered.clips[i - 1].sourceIndex || (c.sourceIndex === ordered.clips[i - 1].sourceIndex && c.start >= ordered.clips[i - 1].end - 0.01)), 'recorded order');
  assert.equal(editSimilarity(main.clips, main.clips), 1); assert.equal(editSimilarity([{ sourceIndex: 0, start: 0, end: 5 }], [{ sourceIndex: 1, start: 0, end: 5 }]), 0);
  assert.deepEqual(made.map(v => v.clips.map(c => [c.start, c.end])), buildVariants(input, main).map(v => v.clips.map(c => [c.start, c.end])), 'the same footage gives the same versions');
  const measured = measureEdit({ clips: main.clips, sources });
  assert.equal(measured.cutsOnBeat, null); assert.equal(measured.cutsInsideWord, null, 'without a transcript it is not measured'); assert.equal(measured.shots, main.clips.length);
  assert.deepEqual(bestPer([{ label: 'A', measured: { hook: 50, review: 90, cutsInsideWord: 2 } }, { label: 'B', measured: { hook: 70, review: 90, cutsInsideWord: 0 } }]), { hook: ['B'], review: null, cutsOnBeat: null, cutsInsideWord: ['B'] });
});

test('in the studio: auto-edit with variants, why per shot, and a version taken over in one merge', { skip, timeout: 240_000 }, async () => {
  const file = path.join(root, 'day.mp4');
  // calm and busy parts, so there is something to choose from
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', "testsrc2=s=320x180:r=15:d=80,rotate='if(lt(mod(t,16),8),0,t*(1+floor(t/16)))'", '-f', 'lavfi', '-i', "aevalsrc='(0.05+0.4*lt(mod(t,20),7))*sin(2*PI*300*t)':d=80", '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  assert.equal(made.status, 0, String(made.stderr));
  const p = await studio.createProject({ name: 'Day', inputs: [file] });
  await studio.autoEditProject(p.id, { revision: 1, platform: 'tiktok', duration: 15, variants: true, preview: true });
  const { project: done } = await studio.waitProject(p.id, { timeoutSeconds: 200 }); assert.equal(done.status, 'ready', done.message);
  const { comparison, variantProjects } = done.autoEdit;
  assert.ok(variantProjects.length >= 1, JSON.stringify(done.autoEdit.steps)); assert.equal(comparison.rows.length, variantProjects.length + 1);
  assert.ok(comparison.rows.slice(1).every(r => r.similarity < 0.8 && r.measured.shots > 0));
  const { clips } = await studio.timelineProject(p.id, { explain: true });
  assert.ok(clips.every(c => c.why.rule && c.why.by.summary.startsWith('Auto-edit') && c.why.measured.strongerThanPercent !== undefined), JSON.stringify(clips[0].why));
  assert.equal((await studio.timelineProject(p.id)).clips[0].why, undefined, 'only when asked');
  const version = await studio.getProject(variantProjects[0].projectId), merged = await studio.mergeProject(p.id, { from: version.id, revision: done.revision, prefer: 'theirs' });
  assert.equal(merged.merged, true);
  const range = x => x.plan.clips.map(c => [c.sourceIndex, c.start, c.end]);
  assert.deepEqual(range(await studio.getProject(p.id)), range(version));
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
