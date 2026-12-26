// studio_watch: the director's review of the finished render and the finish loop.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-watch-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const watch = await import('../src/watch.mjs');
const { gradeOf } = await import('../src/pro.mjs');
const { applyOperations, layout } = await import('../public/edit-ops.js');
const { agentTools, callAgentTool, compactProject, TOOL_PROFILES, validateArguments, fullInputSchema } = await import('../src/agent-tools.mjs');
const { apiTimeoutMs } = await import('../cli.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const noFfmpeg = !tools.ffmpeg || !tools.ffprobe ? 'FFmpeg not installed' : false;

/** One word every half second, 0.38 s long; nothing is said between `gapFrom` and `gapTo`. */
const say = (text, { from = 0.5, gapFrom = Infinity, gapTo = 0 } = {}) => { let t = from; return text.split(' ').map(w => { if (t >= gapFrom && t < gapTo) t = gapTo; const o = { start: Math.round(t * 100) / 100, end: Math.round((t + 0.38) * 100) / 100, text: w }; t += 0.5; return o; }); };
const clip = (id, start, end, extra = {}) => ({ id, sourceIndex: 0, start, end, ...extra });

test('speech: a cut inside a word is found on both sides and its fix lands between two words', () => {
  const words = say('This is the first idea we want to share. And here is more.'); // "first" 2.0–2.38, "we" 3.0–3.38, "more." 6.5–6.88
  const transcripts = { 0: { words } }, sources = [{ duration: 20 }];
  const issues = watch.speechCuts({ clips: [clip('a', 0, 2.2), clip('b', 3.2, 7)], transcripts, sources });
  assert.deepEqual(issues.map(i => i.code), ['CUT_MID_WORD', 'CUT_MID_WORD']);
  assert.match(issues[0].message, /Shot 1 ends inside the word "first"/);
  assert.deepEqual(issues[0].fix.operations, [{ op: 'trim', clip: 'a', end: 2.46 }]); // 0.08 s after the word, before "idea" (2.5)
  assert.match(issues[1].message, /Shot 2 starts inside the word "we"/);
  assert.deepEqual(issues[1].fix.operations, [{ op: 'trim', clip: 'b', start: 2.92 }]);
  // the fixes are ordinary operations and leave no issue behind
  const fixed = applyOperations({ clips: [clip('a', 0, 2.2), clip('b', 3.2, 7)], options: {} }, issues.flatMap(i => i.fix.operations), { sources });
  assert.deepEqual(watch.speechCuts({ clips: fixed.clips, transcripts, sources }), []);
  // a cut in a pause, a muted shot and two shots that continue each other are not cuts in a word
  assert.deepEqual(watch.speechCuts({ clips: [clip('a', 0, 2.45), clip('b', 2.95, 7)], transcripts, sources }), []);
  assert.deepEqual(watch.speechCuts({ clips: [clip('a', 0, 2.2, { gain: 0 }), clip('b', 2.2, 7)], transcripts, sources }), []);
  assert.deepEqual(watch.speechCuts({ clips: [clip('a', 0, 2.2), clip('b', 2.2, 7)], transcripts, sources }), []);
  // without a transcript there is nothing to say
  assert.deepEqual(watch.speechCuts({ clips: [clip('a', 0, 2.2)], transcripts: {}, sources }), []);
});

test('speech: an ending in the middle of a sentence is extended to the end of the sentence, not into the next word', () => {
  const words = say('We made a thing. It is the best thing we ever made together. Next topic now.');
  // "we" 5.0–5.38, "ever" 5.5, "made" 6.0, "together." 6.5–6.88, "Next" 7.0
  const sources = [{ duration: 20 }], transcripts = { 0: { words } };
  const [issue] = watch.speechCuts({ clips: [clip('a', 0, 5.45)], transcripts, sources });
  assert.equal(issue.code, 'ENDS_MID_SENTENCE');
  assert.match(issue.message, /after "we"\); the sentence ends 1\.43 s later/);
  assert.deepEqual(issue.fix.operations, [{ op: 'trim', clip: 'a', end: 6.94 }]); // after "together." (6.88), 0.06 s before "Next"
  const fixed = applyOperations({ clips: [clip('a', 0, 5.45)], options: {} }, issue.fix.operations, { sources });
  assert.deepEqual(watch.speechCuts({ clips: fixed.clips, transcripts, sources }), []);
  // a sentence that needs more than 4 s is reported without a fix; an ending on a full stop is fine
  const long = watch.speechCuts({ clips: [clip('a', 0, 2.45)], transcripts: { 0: { words: say('One two three four five six seven eight nine ten eleven twelve thirteen fourteen. Done.') } }, sources });
  assert.equal(long[0].code, 'ENDS_MID_SENTENCE'); assert.equal(long[0].fix, undefined);
  assert.deepEqual(watch.speechCuts({ clips: [clip('a', 0, 2.42)], transcripts: { 0: { words: say('We made a thing. Next.') } }, sources }), []);
  // a transcript without any punctuation cannot tell where a sentence ends
  assert.deepEqual(watch.speechCuts({ clips: [clip('a', 0, 2.45)], transcripts: { 0: { words: say('one two three four five six') } }, sources }), []);
});

const envelope = (seconds, levelAt) => ({ window: 0.02, db: Float32Array.from({ length: Math.round(seconds / 0.02) }, (_, i) => levelAt(i * 0.02)) });

test('sound: dead air is measured against the programme level, the fades are left alone, the fix keeps a breath', () => {
  const heard = watch.listen(envelope(20, t => (t >= 6 && t < 9) || t >= 19.2 || t < 0.2 ? -90 : -18), { duration: 20, fadeOut: 1 });
  assert.equal(heard.hasSound, true); assert.equal(heard.programLevel, -18); assert.equal(heard.threshold, -48);
  assert.equal(heard.deadAir.length, 1);
  assert.deepEqual(heard.deadAir[0], { start: 6, end: 9, seconds: 3, cut: { from: 6.2, to: 8.8 } });
  assert.equal(heard.abruptEnd, null, 'a fade-out is an ending');
  const issues = watch.soundIssues(heard, { duration: 20 });
  assert.equal(issues.length, 1); assert.equal(issues[0].code, 'DEAD_AIR'); assert.equal(issues[0].severity, 'warning');
  assert.deepEqual(issues[0].fix.operations, [{ op: 'delete_range', from: 6.2, to: 8.8 }]);
  assert.equal(watch.fixKind(issues[0]), 'safe');
  // something pinned to the timeline after the cut: the cut is offered, but not applied without being asked
  const pinned = watch.soundIssues(heard, { duration: 20, anchoredAfter: t => t < 12 });
  assert.equal(watch.fixKind(pinned[0]), 'creative'); assert.match(pinned[0].fix.label, /keep their times/);
  // quiet music under a pause is not dead air; a short pause is not either
  assert.deepEqual(watch.listen(envelope(20, t => (t >= 6 && t < 9 ? -40 : -18)), { duration: 20 }).deadAir, []);
  assert.deepEqual(watch.listen(envelope(20, t => (t >= 6 && t < 7 ? -90 : -18)), { duration: 20 }).deadAir, []);
  // silence at the very end is reported without a cut; sound at full level in the last frame is an abrupt end
  const tail = watch.soundIssues(watch.listen(envelope(20, t => (t >= 16 ? -90 : -18)), { duration: 20 }), { duration: 20 });
  assert.equal(tail[0].code, 'DEAD_AIR'); assert.equal(tail[0].fix, undefined); assert.match(tail[0].message, /at the end of the video/);
  const abrupt = watch.soundIssues(watch.listen(envelope(20, () => -18), { duration: 20, fadeOut: 0 }), { duration: 20 });
  assert.deepEqual(abrupt.map(i => [i.code, watch.fixKind(i)]), [['ABRUPT_END', 'creative']]);
  // no sound at all, or almost none, is one note instead of a list
  assert.deepEqual(watch.soundIssues(watch.listen(envelope(10, () => -120), { duration: 10 }), { duration: 10 }).map(i => i.code), ['NO_SOUND']);
  assert.deepEqual(watch.soundIssues(watch.listen({ window: 0.02, db: new Float32Array(0) }, { duration: 10 }), { duration: 10 }).map(i => i.code), ['NO_SOUND']);
});

test('sound: a mostly silent render still has sound; its level is judged from the windows that sound', () => {
  // 4 s of speech and 16 s of digital silence: the silence is dead air, not "no sound"
  const sparse = watch.listen(envelope(20, t => (t >= 2 && t < 6 ? -20 : -120)), { duration: 20 });
  assert.deepEqual([sparse.hasSound, sparse.programLevel, sparse.threshold, sparse.silentShare], [true, -20, -50, 0.8]);
  assert.deepEqual(sparse.deadAir.map(d => [d.start, d.end]), [[0, 2], [6, 20]]);
  assert.deepEqual(watch.soundIssues(sparse, { duration: 20 }).map(i => i.code), ['DEAD_AIR', 'DEAD_AIR']);
  // over a noise floor it is the same
  assert.equal(watch.listen(envelope(20, t => (t >= 2 && t < 6 ? -20 : -70)), { duration: 20 }).hasSound, true);
  // 2 s of sound in 20 s is mostly silent (the note the old percentile could never reach); a blip is no sound
  assert.deepEqual(watch.soundIssues(watch.listen(envelope(20, t => (t >= 2 && t < 4 ? -20 : -120)), { duration: 20 }), { duration: 20 }).map(i => i.code), ['MOSTLY_SILENT']);
  assert.deepEqual(watch.soundIssues(watch.listen(envelope(20, t => (t >= 2 && t < 2.2 ? -20 : -120)), { duration: 20 }), { duration: 20 }).map(i => i.code), ['NO_SOUND']);
  // half sound, half silence is unchanged
  const half = watch.listen(envelope(20, t => (t < 10 ? -20 : -120)), { duration: 20 });
  assert.deepEqual([half.programLevel, half.silentShare], [-20, 0.5]);
});

test('sound: a dead-air cut is not safe under a voice-over or when another shot plays the same footage', () => {
  const heard = watch.listen(envelope(20, t => (t >= 6 && t < 9 ? -90 : -18)), { duration: 20, fadeOut: 1 });
  // a voice-over runs on the timeline to the end of the edit: any cut slides the picture against it
  const voiced = watch.soundIssues(heard, { duration: 20, anchoredAfter: watch.anchorsOf({ narration: 'C:\\vo.wav', narrationStart: 12 }) });
  assert.equal(watch.fixKind(voiced[0]), 'creative'); assert.match(voiced[0].fix.label, /voice-over/);
  assert.equal(watch.fixKind(watch.soundIssues(heard, { duration: 20, anchoredAfter: watch.anchorsOf({}) })[0]), 'safe');
  assert.equal(watch.fixKind(watch.soundIssues(heard, { duration: 20, anchoredAfter: watch.anchorsOf({ texts: [{ start: 15, end: 16, text: 'x' }] }) })[0]), 'creative');
  assert.equal(watch.fixKind(watch.soundIssues(heard, { duration: 20, anchoredAfter: watch.anchorsOf({ texts: [{ start: 2, end: 3, text: 'x' }] }) })[0]), 'safe');
  // remove_ranges cuts the source range out of every shot that plays it
  const rows = layout([clip('a', 0, 4, { gain: 0 }), { id: 'b', sourceIndex: 1, start: 0, end: 4 }, clip('c', 0, 4)]);
  const reused = watch.deadAirCut(rows, { from: 0.2, to: 3.8 });
  assert.deepEqual(reused, { operations: [{ op: 'remove_ranges', sourceIndex: 0, ranges: [{ start: 0.2, end: 3.8 }] }], shared: true });
  const own = watch.deadAirCut(layout([clip('a', 0, 4), { id: 'b', sourceIndex: 1, start: 2, end: 8, speed: 2 }, clip('c', 5, 9)]), { from: 4.5, to: 6.5 });
  assert.deepEqual(own, { operations: [{ op: 'remove_ranges', sourceIndex: 1, ranges: [{ start: 3, end: 7 }] }], shared: false });
});

test('times: fixes measured in a render with a brand intro go back to timeline seconds', () => {
  const brief = { severity: 'tip', code: 'TEXT_TOO_BRIEF', time: 3, text: 0, fix: { label: 'Keep it up', operations: [{ op: 'update_text', index: 0, end: 5.3 }] } };
  const back = watch.toTimeline(brief, 2);
  assert.equal(back.time, 1); assert.deepEqual(back.fix.operations, [{ op: 'update_text', index: 0, end: 3.3 }]);
  assert.deepEqual(brief.fix.operations, [{ op: 'update_text', index: 0, end: 5.3 }], 'the measured issue is not changed in place');
  // positions, styles, options and trims (source seconds) carry no timeline time
  const moved = { code: 'TEXT_LOW_CONTRAST', time: 4.5, fix: { operations: [{ op: 'update_text', index: 1, position: 'low' }, { op: 'set_options', options: { captionStyle: 'box' } }, { op: 'trim', clip: 'a', end: 7 }] } };
  assert.deepEqual(watch.toTimeline(moved, 2).fix.operations, moved.fix.operations);
  assert.deepEqual(watch.toTimeline({ code: 'X', time: 1, fix: { operations: [{ op: 'delete_range', from: 2.5, to: 4 }] } }, 2), { code: 'X', time: 0, fix: { operations: [{ op: 'delete_range', from: 0.5, to: 2 }] } });
  assert.equal(watch.toTimeline(brief, 0), brief);
});

test('times: the before/after sheet follows each moment through the cuts and trims of every pass, past the intro', () => {
  // first version: a 0–4, b 10–16; pass 1 trims a to 5 and cuts 12–14 out of b; pass 2 is measured on that version
  const v1 = layout([clip('a', 0, 4), clip('b', 10, 16)]);
  const v2 = layout([clip('a', 0, 5), clip('b1', 10, 12), clip('b2', 14, 16)]);
  const v3 = layout([clip('a', 0, 5), clip('b1', 10, 12), clip('b2', 14.5, 16)]);
  assert.equal(watch.mapTime(9, v1, v2), 8); // source 15 s: 4 + 5 in the first version, 5 + 2 + 1 in the second
  assert.equal(watch.mapTime(6.5, v1, v2), null, 'a moment that was cut out is not played any more');
  assert.equal(watch.mapTime(8, v2, v1), 9);
  const times = watch.proofTimes({
    marks: [{ time: 4, rows: v1 }, { time: 6.2, rows: v1 }, { time: 8.5, rows: v2 }],
    first: { rows: v1, intro: 3, fileDuration: 13 }, last: { rows: v3, intro: 3, fileDuration: 11.5 } });
  // pass 1 marks: the end of shot a (4 s, still 4 s in after the trim) and dead air at 6.2 (source 12.2, cut out: placed in proportion)
  // pass 2 mark at 8.5 in v2 = source 15.5 → 9.5 in the first version, 8.0 in the last; every time 3 s of intro later in both files
  assert.deepEqual(times.map(t => t.before), [7.05, 9.25, 12.55]);
  assert.deepEqual(times.map(t => t.after), [7.05, 8.32, 11.05]);
  for (const t of times) assert.ok(t.after <= 11.4 && t.before <= 12.9, 'inside both files');
  // without two marks: four moments spread over the first version, followed into the last one
  const spread4 = watch.proofTimes({ marks: [], first: { rows: v1, intro: 0 }, last: { rows: v2, intro: 1 } });
  assert.deepEqual(spread4.map(t => t.before), [1.3, 3.8, 6.3, 8.8]);
  assert.deepEqual(spread4.map(t => t.after), [2.3, 4.8, 6.675, 8.8]); // 6.25 s was cut out: its place is estimated in proportion
});

test('picture: interface zones apply to 9:16 only, and name the edge a box runs into', () => {
  assert.equal(watch.safeZone('tiktok', 1920, 1080), null);
  assert.equal(watch.safeZone('youtube', 1080, 1920), null);
  const zone = watch.safeZone('tiktok', 720, 1280);
  assert.ok(Math.abs(zone.bottom - 320 / 1920) < 1e-9 && Math.abs(zone.right - 120 / 1080) < 1e-9);
  assert.deepEqual(watch.zoneHits({ x: 0.2, y: 0.4, w: 0.6, h: 0.2 }, zone), []);
  assert.deepEqual(watch.zoneHits({ x: 0.2, y: 0.7, w: 0.6, h: 0.2 }, zone), ['bottom']);
  assert.deepEqual(watch.zoneHits({ x: 0.05, y: 0.02, w: 0.9, h: 0.1 }, zone), ['top', 'right']);
  assert.deepEqual(watch.zoneHits({ x: 0.2, y: 0.7, w: 0.6, h: 0.2 }, null), []);
  for (const [name, z] of Object.entries(watch.SAFE_ZONES)) assert.ok(z.top > 0 && z.bottom > 0 && z.top + z.bottom < 0.5 && z.source, name);
});

test('picture: ink, contrast and the measuring size', () => {
  assert.deepEqual(watch.measureSize(1080, 1920), { w: 270, h: 480 });
  assert.deepEqual(watch.measureSize(1920, 1080), { w: 480, h: 270 });
  assert.deepEqual(watch.measureSize(1080, 1080), { w: 480, h: 480 });
  // a 20×10 green frame with white ink in x 4–9, y 2–5
  const w = 20, h = 10, blank = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) blank[i * 3 + 1] = 255;
  const drawn = Buffer.from(blank);
  for (let y = 2; y <= 5; y++) for (let x = 4; x <= 9; x++) drawn.fill(255, (y * w + x) * 3, (y * w + x) * 3 + 3);
  const ink = watch.inkMask(drawn, w, h);
  assert.deepEqual(ink.px, { x0: 4, y0: 2, x1: 9, y1: 5 }); assert.deepEqual(ink.box, { x: 0.2, y: 0.2, w: 0.3, h: 0.4 }); assert.deepEqual(ink.clipped, []);
  assert.equal(watch.inkMask(blank, w, h).box, null);
  const edge = Buffer.from(blank); edge.fill(255, 0, 3 * 3);
  assert.deepEqual(watch.inkMask(edge, w, h).clipped, ['left', 'top']);
  // white letters on a white picture cannot be read; on black they can
  const white = Buffer.alloc(w * h * 3, 250), black = Buffer.alloc(w * h * 3, 8);
  assert.ok(watch.contrastBehind(white, ink, w, h, [255, 255, 255]).ratio < 1.2);
  assert.ok(watch.contrastBehind(black, ink, w, h, [255, 255, 255]).ratio > 15);
  assert.ok(watch.contrastInBox(white, ink.box, w, h, [255, 255, 255]) < 1.2);
  assert.equal(Math.round(watch.contrastRatio(watch.luminance([255, 255, 255]), watch.luminance([0, 0, 0]))), 21);
  assert.deepEqual(watch.spread([1, 2, 3, 4, 5, 6, 7], 3).map(x => x.item), [1, 4, 7]);
  assert.deepEqual(watch.spread([1, 2], 3).map(x => x.index), [0, 1]);
});

test('fixes: safe and creative, never the same fix twice, in an order that keeps them valid', () => {
  const issues = [
    { severity: 'warning', code: 'DEAD_AIR', time: 12, fix: { label: 'cut', operations: [{ op: 'delete_range', from: 12, to: 14 }] } },
    { severity: 'warning', code: 'DEAD_AIR', time: 4, fix: { label: 'cut', operations: [{ op: 'delete_range', from: 4, to: 6 }] } },
    { severity: 'warning', code: 'CUT_MID_WORD', time: 3, fix: { operations: [{ op: 'trim', clip: 'a', end: 3.1 }] } },
    { severity: 'warning', code: 'TEXT_AFTER_END', fix: { operations: [{ op: 'remove_text', index: 1 }] } },
    { severity: 'warning', code: 'TEXT_AFTER_END', fix: { operations: [{ op: 'remove_text', index: 3 }] } },
    { severity: 'warning', code: 'TEXT_LOW_CONTRAST', time: 1, fix: { operations: [{ op: 'update_text', index: 0, position: 'low' }] } },
    { severity: 'warning', code: 'SHORT_SHOT', fix: { label: 'Delete shot', operations: [{ op: 'delete', clip: 'x' }] } },
    { severity: 'warning', code: 'WEAK_HOOK', fix: { operations: [{ op: 'move', clip: 'x', to: 0 }] } },
    { severity: 'tip', code: 'ABRUPT_END', fix: { creative: true, operations: [{ op: 'set_options', options: { fadeOut: 0.4 } }] } },
    { severity: 'tip', code: 'NO_TEXT', intended: true, fix: { operations: [{ op: 'set_options', options: { title: 'x' } }] } },
    { severity: 'error', code: 'PLATFORM_TOO_LONG', fix: { tool: 'studio_fit_duration' } },
    { severity: 'tip', code: 'SOMETHING', fix: { operations: [{ op: 'delete_range', from: 1, to: 2 }] } },
    // re-timing every cut or trimming footage for a reason other than speech is not "safe"
    { severity: 'tip', code: 'OFF_BEAT', fix: { label: 'Snap cuts to beat', operations: [{ op: 'beat_sync' }] } },
    { severity: 'warning', code: 'BLACK_FRAMES', fix: { label: 'Trim black start', operations: [{ op: 'trim', clip: 'b', start: 1.2 }] } },
    { severity: 'tip', code: 'SOMETHING', fix: { operations: [{ op: 'trim', clip: 'b', end: 3 }] } },
    { severity: 'warning', code: 'ENDS_MID_SENTENCE', fix: { operations: [{ op: 'trim', clip: 'b', end: 9 }] } },
  ];
  assert.deepEqual(issues.map(watch.fixKind), ['safe', 'safe', 'safe', 'safe', 'safe', 'safe', 'creative', 'creative', 'creative', null, null, 'creative', 'creative', 'creative', 'creative', 'safe']);
  const safe = watch.planFixes(issues);
  assert.deepEqual(safe.map(f => [f.code, f.operations[0].op, f.operations[0].index ?? f.operations[0].from ?? null]),
    [['TEXT_LOW_CONTRAST', 'update_text', 0], ['TEXT_AFTER_END', 'remove_text', 3], ['TEXT_AFTER_END', 'remove_text', 1], ['CUT_MID_WORD', 'trim', null], ['ENDS_MID_SENTENCE', 'trim', null], ['DEAD_AIR', 'delete_range', 12], ['DEAD_AIR', 'delete_range', 4]]);
  assert.equal(watch.planFixes(issues, { apply: 'all' }).length, 14);
  // a fix that was tried is not tried again: the loop cannot spin on an issue its fix does not cure
  const tried = new Set(safe.map(f => f.signature));
  assert.deepEqual(watch.planFixes(issues, { tried }), []);
  assert.equal(watch.planFixes(issues, { max: 2 }).length, 2);
});

test('verdict: watch issues lower the score and the grade of the ship gate, intended notes do not count', () => {
  const base = { pass: true, score: 96, issues: [{ severity: 'tip', code: 'NO_MUSIC', intended: true, message: 'x' }] };
  const clean = watch.verdictWith(base, [], gradeOf);
  assert.deepEqual([clean.pass, clean.score, clean.grade, clean.warnings, clean.tips], [true, 96, 'AAA', 0, 1]);
  const marked = watch.verdictWith(base, [{ severity: 'warning', code: 'TEXT_LOW_CONTRAST', time: 4 }, { severity: 'tip', code: 'TEXT_TOO_BRIEF', time: 1 }], gradeOf);
  assert.deepEqual([marked.pass, marked.score, marked.grade, marked.warnings], [true, 86, 'A', 1]);
  assert.deepEqual(marked.issues.map(i => i.code), ['TEXT_LOW_CONTRAST', 'NO_MUSIC', 'TEXT_TOO_BRIEF']);
  assert.equal(watch.verdictWith(base, [{ severity: 'error', code: 'X' }], gradeOf).pass, false);
});

test('the tool: schema, profile, timeouts and the compact project', async () => {
  const tool = agentTools.find(t => t.name === 'studio_watch');
  assert.ok(tool, 'studio_watch is a tool'); assert.ok(tool.description.length <= 1024, `description is ${tool.description.length} characters`);
  assert.equal(tool.annotations.readOnlyHint, false); assert.equal(tool.inputSchema.additionalProperties, false);
  assert.ok(TOOL_PROFILES.core.includes('watch'));
  const schema = fullInputSchema('studio_watch'), id = '00000000-0000-4000-8000-000000000000';
  validateArguments({ projectId: id, action: 'fix', revision: 3, platform: 'tiktok', apply: 'all', maxPasses: 5, final: false }, schema);
  for (const bad of [{ projectId: id, action: 'ship' }, { projectId: id, maxPasses: 9 }, { projectId: id, platform: 'myspace' }, { projectId: id, format: '8k' }, { projectId: id, fixAll: true }, { action: 'watch' }]) {
    assert.throws(() => validateArguments(bad, schema), e => e.code === 'INVALID_ARGUMENTS', JSON.stringify(bad));
  }
  // the tool goes to the project's watch route with the body untouched
  const calls = [];
  const api = async (route, init) => { calls.push([route, init]); return route === '/health' ? { service: 'AI Edit Studio', version: '0.14.0' } : { ok: true, watch: { pass: true } }; };
  const out = await callAgentTool('studio_watch', { projectId: id, platform: 'reels' }, api);
  assert.deepEqual(calls[1], [`/studio/projects/${id}/watch`, { method: 'POST', body: { platform: 'reels' } }]); assert.equal(out.watch.pass, true);
  await assert.rejects(() => callAgentTool('studio_watch', { projectId: id }, async () => ({ service: 'AI Edit Studio', version: '0.12.4' })), e => e.code === 'RESTART_REQUIRED');
  // the released 0.13.0 has no watch route: a daemon of that version is told to restart, instead of a 404
  await assert.rejects(() => callAgentTool('studio_watch', { projectId: id }, async () => ({ service: 'AI Edit Studio', version: '0.13.0' })), e => e.code === 'RESTART_REQUIRED' && /0\.14/.test(e.message));
  // the CLI: --wait follows the loop to its end and prints the report, never the image bytes
  const { runStudioCommand } = await import('../src/agent-tools.mjs');
  let polls = 0;
  const loopApi = async (route, init) => {
    if (route === '/health') return { service: 'AI Edit Studio', version: '0.14.0' };
    if (init?.body?.action === 'fix') return { ok: true, watch: { started: true, project: { id, status: 'rendering', sources: [] } } };
    if (init?.body?.action === 'report') return { ok: true, watch: { status: 'done', summary: '2 fix(es)', imageBase64: 'AAAA' } };
    return { project: { id, status: ++polls < 2 ? 'rendering' : 'ready', sources: [], options: {}, exports: [] } };
  };
  const waited = await runStudioCommand('watch', { 'project-id': id, action: 'fix', revision: '3', wait: true }, loopApi);
  assert.equal(waited.watch.status, 'done'); assert.equal(waited.watch.imageBase64, undefined); assert.equal(polls, 2);
  const failing = async (route, init) => (route === '/health' ? { service: 'AI Edit Studio', version: '0.14.0' } : init?.body?.action === 'fix' ? { watch: { started: true, project: { id, status: 'rendering', sources: [] } } } : { project: { id, status: 'failed', errorCode: 'RENDER_FAILED', message: 'boom', sources: [] } });
  await assert.rejects(() => runStudioCommand('watch', { 'project-id': id, action: 'fix', revision: '3', wait: true }, failing), e => e.code === 'RENDER_FAILED');
  assert.ok(apiTimeoutMs(`/api/studio/projects/${id}/watch`) > 35_000, 'measuring a render may take longer than the default 35 s');
  // the started loop answers with the compact project, not every clip and caption of the edit
  const big = { id, name: 'x', revision: 4, status: 'rendering', sources: [{ file: 'a.mp4', duration: 60 }], options: { captions: Array.from({ length: 2000 }, (_, k) => ({ sourceIndex: 0, start: k * 0.03, end: k * 0.03 + 0.02, text: `caption ${k}` })) },
    plan: { clips: Array.from({ length: 300 }, (_, k) => ({ id: `c${k}`, sourceIndex: 0, start: k * 0.2, end: k * 0.2 + 0.1 })), actualDuration: 30 }, exports: [] };
  const fixStarted = await callAgentTool('studio_watch', { projectId: id, action: 'fix', revision: 4 }, async route => (route === '/health' ? { service: 'AI Edit Studio', version: '0.14.0' } : { ok: true, watch: { started: true, project: big } }));
  assert.equal(fixStarted.watch.project.view, 'summary'); assert.equal(fixStarted.watch.project.status, 'rendering'); assert.equal(fixStarted.watch.project.counts.captions, 2000);
  assert.ok(JSON.stringify(fixStarted).length < 5000, `${JSON.stringify(fixStarted).length} bytes`);
  const compact = compactProject({ id, name: 'x', revision: 4, sources: [], options: {}, exports: [], watch: { status: 'done', platform: 'tiktok', format: 'vertical', summary: '2 fix(es)', before: { score: 60 }, after: { score: 90 }, revisionBefore: 2, revisionAfter: 4, remaining: Array(50).fill({}), passes: [], proof: { file: 'p.jpg' } } });
  assert.deepEqual(Object.keys(compact.watch), ['status', 'platform', 'format', 'summary', 'before', 'after', 'revisionBefore', 'revisionAfter', 'proof', 'more']);
  assert.equal(compact.watch.proof, 'p.jpg');
});

test('picture: captions are drawn as the render draws them (drawtext and libass) and measured on the real frame', { skip: noFfmpeg, timeout: 120_000 }, async () => {
  const file = path.join(root, 'white.mp4'), dir = path.join(root, 'ink');
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xF4F4F4:s=360x640:r=30:d=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const cues = [{ start: 0.2, end: 1.8, text: 'These captions sit on a white wall' }, { start: 2, end: 3.8, text: 'and nobody can read them' }];
  const texts = [{ start: 0.5, end: 3.5, text: 'Subscribe', style: 'callout', position: 'low' }];
  const look = (extra = {}) => watch.watchPicture({ file, width: 360, height: 640, vertical: true, duration: 4, cues, texts, captionStyle: 'bold', captionPosition: 'low', platform: 'tiktok', dir, ...extra });
  const codes = r => r.issues.map(i => i.code);
  // white outlined captions on a white wall: unreadable, and the callout sits in the caption band
  const plain = await look();
  assert.deepEqual(codes(plain), ['CAPTIONS_LOW_CONTRAST', 'TEXT_OVER_CAPTIONS']);
  assert.ok(plain.issues[0].measured.contrast < 1.3); assert.deepEqual(plain.issues[0].fix.operations, [{ op: 'set_options', options: { captionStyle: 'box' } }]);
  assert.deepEqual(plain.issues[1].fix.operations, [{ op: 'update_text', index: 0, position: 'center' }]);
  assert.deepEqual(plain.measured.captions, { total: 2, measured: 2 });
  assert.ok(plain.measured.captionBox.y > 0.6 && plain.measured.captionBox.y + plain.measured.captionBox.h < 1 - 320 / 1920, 'the low captions of the engine stay above the TikTok buttons');
  // the boxed style is readable on anything
  assert.deepEqual(codes(await look({ captionStyle: 'box' })), ['TEXT_OVER_CAPTIONS']);
  // animated captions go through libass: another box, the same verdict; the big "pop" style has no boxed form
  const karaoke = await look({ captionAnimation: 'karaoke' });
  assert.deepEqual(codes(karaoke), ['CAPTIONS_LOW_CONTRAST', 'TEXT_OVER_CAPTIONS']);
  assert.notDeepEqual(karaoke.measured.captionBox, plain.measured.captionBox);
  const pop = await look({ captionAnimation: 'pop', captionPosition: 'middle' });
  const pale = pop.issues.find(x => x.code === 'CAPTIONS_LOW_CONTRAST'); assert.ok(pale); assert.equal(pale.fix, undefined);
  // every caption is measured, not only the one with the most letters: a shorter one can be wider. How wide depends on
  // the font of the computer, so what must be found is asked from the same drawing.
  const draw = { w: 270, h: 480, renderW: 360, renderH: 640, vertical: true, fontName: 'DejaVu Sans', dir }, zone = watch.safeZone('tiktok', 360, 640);
  for (const text of ['WWWWWWWW', 'WWWWWWWWWWWW', 'WWWWWWWWWWWWWWWW', 'WWWW WWWW WWWW']) {
    const wide = await watch.inkOf({ kind: 'caption', text, style: 'bold', position: 'low', animation: 'none' }, draw), seen = codes(await look({ cues: [{ start: 0.2, end: 1.8, text: 'ill ill ill ill ill ill' }, { start: 2, end: 3.8, text }] }));
    assert.equal(seen.includes('CAPTIONS_IN_UI_ZONE'), watch.zoneHits(wide.box, zone).length > 0, text); assert.equal(seen.includes('CAPTIONS_OUT_OF_FRAME'), wide.clipped.length > 0, text);
  }
  const many = n => Array.from({ length: n }, (_, k) => ({ start: k * 0.35, end: k * 0.35 + 0.35, text: `C${k}` }));
  assert.deepEqual((await look({ duration: 40, cues: many(40), captionStyle: 'box' })).measured.captions, { total: 40, measured: 40 });
  assert.deepEqual((await look({ duration: 40, cues: many(80), captionStyle: 'box' })).measured.captions, { total: 80, measured: 60 }, 'above 60: an even sample, and it says so');
  // nothing is left behind in the measuring folder
  assert.deepEqual(await fs.readdir(dir), []);
});

test('picture: the opening title, end title and label are measured too, every text counts, and the coverage is told', { skip: noFfmpeg, timeout: 180_000 }, async () => {
  const file = path.join(root, 'bright.mp4'), dir = path.join(root, 'ink-fixed');
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xF4F4F4:s=360x640:r=30:d=8', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const look = (extra = {}) => watch.watchPicture({ file, width: 360, height: 640, vertical: true, duration: 8, dir, ...extra });
  const codes = r => r.issues.map(i => `${i.field ?? i.text ?? ''}:${i.code}`);
  // without a platform: the white title on white is unreadable; the end title and the label bring their own box
  const plain = await look({ fixed: { title: 'White title', endTitle: 'Out now', label: 'v1.0' } });
  assert.deepEqual(codes(plain), ['title:TEXT_LOW_CONTRAST']); assert.deepEqual(plain.measured.fixed, { total: 3, measured: 3 });
  assert.equal(watch.fixKind(plain.issues[0]), 'creative', 'another style is a choice');
  const state = applyOperations({ clips: [clip('a', 0, 8)], options: { title: 'White title', texts: [] } }, plain.issues[0].fix.operations, { sources: [{ duration: 8 }] });
  assert.equal(state.options.title, ''); assert.equal(state.options.texts[0].style, 'lower'); assert.equal(state.options.texts[0].end, 3);
  assert.deepEqual((await look({ texts: state.options.texts })).issues, [], 'the fix works');
  // on TikTok the fixed places are under the interface
  assert.deepEqual(codes(await look({ platform: 'tiktok', fixed: { endTitle: 'Out now', label: 'v1.0' } })).sort(), ['endTitle:TEXT_IN_UI_ZONE', 'label:TEXT_IN_UI_ZONE']);
  // an end title of an edit under 3 s is never seen; a text on top of the title is reported
  assert.deepEqual(codes(await look({ duration: 2.9, fixed: { endTitle: 'Out now' } })), ['endTitle:TEXT_NOT_SHOWN']);
  assert.ok(codes(await look({ fixed: { title: 'White title' }, texts: [{ start: 1, end: 4, text: 'Low text', style: 'big', position: 'left-low' }] })).includes('0:TEXT_OVER_TEXT'));
  // thirty texts: all are looked at
  const texts = Array.from({ length: 30 }, (_, i) => ({ start: i * 0.25, end: i * 0.25 + 0.25, text: `T${i}`, style: 'lower', position: 'center' }));
  assert.deepEqual((await look({ texts })).measured.texts, { total: 30, measured: 30 });
  assert.deepEqual(await fs.readdir(dir), []);
});

test('picture: ink is measured at the size of the render, and two texts are never moved onto each other', { skip: noFfmpeg, timeout: 120_000 }, async () => {
  const dir = path.join(root, 'ink-size');
  // A boxed caption on a 1080×1920 TikTok render: its minimum font size and pixel border must not be blown up 4× by measuring at 270×480
  const zone = watch.safeZone('tiktok', 1080, 1920), cue = 'WE MADE WAVES WHEN WE WON';
  const caption = { kind: 'caption', text: cue, style: 'box', position: 'low', animation: 'none' };
  const real = await watch.inkOf(caption, { w: 270, h: 480, renderW: 1080, renderH: 1920, vertical: true, dir });
  const small = await watch.inkOf(caption, { w: 270, h: 480, vertical: true, dir });
  assert.ok(real.box.w < 0.7 && small.box.w > real.box.w + 0.15, `${JSON.stringify(real.box)} vs ${JSON.stringify(small.box)}`);
  assert.deepEqual(watch.zoneHits(real.box, zone), []);
  const boxed = await watch.watchPicture({ file: path.join(root, 'not-read.mp4'), width: 1080, height: 1920, vertical: true, duration: 4, cues: [{ start: 0.5, end: 2, text: cue }], captionStyle: 'box', platform: 'tiktok', dir });
  assert.deepEqual(boxed.issues, [], 'no false CAPTIONS_IN_UI_ZONE'); assert.ok(boxed.measured.captionBox.w < 0.7);
  // Two white titles on a light wall at the same time: each gets a fix, and no two end up on the same spot
  const file = path.join(root, 'wall.mp4');
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xF4F4F4:s=360x640:r=30:d=8,drawbox=x=0:y=ih*0.62:w=iw:h=ih*0.38:color=0x181818:t=fill', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const texts = [{ start: 2, end: 5, text: 'Big news', style: 'title', position: 'center' }, { start: 2, end: 5, text: 'Watch this', style: 'title', position: 'high' }];
  const seen = await watch.watchPicture({ file, width: 360, height: 640, vertical: true, duration: 8, texts, dir });
  assert.deepEqual(seen.issues.map(i => i.code), ['TEXT_LOW_CONTRAST', 'TEXT_LOW_CONTRAST']);
  const fixed = applyOperations({ clips: [clip('a', 0, 8)], options: { texts } }, seen.issues.flatMap(i => i.fix?.operations ?? []), { sources: [{ duration: 8 }] }).options.texts;
  const boxes = await Promise.all(fixed.map(t => watch.inkOf({ kind: 'text', text: t.text, style: t.style, position: t.position }, { w: 270, h: 480, renderW: 360, renderH: 640, vertical: true, dir })));
  const [a, b] = boxes.map(x => x.box);
  assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `the texts overlap: ${JSON.stringify(fixed)}`);
});

test('the record: a copy leaves the loop behind, a loop cut off by a restart is closed with its undo, the final render follows the master format', { skip: noFfmpeg, timeout: 120_000 }, async () => {
  const studio = await import('../src/studio.mjs');
  const file = path.join(root, 'record.mp4');
  const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=330:d=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  let p = await studio.createProject({ name: 'record', inputs: [file] });
  p = (await studio.editProject(p.id, { revision: p.revision, operations: [{ op: 'replace', clips: [{ sourceIndex: 0, start: 0, end: 3 }] }, { op: 'set_options', options: { masterFormat: 'qhd' } }] })).project;
  // without a platform, or for a 16:9 one, the loop delivers the project's own master format
  const planned = async platform => (await studio.watchProject(p.id, { action: 'fix', revision: p.revision, dryRun: true, ...(platform ? { platform } : {}) })).plan.format;
  assert.deepEqual([await planned(), await planned('youtube'), await planned('whatsapp'), await planned('tiktok')], ['qhd', 'qhd', 'whatsapp', 'vertical']);

  // the daemon stopped while the loop ran: on disk the project is rendering and the loop is running, one pass applied
  const projectFile = path.join(root, 'studio', 'projects', p.id, 'project.json');
  const saved = JSON.parse(await fs.readFile(projectFile, 'utf8'));
  Object.assign(saved, { status: 'rendering', watch: { status: 'running', startedAt: new Date().toISOString(), revisionBefore: p.revision - 1, passes: [{ pass: 0, applied: [], skipped: [] }] } });
  await fs.writeFile(projectFile, JSON.stringify(saved), 'utf8');
  const restarted = await import(`../src/studio.mjs?restart=${Date.now()}`); // a fresh engine, as after a restart
  const report = await restarted.watchProject(p.id, { action: 'report' });
  assert.deepEqual([report.status, report.running, report.revisionAfter], ['interrupted', false, p.revision]);
  assert.match(report.error, /INTERRUPTED/); assert.match(report.undo, new RegExp(`revision:${p.revision}, toRevision:${p.revision - 1}`));
  assert.equal(JSON.parse(await fs.readFile(projectFile, 'utf8')).watch.status, 'interrupted', 'closed on disk too');
  // a record left 'running' without a job behind it is closed when it is read
  const live = await studio.getProject(p.id);
  live.watch = { status: 'running', revisionBefore: p.revision, passes: [] };
  const stale = await studio.watchProject(p.id, { action: 'report' });
  assert.equal(stale.status, 'interrupted'); assert.equal(stale.undo, undefined, 'nothing to undo');

  // a copy starts without the original's loop: no report, no sheet, no undo for revisions it never had
  const sheet = path.join(root, 'studio', 'projects', p.id, 'watch', 'proof.jpg');
  await fs.mkdir(path.dirname(sheet), { recursive: true }); await fs.writeFile(sheet, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  live.watch = { status: 'done', summary: '1 fix(es)', revisionBefore: 1, revisionAfter: p.revision, proof: { file: sheet }, undo: 'studio_restore {…}' };
  assert.ok((await studio.watchProject(p.id, { action: 'report', image: true })).imageBase64, 'the original shows its own sheet');
  const copy = await studio.duplicateProject(p.id, {});
  assert.equal(copy.watch, undefined); assert.equal(compactProject(copy).watch, undefined);
  await assert.rejects(() => studio.watchProject(copy.id, { action: 'report' }), e => e.code === 'NOT_WATCHED');
  // and a record that names a sheet outside the project's own folder does not hand that file out
  (await studio.getProject(copy.id)).watch = { status: 'done', proof: { file: sheet } };
  assert.equal((await studio.watchProject(copy.id, { action: 'report', image: true })).imageBase64, undefined);
});

test('MCP: the sheet is an image block, and action "fix" waits its turn behind earlier changes', { timeout: 30_000 }, async () => {
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const id = '00000000-0000-4000-8000-000000000014', arrived = [];
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; });
    req.on('end', () => {
      const reply = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.url === '/api/health') return reply({ ok: true, service: 'AI Edit Studio', version: '0.14.0', schemaVersion: 2 });
      const body = raw ? JSON.parse(raw) : {};
      arrived.push(`${req.url.split('/').at(-1)}${body.action ? `:${body.action}` : ''}`);
      if (req.url.endsWith('/edit')) return void setTimeout(() => reply({ ok: true, project: { id, revision: 6, status: 'draft' } }), 600);
      if (body.action === 'report') return reply({ ok: true, watch: { status: 'done', summary: '2 fix(es)', proof: { file: 'proof.jpg' }, mimeType: 'image/jpeg', imageBase64: '/9j/AAAA' } });
      reply({ ok: true, watch: { started: true, project: { id, revision: 6, status: 'rendering' } } });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const child = spawn(process.execPath, ['mcp.mjs'], { cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), env: { ...process.env, GAME_TRAILER_STUDIO_PORT: String(server.address().port) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const got = []; let buffer = '';
  child.stdout.on('data', d => { buffer += d; let i; while ((i = buffer.indexOf('\n')) >= 0) { got.push(JSON.parse(buffer.slice(0, i))); buffer = buffer.slice(i + 1); } });
  const send = m => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const until = async n => { for (let i = 0; i < 400; i++) { const m = got.find(x => x.id === n); if (m) return m; await new Promise(r => setTimeout(r, 25)); } throw new Error(`no answer to ${n}`); };
  try {
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    await until(1);
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/call', params: { name: 'studio_edit', arguments: { projectId: id, revision: 5, operations: [{ op: 'set_options', options: { fadeOut: 0 } }] } } });
    send({ id: 3, method: 'tools/call', params: { name: 'studio_watch', arguments: { projectId: id, action: 'fix', revision: 6 } } });
    send({ id: 4, method: 'tools/call', params: { name: 'studio_watch', arguments: { projectId: id, action: 'report', image: true } } });
    const [edit, fix, report] = await Promise.all([2, 3, 4].map(until));
    assert.equal(edit.result.isError, false); assert.equal(fix.result.isError, false, JSON.stringify(fix.result));
    assert.ok(arrived.indexOf('edit') < arrived.indexOf('watch:fix'), `the change that was sent first arrives first: ${arrived}`);
    assert.ok(arrived.indexOf('watch:report') < arrived.indexOf('watch:fix'), `a report does not wait for the queue: ${arrived}`);
    const [text, image] = report.result.content;
    assert.deepEqual([text.type, image?.type, image?.data, image?.mimeType], ['text', 'image', '/9j/AAAA', 'image/jpeg']);
    assert.ok(!text.text.includes('/9j/AAAA') && report.result.structuredContent.watch.imageBase64 === undefined, 'the bytes are not in the text');
    assert.equal(report.result.structuredContent.watch.summary, '2 fix(es)');
  } finally { child.kill(); server.close(); }
});

test('end to end: a talk with white text on a white wall, a word cut in half, dead air and a clipped ending is watched, fixed and proven', { skip: noFfmpeg, timeout: 420_000 }, async () => {
  const studio = await import('../src/studio.mjs');
  const make = (name, args) => { const file = path.join(root, name); const r = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', ...args, file], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return file; };
  // 9:16 "talking head": a white wall above a dark desk, a moving mark, tone bursts as words (0.38 s of every 0.5 s), nothing at 6–9 s
  const talk = make('talk.mp4', ['-f', 'lavfi', '-i', 'color=c=0xF4F4F4:s=360x640:r=30:d=14,drawbox=x=0:y=ih*0.62:w=iw:h=ih*0.38:color=0x181818:t=fill,drawbox=x=mod(t*40\\,300):y=60:w=40:h=40:color=0x3060C0:t=fill',
    '-f', 'lavfi', '-i', "sine=f=220:d=14,volume='if(between(t,6,9),0,if(lt(mod(t,0.5),0.38),0.6,0.02))':eval=frame", '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);
  let p = await studio.createProject({ name: 'watch', inputs: [talk] });
  const words = say('This is the first idea we want to share. And here is the second idea that matters most. Thanks for watching.', { gapFrom: 6, gapTo: 9 });
  await studio.importTranscript(p.id, { sourceIndex: 0, words });
  p = studio.projectView(await studio.getProject(p.id));
  const edit = await studio.editProject(p.id, { revision: p.revision, operations: [
    { op: 'replace', clips: [{ sourceIndex: 0, start: 0, end: 2.7 }, { sourceIndex: 0, start: 4, end: 11.2 }] }, // 2.7 is inside "idea", 11.2 inside "that"
    { op: 'set_options', options: { allowJumpCuts: true, fadeOut: 0, duration: 9 } },
    { op: 'add_text', start: 0.3, end: 2.2, text: 'Two ideas', style: 'title', position: 'high' }, // white letters on the white wall
    { op: 'add_text', start: 3, end: 3.6, text: 'Follow for part two of this series', style: 'big', position: 'low' }] }); // 0.6 s for 34 characters, and into the app's buttons
  p = edit.project;
  const startRevision = p.revision;

  // nothing rendered: nothing to watch, and the answer says how to go on
  const empty = await studio.watchProject(p.id, { platform: 'tiktok' });
  assert.equal(empty.pass, false); assert.equal(empty.watched, null); assert.ok(empty.issues.some(i => i.code === 'NOT_RENDERED')); assert.match(empty.next, /action:"fix"/);
  await assert.rejects(() => studio.watchProject(p.id, { action: 'report' }), e => e.code === 'NOT_WATCHED');
  await assert.rejects(() => studio.watchProject(p.id, { action: 'fix' }), e => e.code === 'INVALID_ARGUMENTS' && /revision is required/.test(e.message));
  await assert.rejects(() => studio.watchProject(p.id, { action: 'fix', revision: p.revision, platform: 'myspace' }), e => e.code === 'INVALID_ARGUMENTS');
  await assert.rejects(() => studio.watchProject(p.id, { action: 'fix', revision: p.revision, format: '8k' }), e => e.code === 'INVALID_EXPORT');
  await assert.rejects(() => studio.watchProject(p.id, { action: 'fix', revision: p.revision, apply: 'everything' }), e => e.code === 'INVALID_ARGUMENTS');
  const dry = await studio.watchProject(p.id, { action: 'fix', dryRun: true, platform: 'tiktok' });
  assert.deepEqual([dry.dryRun, dry.plan.format, dry.plan.draftShape, dry.plan.maxPasses, dry.plan.apply], [true, 'vertical', 'vertical', 3, 'safe']);
  assert.equal((await studio.getProject(p.id)).revision, startRevision, 'a dry run changes nothing');

  // watch a preview: every planted fault is found, with a time and a fix
  await studio.exportProject(p.id, { revision: p.revision, preview: true, previewFormat: 'vertical' });
  let done = await studio.waitProject(p.id, { until: 'idle', timeoutSeconds: 200 });
  assert.equal(done.project.status, 'ready', `${done.project.message} ${done.project.errorDetail ?? ''}`);
  const seen = await studio.watchProject(p.id, { platform: 'tiktok' });
  const byCode = code => seen.issues.filter(i => i.code === code);
  assert.deepEqual(seen.watched.texts, { total: 2, measured: 2 }); assert.equal(seen.watched.transcripts, 1); assert.ok(seen.watched.frames >= 2);
  assert.equal(seen.watched.safeZone.platform, 'tiktok'); assert.equal(seen.watched.size, '270x480');
  assert.equal(byCode('TEXT_LOW_CONTRAST').length, 1);
  assert.ok(byCode('TEXT_LOW_CONTRAST')[0].measured.contrast < watch.MIN_CONTRAST, JSON.stringify(byCode('TEXT_LOW_CONTRAST')[0]));
  assert.equal(byCode('TEXT_LOW_CONTRAST')[0].fix.operations[0].op, 'update_text');
  assert.equal(byCode('TEXT_IN_UI_ZONE').length, 1); assert.match(byCode('TEXT_IN_UI_ZONE')[0].message, /bottom of the frame, where tiktok/);
  assert.equal(byCode('TEXT_TOO_BRIEF').length, 1);
  assert.equal(byCode('CUT_MID_WORD').length, 1); assert.match(byCode('CUT_MID_WORD')[0].message, /Shot 1 ends inside the word "idea"/);
  assert.equal(byCode('ENDS_MID_SENTENCE').length, 1); assert.match(byCode('ENDS_MID_SENTENCE')[0].message, /after "that"/);
  const dead = byCode('DEAD_AIR');
  assert.equal(dead.length, 1); assert.ok(Math.abs(dead[0].measured.start - 4.7) < 0.2 && Math.abs(dead[0].measured.end - 7.7) < 0.2, JSON.stringify(dead[0].measured));
  assert.equal(dead[0].fix.operations[0].op, 'remove_ranges'); assert.equal(dead[0].fix.auto, 'safe');
  assert.ok(Math.abs(dead[0].fix.operations[0].ranges[0].start - 6.2) < 0.2 && Math.abs(dead[0].fix.operations[0].ranges[0].end - 8.8) < 0.2, 'the cut is in source seconds');
  assert.ok(!seen.issues.some(i => i.code === 'QC_SILENCE'), 'the same silence is not reported twice');
  assert.ok(seen.fixable.safe >= 5); assert.match(seen.next, /studio_watch \{action:"fix"/);
  assert.ok(seen.score < 70, `score ${seen.score}`);
  // paging keeps the answer bounded
  const page = await studio.watchProject(p.id, { platform: 'tiktok', limit: 2 });
  assert.equal(page.issues.length, 2); assert.equal(page.issueCount, seen.issueCount); assert.deepEqual(page.nextIssues, { offset: 2, limit: 2 });
  // on a platform without interface zones the text is measured, the zone is not
  const wide = await studio.watchProject(p.id, { platform: 'youtube' });
  assert.equal(wide.watched.safeZone, null); assert.ok(!wide.issues.some(i => i.code === 'TEXT_IN_UI_ZONE')); assert.ok(wide.issues.some(i => i.code === 'PLATFORM_ASPECT'));

  // the finish loop
  const started = await studio.watchProject(p.id, { action: 'fix', revision: p.revision, platform: 'tiktok', format: 'vertical720', maxPasses: 2 });
  assert.equal(started.started, true); assert.equal(started.project.status, 'rendering');
  await assert.rejects(() => studio.watchProject(p.id, { platform: 'tiktok' }), e => e.code === 'ENGINE_BUSY');
  done = await studio.waitProject(p.id, { until: 'idle', timeoutSeconds: 280 });
  if (done.timedOut) done = await studio.waitProject(p.id, { until: 'idle', timeoutSeconds: 120 });
  assert.equal(done.project.status, 'ready', `${done.project.message} ${done.project.errorDetail ?? ''}`);
  const report = await studio.watchProject(p.id, { action: 'report', image: true });
  assert.equal(report.status, 'done'); assert.equal(report.running, false);
  assert.ok(report.after.score >= report.before.score + 25, `${report.before.score} → ${report.after.score}`);
  assert.ok(['AAA', 'AA', 'A'].includes(report.after.grade), report.after.grade); assert.equal(report.after.pass, true);
  for (const code of ['TEXT_LOW_CONTRAST', 'TEXT_IN_UI_ZONE', 'TEXT_TOO_BRIEF', 'CUT_MID_WORD', 'ENDS_MID_SENTENCE', 'DEAD_AIR']) {
    assert.ok(report.fixed.some(f => f.code === code), `${code} was fixed`);
    assert.ok(!report.remaining.some(i => i.code === code), `${code} is gone: ${JSON.stringify(report.remaining.filter(i => i.code === code))}`);
  }
  assert.ok(report.passes.length >= 2 && report.passes[0].pass === 0 && report.passes[1].applied.length >= 6);
  assert.equal(report.final.format, 'vertical720'); assert.equal(report.final.measured.width, 720); assert.equal(report.final.measured.height, 1280);
  assert.equal(report.revisionBefore, startRevision); assert.ok(report.revisionAfter > startRevision); assert.match(report.undo, new RegExp(`toRevision:${startRevision}`));
  assert.deepEqual([...Buffer.from(report.imageBase64, 'base64').subarray(0, 2)], [0xff, 0xd8], 'the before/after sheet is a JPEG');
  assert.equal(report.proof.rows.join(), 'before,after'); assert.ok(report.proof.times.length >= 2);
  // the edit itself: the word and the sentence are whole, the silence is gone, the texts are readable and clear of the buttons
  const after = await studio.getProject(p.id);
  assert.deepEqual(watch.speechCuts({ clips: after.plan.clips, transcripts: { 0: { words } }, sources: after.sources }), []);
  assert.equal(after.plan.clips.length, 3, 'the silent stretch was cut out of the second shot');
  assert.ok(after.plan.actualDuration < 9.9 && after.plan.actualDuration > 8, `duration ${after.plan.actualDuration}`);
  const [first, second] = after.options.texts;
  assert.notEqual(first.position, 'high'); assert.ok(second.end - second.start >= 1.9); assert.ok(second.style === 'lower' || second.position !== 'low');
  assert.equal(after.exports.at(-1).format, 'vertical720'); assert.equal(after.exports.at(-1).revision, after.revision);
  // every pass is one revision with a name, and the loop can be undone as a whole
  const history = await studio.listHistory(p.id);
  assert.ok((history.revisions ?? history).some(r => /^Finish loop pass 1: \d+ fix\(es\)/.test(r.summary)));
  // watching the result finds none of it again, and a second loop has nothing to do
  const again = await studio.watchProject(p.id, { platform: 'tiktok' });
  assert.equal(again.format, 'vertical720'); assert.equal(again.fixable.safe, 0); assert.equal(again.score, report.after.score);
  const compact = compactProject(studio.projectView(after));
  assert.equal(compact.watch.status, 'done'); assert.match(compact.watch.summary, /fix\(es\) in 1 pass/);
  const restored = await studio.restoreRevision(p.id, { revision: after.revision, toRevision: startRevision });
  assert.equal((restored.project ?? restored).plan.clips.length, 2);
});
