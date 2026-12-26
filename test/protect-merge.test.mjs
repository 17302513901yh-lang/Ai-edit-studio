// Protected shots (locked) survive every automatic tool; a copy merges back three-way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aes-merge-')));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { applyOperations, coreClips, layout, totalDuration } = await import('../public/edit-ops.js');
const { fitDuration } = await import('../src/longform.mjs');
const { mergeEdits, mapTime } = await import('../src/merge.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';

const sources = [{ duration: 60 }, { duration: 60 }];
const base = () => ({ clips: [{ id: 'a', sourceIndex: 0, start: 0, end: 4 }, { id: 'b', sourceIndex: 0, start: 10, end: 14, label: 'the jump', locked: true }, { id: 'c', sourceIndex: 0, start: 20, end: 24 }, { id: 'd', sourceIndex: 1, start: 0, end: 4, locked: true }], options: {} });
const run = ops => applyOperations(base(), ops, { sources, beats: [0, 1.1, 2.2, 3.3, 4.2, 5.5, 6.6, 7.8, 8.2, 9.9, 12.3, 16.3] });

test('a protected shot cannot be cut, trimmed, re-timed, removed or reordered; the error names it and says how to go on', () => {
  const refused = [[{ op: 'delete', clip: 'b' }], [{ op: 'split', at: 6 }], [{ op: 'trim', clip: 'b', endDelta: -1 }], [{ op: 'set', clip: 'b', speed: 1.5 }], [{ op: 'slip', clip: 'b', by: 1 }], [{ op: 'delete_range', from: 3, to: 5 }],
    [{ op: 'move', clip: 'd', to: 0 }], [{ op: 'swap', a: 'b', b: 'd' }], [{ op: 'speed_ramp', clip: 'b' }], [{ op: 'replace', clips: base().clips.slice(0, 1) }], [{ op: 'delete', clip: 'a' }, { op: 'trim', clip: 'd', end: 2 }]];
  for (const ops of refused) assert.throws(() => run(ops), e => e.code === 'SHOT_PROTECTED' && /locked:false/.test(e.message), JSON.stringify(ops));
  assert.throws(() => run([{ op: 'delete', clip: 'b' }]), /"the jump" \(b\): removed/);
  // what stays free: everything around it, its look, framing, sound, and its place among unprotected shots
  const free = run([{ op: 'delete', clip: 'a' }, { op: 'set', clip: 'all', saturation: 1.2 }, { op: 'set', clip: 'b', gain: 0.5, framing: 'fill', focusX: 0.3 }, { op: 'move', clip: 'c', to: 0 }]);
  assert.deepEqual(free.clips.map(c => c.id), ['c', 'b', 'd']); assert.equal(free.clips[1].saturation, 1.2); assert.equal(free.clips[1].locked, true);
  // unlock on purpose, in the same batch or before
  assert.equal(run([{ op: 'set', clip: 'b', locked: false }, { op: 'delete', clip: 'b' }]).clips.length, 3);
  assert.equal(run([{ op: 'set', clips: 'all', locked: false }]).clips.some(c => c.locked), false);
});

test('automatic edits go around protected shots', () => {
  const cut = run([{ op: 'remove_ranges', sourceIndex: 0, ranges: [{ start: 1, end: 2 }, { start: 11, end: 12 }, { start: 21, end: 22 }] }]).clips;
  assert.deepEqual(cut.filter(c => c.id === 'b').map(c => [c.start, c.end]), [[10, 14]]); assert.equal(cut.length, 6);
  const beat = run([{ op: 'beat_sync' }]).clips; assert.equal(beat[1].end, 14); assert.notEqual(beat[0].end, 4);
  const zoom = run([{ op: 'punch_in', clips: 'all', seconds: 1 }]).clips; assert.ok(zoom.length > 6); assert.equal(zoom.find(c => c.id === 'b').end, 14);
  const flag = run([{ op: 'replace', clips: base().clips.map(({ locked, ...c }) => c) }]).clips; assert.deepEqual(flag.filter(c => c.locked).map(c => c.id), ['b', 'd'], 'the flag is not lost by a tool that rebuilds the list');
  const curve = { motion: Array.from({ length: 120 }, (_, i) => ({ time: i / 2, value: 5 })), audio: [], scenes: [], black: [] };
  const fit = fitDuration({ clips: base().clips, sources: sources.map(s => ({ ...s, ...curve })), target: 9 });
  assert.ok(Math.abs(fit.after - 9) < 1.1, String(fit.after)); assert.deepEqual(fit.clips.filter(c => c.locked).map(c => [c.id, c.start, c.end]), [['b', 10, 14], ['d', 0, 4]]);
});

const state = (clips, options = {}) => ({ clips, options });
const B = state([{ id: 'a', sourceIndex: 0, start: 0, end: 4 }, { id: 'b', sourceIndex: 0, start: 10, end: 14 }, { id: 'c', sourceIndex: 1, start: 0, end: 4 }], { title: 'T', look: 'neutral', texts: [{ start: 9, end: 10, text: 'END', style: 'title', position: 'center' }], markers: [] });
const change = (s, ops) => applyOperations(s, ops, { sources });

test('merge: changes on different things combine; titles and markers follow their shot', () => {
  const mine = change(B, [{ op: 'delete', clip: 'a' }, { op: 'set', clip: 'c', saturation: 1.3 }]);
  mine.options.texts = [{ start: 5, end: 6, text: 'END', style: 'title', position: 'center' }];
  const theirs = change(B, [{ op: 'trim', clip: 'b', end: 13 }, { op: 'insert', sourceIndex: 1, start: 20, end: 22, index: 3 }, { op: 'add_text', start: 5, end: 6, text: 'JUMP', style: 'big' }, { op: 'add_marker', time: 11.5, label: 'new shot' }, { op: 'set_options', options: { look: 'cinema' } }]);
  const m = mergeEdits({ base: B, mine, theirs });
  assert.deepEqual(m.conflicts, []); assert.equal(m.open, 0);
  assert.deepEqual(m.clips.map(c => c.id).slice(0, 2), ['b', 'c']); assert.equal(m.clips.length, 3); assert.equal(m.clips[0].end, 13); assert.equal(m.clips[1].saturation, 1.3); assert.equal(m.clips[2].start, 20);
  assert.equal(m.options.look, 'cinema'); assert.equal(m.options.title, 'T');
  // "JUMP" stood 1 s into shot b in the copy; b now opens the edit. "END" stood 1 s into c here.
  assert.deepEqual(m.options.texts.map(t => [t.text, t.start]), [['JUMP', 1], ['END', 4]]); assert.deepEqual(m.options.markers.map(x => [x.label, x.time]), [['new shot', 7.5]]);
  assert.equal(mapTime(5, theirs.clips, m.clips), 1); assert.equal(mapTime(2, B.clips, m.clips), 0, 'a moment of a removed shot goes to the next one');
});

test('merge: two different answers to the same question are a conflict, settled per key or for all', () => {
  const mine = change(B, [{ op: 'trim', clip: 'b', end: 12 }, { op: 'delete', clip: 'c' }, { op: 'set_options', options: { title: 'Mine' } }]);
  const theirs = change(B, [{ op: 'trim', clip: 'b', end: 13 }, { op: 'set', clip: 'c', gain: 0.2 }, { op: 'set_options', options: { title: 'Theirs' } }, { op: 'move', clip: 'b', to: 0 }]);
  const open = mergeEdits({ base: B, mine, theirs });
  assert.deepEqual(open.conflicts.map(c => c.key).sort(), ['clip:b:cut', 'clip:c', 'option:title']); assert.equal(open.open, 3);
  assert.deepEqual(open.clips.map(c => c.id), ['b', 'a'], 'the order only they changed is taken over');
  const both = mergeEdits({ base: B, mine, theirs, prefer: 'theirs', resolve: { 'clip:b:cut': 'mine' } });
  assert.equal(both.open, 0); assert.equal(both.clips.find(c => c.id === 'b').end, 12); assert.equal(both.clips.find(c => c.id === 'c').gain, 0.2); assert.equal(both.options.title, 'Theirs');
  // the same change on both sides is no conflict; a different order on both is
  assert.deepEqual(mergeEdits({ base: B, mine, theirs: mine }).conflicts, []);
  const orders = { base: B, mine: change(B, [{ op: 'move', clip: 'a', to: 2 }]), theirs: change(B, [{ op: 'move', clip: 'c', to: 0 }]) };
  assert.deepEqual(mergeEdits(orders).conflicts.map(c => c.key), ['order']); assert.deepEqual(mergeEdits({ ...orders, prefer: 'theirs' }).clips.map(c => c.id), ['c', 'a', 'b']);
});

test('merge: a shot that both sides cut in pieces never plays twice', () => {
  const mine = change(B, [{ op: 'split', clip: 'b', sourceTime: 12 }]), theirs = change(B, [{ op: 'split', clip: 'b', sourceTime: 11 }]);
  for (const prefer of ['mine', 'theirs']) {
    const m = mergeEdits({ base: B, mine, theirs, prefer }), used = m.clips.filter(c => c.sourceIndex === 0 && c.start >= 10).map(c => [c.start, c.end]).sort((x, y) => x[0] - y[0]);
    assert.equal(m.open, 0); used.reduce((end, [s, e]) => { assert.ok(s >= end - 0.001, JSON.stringify(used)); return e; }, 0);
    assert.ok(m.conflicts.length >= 1);
    assert.doesNotThrow(() => applyOperations(B, [{ op: 'replace', clips: m.clips }], { sources }));
  }
});

let file;
async function project(clips, options = {}) {
  if (!file) { file = path.join(root, 'a.mp4'); const r = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=30', '-f', 'lavfi', '-i', 'sine=duration=30', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]); assert.equal(r.status, 0, String(r.stderr)); }
  const p = await studio.createProject({ name: 'Main', inputs: [file], options });
  return studio.saveProject(p.id, { revision: 1, clips });
}
const SHOTS = [{ id: 'a', sourceIndex: 0, start: 0, end: 4 }, { id: 'b', sourceIndex: 0, start: 6, end: 10 }, { id: 'c', sourceIndex: 0, start: 12, end: 16 }];

test('in the studio: protected shots through update, plan, auto-edit, analysis, undo and the editor', { skip }, async () => {
  const p = await project(SHOTS.map(c => (c.id === 'b' ? { ...c, locked: true, label: 'keep' } : c)));
  assert.equal(p.plan.clips[1].locked, true);
  await assert.rejects(studio.saveProject(p.id, { revision: p.revision, clips: SHOTS.slice(0, 1) }), { code: 'SHOT_PROTECTED' });
  const kept = await studio.saveProject(p.id, { revision: p.revision, clips: [SHOTS[0], SHOTS[1]] });
  assert.equal(kept.plan.clips[1].locked, true, 'a client that does not know the flag does not remove it');
  await assert.rejects(studio.replanProject(p.id), { code: 'SHOT_PROTECTED' });
  await assert.rejects(studio.autoEditProject(p.id, { revision: kept.revision }), { code: 'SHOT_PROTECTED' });
  await studio.analyzeProject(p.id, { revision: kept.revision });
  const { project: measured } = await studio.waitProject(p.id, { timeoutSeconds: 100 });
  assert.equal(measured.status, 'ready', measured.message); assert.equal(measured.analyzed, true); assert.equal(measured.revision, kept.revision); assert.match(measured.message, /protected/);
  const quiet = await studio.editProject(p.id, { revision: kept.revision, operations: [{ op: 'remove_ranges', sourceIndex: 0, ranges: [{ start: 1, end: 2 }, { start: 7, end: 8 }] }] });
  assert.ok(quiet.warnings.some(w => /protected: b/.test(w))); assert.equal(quiet.project.plan.clips.length, 3);
  const freed = await studio.saveProject(p.id, { revision: quiet.project.revision, clips: coreClips(quiet.project.plan.clips).map(({ locked, ...c }) => c), released: ['b'] });
  assert.equal(freed.plan.clips.some(c => c.locked), false, 'the editor says which shots the person unlocked');
  const undone = await studio.restoreRevision(p.id, { revision: freed.revision, toRevision: 1 + 1 }); assert.equal(undone.plan.clips.length, 3); assert.equal(undone.plan.clips[1].locked, true);
});

test('in the studio: work in a copy, merge back, again, and the other way round; a freeze frame travels along', { skip }, async () => {
  const p = await project(SHOTS, { fadeIn: 0 }), copy = await studio.duplicateProject(p.id, { name: 'Try-out' });
  assert.deepEqual((await studio.mergeProject(p.id)).copies.map(c => c.projectId), [copy.id]);
  const frozen = await studio.freezeFrame(copy.id, { revision: copy.revision, at: 6, seconds: 1 });
  const theirs = await studio.editProject(copy.id, { revision: frozen.project.revision, operations: [{ op: 'set', clip: 'c', speed: 2 }, { op: 'set_options', options: { look: 'cinema' } }] });
  const mine = await studio.editProject(p.id, { revision: p.revision, operations: [{ op: 'delete', clip: 'a' }] });
  await assert.rejects(studio.mergeProject(p.id, { from: copy.id }), /revision is required/);
  const dry = await studio.mergeProject(p.id, { from: copy.id, dryRun: true });
  assert.equal(dry.merged, false); assert.equal(dry.open, 0); assert.equal((await studio.getProject(p.id)).revision, mine.project.revision); assert.equal((await studio.getProject(p.id)).sources.length, 1);
  const done = await studio.mergeProject(p.id, { from: copy.id, revision: mine.project.revision });
  assert.equal(done.merged, true); assert.equal(done.project.revision, mine.project.revision + 1); assert.equal(done.project.sources.length, 2);
  const still = done.project.sources[1].file; assert.ok(still.includes(p.id), 'its own copy of the still'); await fs.access(still);
  assert.equal(done.project.plan.clips.some(c => c.id === 'a'), false); assert.equal(done.project.plan.clips.find(c => c.id === 'c').speed, 2); assert.equal(done.project.options.look, 'cinema');
  // nothing new: a second merge changes nothing; later work merges from the new starting point
  const again = await studio.mergeProject(p.id, { from: copy.id, revision: done.project.revision }); assert.equal(again.unchanged, true); assert.deepEqual(again.conflicts, []);
  await studio.editProject(copy.id, { revision: theirs.project.revision, operations: [{ op: 'set', clip: 'c', speed: 1.5 }] });
  const later = await studio.mergeProject(p.id, { from: copy.id, revision: done.project.revision }); assert.equal(later.project.plan.clips.find(c => c.id === 'c').speed, 1.5); assert.deepEqual(later.conflicts, []);
  // the project's own changes into the copy
  const state = await studio.getProject(copy.id), into = await studio.mergeProject(copy.id, { from: p.id, revision: state.revision });
  assert.equal(into.merged, true); assert.equal(into.project.plan.clips.some(c => c.id === 'a'), false);
  // a real disagreement stops, saves nothing and says what to answer
  const x = await studio.editProject(p.id, { revision: later.project.revision, operations: [{ op: 'trim', clip: 'b', endDelta: -0.5 }] }), y = await studio.editProject(copy.id, { revision: into.project.revision, operations: [{ op: 'trim', clip: 'b', endDelta: -0.8 }] });
  const stop = await studio.mergeProject(p.id, { from: copy.id, revision: x.project.revision });
  assert.equal(stop.merged, false); assert.deepEqual(stop.conflicts.map(c => c.key), ['clip:b:cut']); assert.equal((await studio.getProject(p.id)).revision, x.project.revision);
  const settled = await studio.mergeProject(p.id, { from: copy.id, revision: x.project.revision, resolve: { 'clip:b:cut': 'theirs' } });
  assert.equal(settled.project.plan.clips.find(c => c.id === 'b').end, y.project.plan.clips.find(c => c.id === 'b').end);
  const undone = await studio.restoreRevision(p.id, { revision: settled.project.revision, toRevision: settled.undo.arguments.toRevision }); assert.equal(undone.plan.clips.find(c => c.id === 'b').end, x.project.plan.clips.find(c => c.id === 'b').end);
  const stranger = await project(SHOTS); await assert.rejects(studio.mergeProject(p.id, { from: stranger.id, revision: undone.revision }), { code: 'NOT_A_COPY' });
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
