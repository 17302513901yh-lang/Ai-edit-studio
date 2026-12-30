// studio_track_subject: the measured path, and what the renders do with it, checked on the pixels.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-track-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const { trackBox, decodeTrackFrames, normalizeTracks, simplifyKeys, pathExpression, trackedRegions, movingRegionFilter } = await import('../src/track.mjs');
const { interpolateKeys, framingMap, trackedAt, applyOperations } = await import('../public/edit-ops.js');
const { stillTracks } = await import('../src/publish.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';
const ff = args => { const r = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 28 }); assert.equal(r.status, 0, String(r.stderr)); return r.stdout; };

// The subject: a magenta plate with a pattern, 120×80 in a 1280×720 picture, over a detailed grey background.
const PW = 120, PH = 80, at = t => [200 + 100 * t + 60 * Math.sin(2 * t), 280 + 90 * Math.sin(1.3 * t)];
const boxAt = t => { const [x, y] = at(t); return { x: x / 1280, y: y / 720, w: PW / 1280, h: PH / 720 }; };
let clipFile;
function subject(name = 'subject', extra = '', crf = 16) {
  const file = path.join(root, `${name}.mp4`);
  ff(['-f', 'lavfi', '-i', 'mandelbrot=s=1280x720:r=30:maxiter=80', '-f', 'lavfi', '-i', `color=c=0xff00ff:s=${PW}x${PH}:r=30,drawbox=x=12:y=10:w=26:h=26:color=white:t=fill,drawbox=x=70:y=44:w=38:h=24:color=black:t=fill,drawbox=x=52:y=8:w=10:h=60:color=0x8800aa:t=fill`,
    '-f', 'lavfi', '-i', 'sine=frequency=300', '-filter_complex', `[0]hue=s=0[g];[g][1]overlay=x='200+100*t+60*sin(2*t)':y='280+90*sin(1.3*t)'${extra}[v]`, '-map', '[v]', '-map', '2:a', '-t', '8', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  return file;
}
/** Per frame of a render: how much of the subject's magenta is in the picture and where its middle is. */
function magenta(file, { fps = 10, band = false } = {}) {
  const [W, H] = String(spawnSync(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]).stdout).trim().split(',').map(Number);
  const w = 320, h = Math.round(320 * H / W / 2) * 2, raw = ff(['-i', file, '-vf', `fps=${fps},scale=${w}:${h}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']), out = [];
  for (let o = 0; o + w * h * 3 <= raw.length; o += w * h * 3) {
    let n = 0, sx = 0;
    for (let i = band ? w * Math.round((h - w * 9 / 16) / 2) : 0; i < (band ? w * Math.round((h + w * 9 / 16) / 2) : w * h); i++) { const r = raw[o + i * 3], g = raw[o + i * 3 + 1], b = raw[o + i * 3 + 2]; if (r > 170 && b > 170 && g < 110) { n++; sx += i % w; } }
    out.push({ share: n / (w * h), x: n ? sx / n / w : null });
  }
  return out;
}
async function project(clips, options = {}) {
  clipFile ??= subject();
  const p = await studio.createProject({ name: 'Track', inputs: [clipFile], options: { fadeIn: 0, fadeOut: 0, ...options } });
  return studio.saveProject(p.id, { revision: 1, clips });
}
async function render(id, revision, request) {
  await studio.exportProject(id, { revision, ...request });
  const { project: p } = await studio.waitProject(id, { timeoutSeconds: 240 });
  assert.equal(p.status, 'ready', `${p.message} ${p.errorDetail ?? ''}`);
  return p.exports.at(-1).output;
}

test('paths: interpolation, simplification and the FFmpeg expression agree', () => {
  const keys = Array.from({ length: 60 }, (_, i) => [i / 10, 0.1 + i / 100, 0.5 + 0.2 * Math.sin(i / 6), 0.1, 0.1]);
  const simple = simplifyKeys(keys, 0.002);
  assert.ok(simple.length < 45 && simple.length > 4);
  for (const k of keys) interpolateKeys(simple, k[0]).slice(1).forEach((v, i) => assert.ok(Math.abs(v - k[i + 1]) <= 0.0021));
  assert.deepEqual(interpolateKeys(keys, -5).slice(1), keys[0].slice(1)); assert.deepEqual(interpolateKeys(keys, 99).slice(1), keys.at(-1).slice(1));
  const evaluate = (e, t) => Function('t', 'gte', 'lt', `return ${e}`)(t, (a, b) => (a >= b ? 1 : 0), (a, b) => (a < b ? 1 : 0));
  const points = simple.map(k => [k[0], k[2] * 700]), expr = pathExpression(points);
  for (const t of [-1, 0, 0.05, 1.234, 3.3, 5.9, 7]) assert.ok(Math.abs(evaluate(expr, t) - interpolateKeys(points, t)[1]) < 0.2, `t=${t}`);
});

test('tracks are validated; the monitor, a still and a cut agree on where the area is', () => {
  const track = { id: 'a1', sourceIndex: 0, keys: [[1, 0.1, 0.2, 0.1, 0.1], [3, 0.5, 0.2, 0.1, 0.1]], pad: 0 };
  const [clean] = normalizeTracks([track]);
  assert.equal(clean.mode, 'blur');
  for (const bad of [{ ...track, id: 'A!' }, { ...track, keys: [] }, { ...track, keys: [[2, 0, 0, 0.1, 0.1], [1, 0, 0, 0.1, 0.1]] }, { ...track, mode: 'x' }, { ...track, keys: [[1, 0, 0, 0, 0.1]] }]) assert.throws(() => normalizeTracks([bad]));
  assert.throws(() => normalizeTracks([track, track]), /own id/);
  const source = { duration: 10, video: { width: 1920, height: 1080 } };
  // the same footage later in the edit, at double speed: source second 2 is on screen at 5.5
  const clips = [{ id: 'x', sourceIndex: 0, start: 5, end: 10 }, { id: 'y', sourceIndex: 0, start: 1, end: 4, speed: 2 }];
  const [seen] = trackedAt([clean], clips, [source], 5.5);
  assert.ok(Math.abs(seen.x - 0.3) < 1e-6 && Math.abs(seen.w - 0.1) < 1e-6);
  assert.deepEqual(trackedAt([clean], clips, [source], 2), [], 'other footage of the same source is not covered');
  const moving = trackedRegions([clean], [{ ...clips[1], duration: 1.5 }], [[5, 6.5]], () => framingMap(16 / 9, 16 / 9));
  assert.equal(moving.length, 1); assert.ok(Math.abs(interpolateKeys(moving[0].path, 5.5)[1] - 0.3) < 0.002);
  assert.ok(movingRegionFilter(moving, { input: 'in', width: 1280, height: 720, duration: 10 }).lines.length >= 3);
  // mirrored shot: the area is mirrored with it
  const flipped = trackedRegions([clean], [{ ...clips[1], duration: 1.5, mirror: true }], [[5, 6.5]], () => framingMap(16 / 9, 16 / 9));
  assert.ok(Math.abs(interpolateKeys(flipped[0].path, 5.5)[1] - 0.6) < 0.002);
  const [still] = stillTracks({ clip: clips[1], tracks: [clean], time: 2, source, width: 1920, height: 1080 });
  assert.ok(Math.abs(still.x - 0.3) < 1e-6);
  // a crop follows a track or a focus point: the last choice wins
  const state = { clips, options: {} }, ctx = { sources: [source] };
  const following = applyOperations(state, [{ op: 'set', clip: 'y', follow: 'a1' }], ctx).clips[1];
  assert.equal(following.framing, 'fill'); assert.equal(following.follow, 'a1');
  assert.equal(applyOperations({ clips: [clips[0], following], options: {} }, [{ op: 'set', clip: 'y', focusX: 0.2 }], ctx).clips[1].follow, undefined);
});

test('the tracker stays on the subject, sees a hidden stretch, and refuses what it cannot follow', { skip }, async () => {
  clipFile ??= subject();
  const decoded = await decodeTrackFrames(clipFile, 0, 8, { box: boxAt(3) });
  const free = trackBox(decoded, boxAt(3), Math.round(3 * decoded.fps));
  assert.equal(free.confidence, 'high', JSON.stringify({ ...free, keys: free.keys.length })); assert.deepEqual(free.lost, []);
  for (let t = 0.2; t < 7.8; t += 0.1) {
    const [, x, y, w, h] = interpolateKeys(free.keys, t), b = boxAt(t);
    assert.ok(Math.hypot((x + w / 2 - b.x - b.w / 2) * 1280, (y + h / 2 - b.y - b.h / 2) * 720) < 12, `off at ${t.toFixed(1)} s`);
  }
  // a wall in front of it for a while
  // (at crf 17 the walk back from where it reappears used to settle on the edge of the wall)
  for (const crf of [16, 17]) {
    const walled = subject(`walled${crf}`, "[m];[m]drawbox=x=440:y=0:w=230:h=720:color=0x334455:t=fill", crf);
    const hidden = trackBox(await decodeTrackFrames(walled, 0, 8, { box: boxAt(0.4) }), boxAt(0.4), 6);
    assert.ok(hidden.lost.length >= 1, `the hidden stretch is reported: ${JSON.stringify({ ...hidden, keys: hidden.keys.map(k => k.slice(0, 2)) })}`);
    const [, x, , w] = interpolateKeys(hidden.keys, 7), b = boxAt(7);
    assert.ok(Math.abs((x + w / 2 - b.x - b.w / 2) * 1280) < 14, 'found again behind the wall');
  }
  const flat = path.join(root, 'flat.mp4'); ff(['-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', flat]);
  const plain = await decodeTrackFrames(flat, 0, 1);
  assert.throws(() => trackBox(plain, { x: 0.3, y: 0.3, w: 0.2, h: 0.2 }, 3), { code: 'TRACK_PLAIN' });
  assert.throws(() => trackBox(plain, { x: 0.3, y: 0.3, w: 0.005, h: 0.2 }, 3), { code: 'TRACK_TOO_SMALL' });
});

test('hiding: the subject is covered in every frame of the 16:9 and the 9:16 render, also after a cut, a mirror and a speed change', { skip }, async () => {
  const p = await project([{ sourceIndex: 0, start: 0.5, end: 7.5 }]);
  const before = magenta(await render(p.id, p.revision, { preview: true }));
  assert.ok(before.every(f => f.share > 0.002), 'the subject is visible without tracking');
  const made = await studio.trackProject(p.id, { revision: p.revision, at: 2.5, ...boxAt(3), use: 'box', color: '#00ff00', label: 'plate', image: true });
  assert.equal(made.confidence, 'high'); assert.equal(made.project.options.tracks.length, 1); assert.ok(made.sheet.imageBase64.length > 2000);
  const clean = magenta(await render(p.id, made.project.revision, { preview: true }));
  assert.ok(clean.every(f => f.share < 0.0004), `visible: ${Math.max(...clean.map(f => f.share))}`);
  // now cut the shot in two, re-time and mirror the second half, put it first, and render vertically
  const cut = await studio.editProject(p.id, { revision: made.project.revision, operations: [{ op: 'split', at: 3 }, { op: 'set', clip: 1, speed: 1.5, mirror: true }, { op: 'move', clip: 1, to: 0 }] });
  for (const previewFormat of ['landscape', 'vertical']) {
    // (9:16 without a crop shows the whole picture in the middle band, over a strongly blurred copy of itself)
    const after = magenta(await render(p.id, cut.project.revision, { preview: true, previewFormat }), { band: previewFormat === 'vertical' });
    assert.ok(after.length > 40); assert.ok(after.every(f => f.share < 0.0004), `${previewFormat}: ${Math.max(...after.map(f => f.share))}`);
  }
  // extending the shot beyond the tracked footage is said out loud
  const gap = await studio.editProject(p.id, { revision: cut.project.revision, dryRun: true, operations: [{ op: 'trim', clip: 1, start: 0 }] });
  assert.equal(gap.warnings, undefined, 'half a second of handle is covered');
  const listed = await studio.trackProject(p.id, { action: 'list' });
  assert.equal(listed.tracks[0].label, 'plate'); assert.equal(listed.tracks[0].from, 0);
  const removed = await studio.trackProject(p.id, { action: 'remove', id: listed.tracks[0].id, revision: cut.project.revision });
  assert.equal(removed.project.options.tracks.length, 0);
  await assert.rejects(studio.trackProject(p.id, { action: 'remove', id: 'nope', revision: removed.project.revision }), { code: 'TRACK_NOT_FOUND' });
});

test('following: a vertical crop keeps the subject near the middle where a fixed crop loses it', { skip }, async () => {
  const p = await project([{ sourceIndex: 0, start: 0, end: 7.5, framing: 'fill' }]);
  const fixed = magenta(await render(p.id, p.revision, { preview: true, previewFormat: 'vertical' }));
  assert.ok(fixed.filter(f => f.share < 0.001).length > 10, 'the fixed crop loses the subject');
  const made = await studio.trackProject(p.id, { revision: p.revision, sourceIndex: 0, time: 3, ...boxAt(3), use: 'follow' });
  const clip = made.project.plan.clips[0]; assert.equal(clip.follow, made.track.id); assert.equal(clip.framing, 'fill');
  const seen = magenta(await render(p.id, made.project.revision, { preview: true, previewFormat: 'vertical' }));
  assert.ok(seen.every(f => f.share > 0.004), 'in the frame all the time');
  assert.ok(seen.every(f => Math.abs(f.x - 0.5) < 0.22), `off centre: ${Math.max(...seen.map(f => Math.abs(f.x - 0.5))).toFixed(2)}`);
  const jump = Math.max(...seen.slice(1).map((f, i) => Math.abs(f.x - seen[i].x))); assert.ok(jump < 0.12, `the crop glides (largest step ${jump.toFixed(2)})`);
});

test('a range render shows hidden areas and sound effects at their own moment', { skip }, async () => {
  const p = await project([{ sourceIndex: 0, start: 0, end: 7.5 }], { regions: [{ x: 0, y: 0, w: 1, h: 1, start: 4, end: 5, mode: 'box', color: '#000000' }], sfx: [{ time: 4.5, kind: 'pop' }, { time: 1, kind: 'pop' }] });
  const r = studio.rangeEdit(await studio.getProject(p.id), 3.5, 6);
  assert.deepEqual(r.options.regions.map(g => [g.start, g.end]), [[0.5, 1.5]]); assert.deepEqual(r.options.sfx.map(x => x.time), [1]);
  await studio.renderRange(p.id, { revision: p.revision, from: 3.5, to: 6 });
  const { project: done } = await studio.waitProject(p.id, { timeoutSeconds: 120 });
  assert.equal(done.status, 'ready', done.message);
  const frames = magenta(done.exports.at(-1).output);
  assert.ok(frames.slice(7, 14).every(f => f.share === 0), 'covered between 0.5 and 1.5 s of the range'); assert.ok(frames[2].share > 0.002 && frames[18].share > 0.002);
});

test('requests that cannot work are refused with a reason', { skip }, async () => {
  const p = await project([{ sourceIndex: 0, start: 1, end: 5 }]), call = r => studio.trackProject(p.id, { revision: p.revision, ...r });
  await assert.rejects(call({ at: 1 }), /x, y, w and h/);
  await assert.rejects(call({ at: 99, ...boxAt(2) }), /timeline second/);
  await assert.rejects(call({ at: 1, x: 0, y: 0, w: 1, h: 1 }), /whole picture/);
  await assert.rejects(call({ sourceIndex: 3, time: 1, ...boxAt(1) }), /sourceIndex/);
  await assert.rejects(studio.trackProject(p.id, { revision: p.revision + 4, at: 1, ...boxAt(2) }), { code: 'REVISION_CONFLICT' });
  const dry = await studio.trackProject(p.id, { at: 1, ...boxAt(2), dryRun: true });
  assert.equal(dry.dryRun, true); assert.equal((await studio.getProject(p.id)).revision, p.revision);
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
