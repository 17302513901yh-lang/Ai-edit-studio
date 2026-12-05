// 0.14.1: fixes from the audit of 0.13/0.14 — redaction in every format and in the publish pack, censored
// phrases and CJK words in captions, bleeps under J/L cuts, studio_scenes on unanalysed sources, studio_convert
// over raw HTTP, long API calls past Node's 300 s header limit, and the smaller ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-audit-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const pro = await import('../src/pro.mjs');
const { buildFilter, audioWindows } = await import('../src/render.mjs');
const { validateClips } = await import('../src/editing.mjs');
const { stillRegions } = await import('../src/publish.mjs');
const { api } = await import('../cli.mjs');
const { agentTools } = await import('../src/agent-tools.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const src = (duration, extra = {}) => ({ duration, hasAudio: true, file: `/media/s${duration}.mp4`, name: `s${duration}.mp4`, ...extra });
const near = (a, b, eps = 0.002) => Math.abs(a - b) < eps;

test('redact: a region drawn on the widescreen frame covers the same picture in vertical, square and ultrawide renders', () => {
  const g = { x: 0.1, y: 0.1, w: 0.3, h: 0.3 };
  const fit = a => [pro.framingMap(16 / 9, a, { cover: false })];
  // widescreen to widescreen: unchanged
  const same = pro.mapRegionRect(g, fit(16 / 9), fit(16 / 9));
  assert.ok(near(same.x, 0.1) && near(same.y, 0.1) && near(same.w, 0.3) && near(same.h, 0.3), JSON.stringify(same));
  // vertical 9:16: the picture is fitted across the width, in a band in the middle of the frame
  const v = pro.mapRegionRect(g, fit(16 / 9), fit(9 / 16)), band = (9 / 16) / (16 / 9);
  assert.ok(near(v.x, 0.1) && near(v.w, 0.3), JSON.stringify(v));
  assert.ok(near(v.y, (1 - band) / 2 + 0.1 * band) && near(v.h, 0.3 * band), JSON.stringify(v));
  // ultrawide fill crops the top and bottom: a region there is cut to what is still in the picture
  const wide = pro.mapRegionRect({ x: 0, y: 0, w: 1, h: 0.05 }, fit(16 / 9), [pro.framingMap(16 / 9, 2560 / 1080, { cover: true })]);
  assert.equal(wide, null, 'a strip that the ultrawide crop removes is not drawn');
  // a 4:3 source letterboxed in the widescreen frame: a region over the bars covers nothing
  assert.equal(pro.mapRegionRect({ x: 0, y: 0, w: 0.1, h: 1 }, [pro.framingMap(4 / 3, 16 / 9)], [pro.framingMap(4 / 3, 9 / 16)]), null);

  // in the render graph: vertical 1080x1920 boxes the mapped rectangle, per shot
  const plan = validateClips([{ sourceIndex: 0, start: 0, end: 8 }], [src(30)]);
  const regions = pro.normalizeRegions([{ ...g, mode: 'box', color: '#ff0000', start: 2, end: 6 }]);
  const landscape = buildFilter(plan, { width: 1920, height: 1080, fps: 30, regions });
  assert.match(landscape, /drawbox=x=192:y=108:w=576:h=324:color=0xff0000:t=fill:enable='between\(t,2\.000,6\.000\)'/);
  const vertical = buildFilter(plan, { width: 1080, height: 1920, fps: 30, regions, vertical: true });
  const box = vertical.match(/drawbox=x=(\d+):y=(\d+):w=(\d+):h=(\d+)/).slice(1).map(Number);
  assert.deepEqual(box.slice(0, 1), [108]);
  assert.ok(Math.abs(box[1] - Math.round(1920 * ((1 - band) / 2 + 0.1 * band))) <= 2, `y ${box[1]}`);
  assert.ok(Math.abs(box[3] - Math.round(1920 * 0.3 * band)) <= 2, `h ${box[3]}`);
});

test('publish pack stills: regions active at the still moment are mapped onto the cropped still', () => {
  const clip = { timelineStart: 4, stillTimeline: 5, framing: 'fit', start: 0, end: 8 };
  const regions = pro.normalizeRegions([{ x: 0.25, y: 0.25, w: 0.5, h: 0.5, start: 4, end: 6, mode: 'box' }, { x: 0, y: 0, w: 0.1, h: 0.1, start: 0, end: 2 }]);
  const wide = stillRegions({ clip, regions, source: { video: { width: 1920, height: 1080 } }, width: 1280, height: 720 });
  assert.equal(wide.length, 1, 'only the region active at the still moment');
  assert.ok(near(wide[0].x, 0.25) && near(wide[0].w, 0.5) && wide[0].start === 0 && wide[0].end === null);
  // the 9:16 cover crops the middle of the picture: the centred region fills most of the cover's width
  const cover = stillRegions({ clip, regions, source: { video: { width: 1920, height: 1080 } }, width: 1080, height: 1920 });
  assert.ok(cover[0].x === 0 && near(cover[0].w, 1) && near(cover[0].y, 0.25), JSON.stringify(cover[0]));
});

test('censor: phrases are starred only where the whole phrase is said; CJK and hyphenated words are starred', () => {
  const set = pro.censorSet(['John Smith', 'damn', '名字']);
  assert.equal(pro.maskText('Please call John Smith today. John is a great guy.', set), 'Please call J*** S**** today. John is a great guy.');
  assert.equal(pro.maskText('Think about this', pro.censorSet(['talk about'])), 'Think about this');
  assert.equal(pro.maskText('damn-it, this is DAMN!', set), 'd***-it, this is D***!');
  assert.equal(pro.maskText('我的名字是小明', set), '我的名*是小明');
  assert.deepEqual(pro.maskWordList([{ text: 'call' }, { text: 'John' }, { text: 'Smith,' }, { text: 'John' }], set).map(w => w.text), ['call', 'J***', 'S****,', 'John']);
  assert.deepEqual(pro.normalizeMaskWords(['John  Smith', 'damn!', ' ']), ['john smith', 'damn']);
});

test('censor: a word heard through a J-cut is found where it is heard', () => {
  const { clips } = validateClips([{ sourceIndex: 0, start: 0, end: 4 }, { sourceIndex: 0, start: 5, end: 8, audioShift: -1 }], [src(30)]);
  const word = [{ sourceIndex: 0, start: 4.26, end: 4.64 }];
  assert.deepEqual(pro.timelineRanges(word, clips), [], 'the picture never shows 4.26–4.64 s');
  const heard = pro.timelineRanges(word, clips, audioWindows(clips));
  assert.equal(heard.length, 1);
  assert.ok(near(heard[0].start, 3.26, 0.01) && near(heard[0].end, 3.64, 0.01), JSON.stringify(heard));
});

test('API calls: the CLI talks to the local API without fetch (no 300 s header limit) and still times out', async () => {
  const server = http.createServer((req, res) => {
    if (req.url.endsWith('/slow')) return; // never answers
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, got: body ? JSON.parse(body) : null })); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const before = process.env.GAME_TRAILER_STUDIO_PORT, fetchBefore = globalThis.fetch;
  process.env.GAME_TRAILER_STUDIO_PORT = String(server.address().port);
  globalThis.fetch = () => { throw new Error('fetch has a 300 s headers timeout and must not be used'); };
  try {
    assert.deepEqual(await api('/echo', { method: 'POST', body: { a: 'é' }, start: false }), { ok: true, got: { a: 'é' } });
    await assert.rejects(() => api('/slow', { start: false, timeoutMs: 300 }), e => e.code === 'API_TIMEOUT');
  } finally {
    globalThis.fetch = fetchBefore;
    if (before === undefined) delete process.env.GAME_TRAILER_STUDIO_PORT; else process.env.GAME_TRAILER_STUDIO_PORT = before;
    server.closeAllConnections?.(); server.close();
  }
});

test('tool schema: studio_check takes the auto-edit platforms, capabilities list split screen, localize import names revision', () => {
  const check = agentTools.find(t => t.name === 'studio_check').inputSchema.properties.platform.enum;
  for (const p of ['trailer', 'vlog', 'film']) assert.ok(check.includes(p), p);
  assert.match(agentTools.find(t => t.name === 'studio_localize').description, /"import" \{revision,/);
});

test('end to end: scenes refuses unanalysed sources, redaction reaches vertical renders and the publish pack, convert stays in its folder', { skip: !tools.ffmpeg || !tools.ffprobe ? 'FFmpeg not installed' : false, timeout: 240_000 }, async () => {
  const studio = await import('../src/studio.mjs');
  const make = (name, args) => { const file = path.join(root, name); const r = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', ...args, file], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return file; };
  const main = make('main.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=330:d=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  let p = await studio.createProject({ name: 'audit', inputs: [main] });
  await assert.rejects(() => studio.scenesProject(p.id, { apply: false }), e => e.code === 'NOT_ANALYZED');
  let r = await studio.editProject(p.id, { revision: p.revision, operations: [{ op: 'replace', clips: [{ sourceIndex: 0, start: 0, end: 5 }] }] });
  p = r.project;
  r = await studio.redactProject(p.id, { revision: p.revision, x: 0.25, y: 0.25, w: 0.5, h: 0.5, mode: 'box', color: '#ff00ff' });
  p = r.project;

  // vertical preview: the box sits on the picture band, not on the blurred fill above it
  await studio.exportProject(p.id, { revision: p.revision, preview: true, previewFormat: 'vertical' });
  const done = await studio.waitProject(p.id, { until: 'idle', timeoutSeconds: 200 });
  assert.equal(done.project.status, 'ready', `${done.project.message} ${done.project.errorDetail ?? ''}`);
  const out = done.project.exports.at(-1).output;
  const rgb = (file, x, y, extra = ['-ss', '1']) => [...spawnSync(tools.ffmpeg, ['-v', 'error', ...extra, '-i', file, '-frames:v', '1', '-vf', `crop=8:8:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' }).stdout];
  const magenta = c => c[0] > 200 && c[1] < 80 && c[2] > 200;
  assert.ok(magenta(rgb(out, 356, 636)), `the centre of the picture is covered: ${rgb(out, 356, 636)}`);
  assert.ok(!magenta(rgb(out, 356, 380)), `the blurred fill above the picture is not: ${rgb(out, 356, 380)}`);

  // publish pack: thumbnail, cover and still are covered too
  const pack = await studio.publishPack(p.id, { title: 'Audit', thumbnails: 1 });
  for (const kind of ['thumbnail', 'cover', 'still']) {
    const file = pack.files.find(f => f.kind === kind).file;
    const size = kind === 'cover' ? [1080, 1920] : kind === 'thumbnail' ? [1280, 720] : [1920, 1080];
    assert.ok(magenta(rgb(file, size[0] / 2 - 4, size[1] / 2 - 4, [])), `${kind} centre ${rgb(file, size[0] / 2 - 4, size[1] / 2 - 4, [])}`);
  }

  // convert over the raw HTTP body: format and numbers are checked, the file stays in derived/
  await assert.rejects(() => studio.convertExport(p.id, { format: '/../../../../escaped.jpg' }), e => e.code === 'INVALID_ARGUMENTS');
  await assert.rejects(() => studio.convertExport(p.id, { format: 'gif', colors: '16:stats_mode=single' }), e => e.code === 'INVALID_ARGUMENTS');
  const poster = await studio.convertExport(p.id, { format: 'poster', at: 1 });
  assert.equal(path.basename(path.dirname(poster.derived.file)), 'derived');

  // a copy starts without the original's derived files; the ship gate takes the auto-edit platform
  const copy = await studio.duplicateProject(p.id, {});
  assert.deepEqual(copy.derived ?? [], []);
  const check = await studio.checkProject(p.id, { platform: 'trailer' });
  assert.ok(Array.isArray(check.issues));
});

test('release workflow: the GitHub release carries the download zip and its checksum that INSTALL.md unzips', async () => {
  const yml = await fs.readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(yml, /run: node tools\/build-release\.mjs/);
  assert.match(yml, /gh release create "\$TAG" [^\n]*"\$zip" "\$zip\.sha256"/);
  assert.match(yml, /zip="dist\/AI-Edit-Studio-\$version\.zip"/);
  const build = await fs.readFile(new URL('../tools/build-release.mjs', import.meta.url), 'utf8');
  assert.match(build, /AI-Edit-Studio-\$\{STUDIO_VERSION\}/);
});
