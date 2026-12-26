// studio_import_timeline: timelines of other editors, and real round trips of our own exports.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aes-import-')));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { parseTimeline, buildFromTimeline, parseXml, pathOfUrl, mediaKey, framesOfTimecode } = await import('../src/timeline-import.mjs');
const { exportTimeline, dropFrameTimecode } = await import('../src/longform.mjs');
const { layout, coreClips, totalDuration } = await import('../public/edit-ops.js');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';

const src = (name, duration = 60, fps = 30) => ({ name, file: `/media/${name}`, duration, hasAudio: true, video: { width: 1920, height: 1080, fps } });
const finder = sources => ({ sourceOf: m => { const i = sources.findIndex(s => s.file === m.file || s.name === m.name); return i < 0 ? null : { index: i, duration: sources[i].duration }; },
  repeat: (i, fits) => { for (let k = 0; k < sources.length; k++) if (k !== i && sources[k].file === sources[i].file && fits(k)) return k; sources.push({ ...sources[i] }); return sources.length - 1; } });
const back = (exported, sources, opts) => buildFromTimeline(parseTimeline(exported.content, opts), finder([...sources]));
const cuts = clips => layout(clips).map(r => [r.sourceIndex, r.visibleStart, r.visibleEnd, r.start + (r.visibleStart - r.timelineStart) * (r.speed || 1), r.speed || 1]);
/** Same footage at the same moment, within `frames` frames. */
function sameCut(a, b, fps, frames = 1.01) {
  const x = cuts(a), y = cuts(b); assert.equal(y.length, x.length, 'number of shots');
  x.forEach((r, i) => r.forEach((v, k) => assert.ok(Math.abs(v - y[i][k]) <= (k === 0 ? 0 : k === 4 ? 0.03 : frames / fps + 0.002), `shot ${i + 1}, field ${k}: ${v} → ${y[i][k]}`)));
}
const EDIT = [
  { id: 'a', sourceIndex: 0, start: 2, end: 5.5, label: 'Open "wide" & <close>' },
  { id: 'b', sourceIndex: 1, start: 10.2, end: 16.2, speed: 1.5, gain: 0.5, transition: 'fade', transitionSeconds: 0.8 },
  { id: 'c', sourceIndex: 0, start: 20, end: 22, speed: 0.5 },
  { id: 'd', sourceIndex: 1, start: 30.033, end: 33.4, gain: 0, transition: 'fadeblack', transitionSeconds: 0.5, framing: 'fill', zoom: 1.2, saturation: 1.1 },
];
const OPTIONS = { markers: [{ time: 1, label: 'Hook', color: 'red' }, { time: 6, label: 'Turn', color: 'yellow' }], overlays: [{ sourceIndex: 1, start: 40, end: 42, at: 1.5, mode: 'full', position: 'top-right', size: 0.32, gain: 0, fade: 0 }, { sourceIndex: 1, start: 50, end: 51.5, at: 2.5, mode: 'pip', position: 'top-left', size: 0.3, gain: 0.5, fade: 0.2 }] };

test('round trip: OTIO comes back exactly; FCPXML and EDL to the frame, at every rate', () => {
  for (const fps of [23.976, 24, 25, 29.97, 30, 50, 59.94, 60]) {
    const sources = [src('a.mp4', 60, fps), src('b c.mov', 60, fps)];
    const otio = back(exportTimeline({ format: 'otio', clips: EDIT, sources, options: OPTIONS, name: 'Round & back', fps }), sources);
    assert.deepEqual(otio.clips, coreClips(EDIT), `otio ${fps}`); assert.deepEqual(otio.overlays, OPTIONS.overlays);
    assert.deepEqual(otio.skipped, []); assert.deepEqual(otio.changed, []);
    const fcp = back(exportTimeline({ format: 'fcpxml', clips: EDIT, sources, options: OPTIONS, fps }), sources);
    sameCut(EDIT, fcp.clips, fps); assert.equal(fcp.clips[3].gain, 0); assert.ok(Math.abs(fcp.clips[1].gain - 0.5) < 0.01);
    assert.equal(fcp.clips[1].transition, 'fade'); assert.ok(Math.abs(fcp.clips[1].transitionSeconds - 0.8) < 2.1 / fps); assert.equal(fcp.clips[3].transition, 'fadeblack', 'the kind of transition survives in its name');
    assert.equal(fcp.overlays.length, 2); assert.ok(Math.abs(fcp.overlays[0].at - 1.5) < 1.1 / fps && Math.abs(fcp.overlays[0].start - 40) < 1.1 / fps);
    assert.deepEqual(fcp.markers.map(m => m.label), ['Hook', 'Turn']); assert.ok(Math.abs(fcp.markers[1].time - 6) < 1.6 / fps);
    const edl = back(exportTimeline({ format: 'edl', clips: EDIT, sources, options: {}, fps }), sources, { fps });
    sameCut(EDIT, edl.clips, fps, 1.6); // the transitions are cuts, at the same moments
    assert.ok(Math.abs(totalDuration(edl.clips) - totalDuration(EDIT)) < 2.1 / fps, 'and the same length');
  }
});

test('a second round trip changes nothing: no drift however often an edit goes back and forth', () => {
  const sources = [src('a.mp4', 600, 29.97)], clips = Array.from({ length: 120 }, (_, i) => ({ id: `s${i}`, sourceIndex: 0, start: Math.round((i * 4.321 + 0.017) * 1000) / 1000, end: Math.round((i * 4.321 + 0.017 + 1.234 + (i % 7) * 0.111) * 1000) / 1000 }));
  for (const format of ['fcpxml', 'otio']) {
    let now = clips;
    const once = back(exportTimeline({ format, clips: now, sources, fps: 29.97 }), sources).clips; now = once;
    for (let k = 0; k < 4; k++) now = back(exportTimeline({ format, clips: now, sources, fps: 29.97 }), sources).clips;
    assert.ok(Math.abs(totalDuration(now) - totalDuration(clips)) < 0.04, `${format}: ${totalDuration(now) - totalDuration(clips)}`);
    sameCut(clips, now, 29.97, 1.6);
  }
});

test('a trim made in the other editor wins over our stored cut points; the look of the shot stays', () => {
  const sources = [src('a.mp4'), src('b.mp4')], doc = JSON.parse(exportTimeline({ format: 'otio', clips: EDIT.map(({ transition, transitionSeconds, ...c }) => c), sources, fps: 30 }).content);
  const last = doc.tracks.children[0].children[3]; last.source_range.start_time.value += 30; last.source_range.duration.value -= 30;
  const made = back({ content: JSON.stringify(doc) }, sources);
  assert.ok(Math.abs(made.clips[3].start - 31.033) < 0.04); assert.ok(Math.abs(made.clips[3].end - 33.4) < 0.04);
  assert.equal(made.clips[3].zoom, 1.2); assert.equal(made.clips[3].id, 'd'); assert.deepEqual(made.clips[0], coreClips(EDIT)[0]);
});

const FCPXML = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE fcpxml>
<fcpxml version="1.11"><resources>
<format id="r1" name="FFVideoFormat1080p25" frameDuration="100/2500s" width="1920" height="1080"/>
<asset id="r2" name="Drone" start="36000s" duration="60s" hasVideo="1" hasAudio="1" format="r1"><media-rep kind="original-media" src="file:///media/Drone%20%231.mov"/></asset>
<asset id="r3" name="Talk" start="0s" duration="120s" hasVideo="1" hasAudio="1" format="r1"><media-rep kind="original-media" src="file:///media/talk.mov"/></asset>
<asset id="r4" name="Song" start="0s" duration="200s" hasAudio="1"><media-rep kind="original-media" src="file:///media/song.wav"/></asset>
<effect id="r5" name="Basic Title" uid=".../Titles.localized/Basic Title.moti"/></resources>
<library><event name="E"><project name="Film"><sequence format="r1" duration="26s" tcStart="3600s"><spine>
<asset-clip ref="r2" offset="3600s" name="Drone" start="36010s" duration="4s"><asset-clip ref="r4" lane="-1" offset="36010s" name="Song" duration="20s" audioRole="music.music-1"><adjust-volume amount="-6dB"/></asset-clip><marker start="36011s" duration="100/2500s" value="Look here"/></asset-clip>
<transition name="Cross Dissolve" offset="360350/100s" duration="1s"/>
<clip name="Talk" offset="3604s" start="20s" duration="6s"><video ref="r3" offset="0s" start="0s" duration="120s"/><title ref="r5" lane="1" offset="22s" name="Name - Basic Title" duration="3s"><text><text-style ref="ts1">Alex</text-style><text-style ref="ts1"> · Pilot</text-style></text></title><asset-clip ref="r2" lane="2" offset="24s" start="36030s" duration="2s" name="B-roll"/></clip>
<gap name="Gap" offset="3610s" duration="2s" start="3600s"/>
<asset-clip ref="r3" offset="3612s" start="20s" duration="4s" name="Fast"><timeMap><timept time="0s" value="0s" interp="linear"/><timept time="60s" value="120s" interp="linear"/></timeMap></asset-clip>
<ref-clip ref="r9" offset="3616s" name="Compound" duration="5s"/>
<asset-clip ref="r3" offset="3621s" start="21s" duration="3s" name="Again"/>
<asset-clip ref="r3" offset="3624s" start="100s" duration="8/25s" name="Flash"/>
<asset-clip ref="r3" offset="90608/25s" start="90s" duration="2s" name="End"/>
</spine></sequence></project></event></library></fcpxml>`;
test('Final Cut XML: timecode starts, wrapped clips, layers, titles, music, gaps, repeats and flashes', () => {
  const sources = [src('Drone #1.mov', 60, 25), src('talk.mov', 120, 25)], t = parseTimeline(FCPXML), made = buildFromTimeline(t, finder(sources));
  assert.equal(t.format, 'fcpxml'); assert.equal(t.fps, 25); assert.equal(t.name, 'Film');
  const [a, b, fast, again, flash, end] = made.clips;
  assert.ok(Math.abs(a.start - 10) < 0.01 && Math.abs(a.end - 14.5) < 0.01, 'the asset starts at 10:00:00:00; half of the dissolve extends the shot');
  assert.ok(Math.abs(b.start - 19.5) < 0.01 && Math.abs(b.end - 26) < 0.01); assert.equal(b.transition, 'fade'); assert.ok(Math.abs(b.transitionSeconds - 1) < 0.01);
  assert.equal(fast.speed, 2); assert.ok(Math.abs(fast.start - 40) < 0.01 && Math.abs(fast.end - 48) < 0.01);
  assert.equal(again.sourceIndex, 2, 'footage used twice gets its own entry of the same file'); assert.equal(sources[2].file, '/media/talk.mov');
  assert.ok(Math.abs(flash.end - flash.start - 0.5) < 0.002 && Math.abs((end.end - end.start) - (2 - 0.18)) < 0.002, 'the flash borrowed 0.18 s from the next shot');
  assert.equal(made.overlays.length, 1); assert.ok(Math.abs(made.overlays[0].start - 30) < 0.01 && Math.abs(made.overlays[0].at - 8) < 0.05);
  assert.deepEqual(made.texts.map(x => x.text), ['Alex · Pilot']); assert.ok(Math.abs(made.texts[0].start - 6) < 0.05 && Math.abs(made.texts[0].end - 9) < 0.05);
  assert.deepEqual(made.markers.map(m => [m.label, Math.round(m.time * 10) / 10]), [['Look here', 1]]);
  assert.equal(t.audio.length, 1); assert.equal(t.audio[0].role, 'music'); assert.ok(Math.abs(t.audio[0].gain - 0.501) < 0.01);
  assert.ok(made.changed.some(x => /gap of 2/.test(x))); assert.ok(made.changed.some(x => /Compound/.test(x))); assert.ok(made.changed.some(x => /Flash/.test(x)));
});

const XMEML = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE xmeml>
<xmeml version="4"><sequence id="sequence-1"><name>Cut v3</name><duration>420</duration><rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate><media><video>
<track><clipitem id="c1"><name>one.mp4</name><enabled>TRUE</enabled><duration>3000</duration><rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate><start>0</start><end>-1</end><in>60</in><out>165</out><file id="f1"><name>one.mp4</name><pathurl>file://localhost/C%3a/Footage/one.mp4</pathurl><media><video/><audio/></media></file></clipitem>
<transitionitem><start>75</start><end>105</end><alignment>center</alignment><effect><name>Cross Dissolve</name></effect></transitionitem>
<clipitem id="c2"><name>two.mp4</name><rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate><start>-1</start><end>240</end><in>300</in><out>465</out><file id="f2"><name>two.mp4</name><pathurl>file://localhost/C%3a/Footage/two.mp4</pathurl><media><video/></media></file></clipitem>
<clipitem id="c3"><name>one.mp4</name><rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate><start>240</start><end>330</end><in>900</in><out>1080</out><file id="f1"/><filter><effect><name>Time Remap</name><effectid>timeremap</effectid><parameter><parameterid>variablespeed</parameterid><value>0</value></parameter><parameter><parameterid>speed</parameterid><value>200</value></parameter><parameter><parameterid>reverse</parameterid><value>FALSE</value></parameter></effect></filter></clipitem>
<clipitem id="c4"><name>off.mp4</name><enabled>FALSE</enabled><start>330</start><end>360</end><in>0</in><out>30</out><file id="f1"/></clipitem>
<clipitem id="c5"><name>two.mp4</name><rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate><start>360</start><end>420</end><in>30</in><out>90</out><file id="f2"/></clipitem></track>
<track><clipitem id="c6"><name>broll.mp4</name><start>120</start><end>180</end><in>15</in><out>75</out><file id="f3"><name>broll.mp4</name><pathurl>file://localhost/C%3a/Footage/broll.mp4</pathurl></file></clipitem></track>
</video><audio><track><clipitem id="a1"><name>one.mp4</name><start>0</start><end>90</end><in>60</in><out>150</out><file id="f1"/></clipitem></track><track><clipitem id="a2"><name>song.wav</name><start>0</start><end>420</end><in>300</in><out>720</out><file id="f4"><name>song.wav</name><pathurl>file://localhost/C%3a/Footage/song.wav</pathurl><media><audio/></media></file></clipitem></track></audio></media>
<marker><name>Beat</name><in>240</in><out>-1</out></marker></sequence></xmeml>`;
test('Premiere / Resolve XML: edges under a transition, time remap, disabled clips, layers, music and markers', () => {
  assert.equal(mediaKey({ file: 'D:\\My Clips\\One.mp4' }), mediaKey({ file: pathOfUrl('file:///d:/My%20Clips/One.mp4') })); assert.notEqual(mediaKey({ file: '/a/One.mp4' }), mediaKey({ file: '/a/one.mp4' }));
  assert.equal(pathOfUrl('file://localhost/C%3a/Footage/one.mp4'), 'C:/Footage/one.mp4'); assert.equal(pathOfUrl('file:///C:/a%20b.mov'), 'C:/a b.mov'); assert.equal(pathOfUrl('/plain/100%.mov'), '/plain/100%.mov');
  const t = parseTimeline(XMEML), f = 1001 / 30000, made = buildFromTimeline(t, finder([src('one.mp4'), src('two.mp4'), src('broll.mp4')]));
  assert.equal(t.format, 'xml'); const [a, b, c, d] = made.clips, near = (x, y) => assert.ok(Math.abs(x - y) < 0.01, `${x} ≠ ${y}`);
  near(a.start, 60 * f); near(a.end, 165 * f); near(b.start, 300 * f); near(b.end, 465 * f); near(b.transitionSeconds, 30 * f);
  near(layout(made.clips)[1].visibleStart, 90 * f); near(c.start, 900 * f); near(c.end, 1080 * f); assert.equal(c.speed, 2);
  near(layout(made.clips)[3].timelineStart, 330 * f); near(d.start, 30 * f);
  assert.ok(made.skipped.some(x => /disabled/.test(x))); assert.equal(made.overlays.length, 1); near(made.overlays[0].at, 120 * f);
  assert.deepEqual(t.audio.map(x => x.media.name), ['song.wav'], 'the sound of the clips themselves is not a second track'); near(made.markers[0].time, 240 * f);
});

test('EDL: one-hour start, drop frame, dissolve events, M2 speeds, black and clip names', () => {
  for (const f of [0, 17, 1799, 1800, 17982, 107892]) assert.equal(framesOfTimecode(dropFrameTimecode(f, 30), 30), f);
  const text = 'TITLE: REEL\nFCM: NON-DROP FRAME\n\n001  AX       V     C        00:00:10:00 00:00:14:00 01:00:00:00 01:00:04:00\n* FROM CLIP NAME: a.mp4\n002  AX       V     C        00:00:14:00 00:00:14:00 01:00:04:00 01:00:04:00\n002  AX       V     D    024 00:00:20:00 00:00:26:00 01:00:04:00 01:00:10:00\n* FROM CLIP NAME: b.mp4\n003  BL       V     C        00:00:00:00 00:00:01:00 01:00:10:00 01:00:11:00\n004  AX       V     C        00:00:40:00 00:00:44:00 01:00:11:00 01:00:13:00\nM2   AX             050.0    00:00:40:00\n* FROM CLIP NAME: a.mp4\n* MARKER 01:00:05:00: here\n';
  const t = parseTimeline(text, { fps: 25 }), made = buildFromTimeline(t, finder([src('a.mp4', 60, 25), src('b.mp4', 60, 25)]));
  assert.equal(made.clips.length, 3); assert.equal(made.clips[1].transition, 'fade'); assert.equal(made.clips[2].speed, 2); assert.ok(Math.abs(made.clips[2].end - 44) < 0.01);
  assert.ok(made.changed.some(x => /gap of 1/.test(x))); assert.ok(Math.abs(made.markers[0].time - 5) < 0.05);
  assert.ok(parseTimeline(text).notes.some(n => /frame rate/.test(n)));
  // the form OpenTimelineIO writes: M2 and FROM name the outgoing shot of a dissolve, TO the incoming one
  const otioStyle = 'TITLE: T\n\n001  AX V C 00:00:04:00 00:00:05:00 00:00:02:00 00:00:03:15\nM2   a.mp4\t45.0\t00:00:04:00\n* FROM CLIP NAME:  a\n* FROM CLIP: file:///media/a.mp4\n002  AX V C 00:00:05:00 00:00:05:00 00:00:03:15 00:00:03:15\n002  BX V D 016 00:00:02:00 00:00:05:00 00:00:03:15 00:00:06:15\nM2   a.mp4\t45.0\t00:00:04:00\n* FROM CLIP NAME:  a\n* FROM CLIP: file:///media/a.mp4\n* TO CLIP NAME:  b\n* TO CLIP: file:///media/b.mp4\n';
  const o = parseTimeline(otioStyle, { fps: 30 });
  assert.deepEqual(o.clips.filter(c => !c.gap).map(c => [c.media.file, c.speed]), [['/media/a.mp4', 1.5], ['/media/b.mp4', 1]]);
});

test('broken, hostile and foreign files are refused with a reason', () => {
  assert.throws(() => parseTimeline('hello'), { code: 'UNSUPPORTED_TIMELINE' });
  assert.throws(() => parseTimeline('{"OTIO_SCHEMA":"Clip.2"}'), /no timeline/);
  assert.throws(() => parseTimeline('{ nope'), /not valid JSON/);
  assert.throws(() => parseXml('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>'), /entities/);
  assert.throws(() => parseXml('<a><b></a>'), /closes <a> where <b>/); assert.throws(() => parseXml('<a><b>'), /cut off/);
  assert.throws(() => parseXml('<a>'.repeat(300)), /too deeply/);
  assert.equal(parseXml('<a t="1 &amp; 2">x &lt; &#233;<![CDATA[<raw>]]></a>').children[0].text, 'x < é<raw>');
  assert.throws(() => parseTimeline(FCPXML, { sequence: 'Other' }), /No project named "Other".*Film/);
  assert.throws(() => buildFromTimeline(parseTimeline(FCPXML), { sourceOf: () => null }), { code: 'NOTHING_TO_IMPORT' });
});

const make = async (name, seconds) => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); const r = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=320x180:r=25:d=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]); assert.equal(r.status, 0, String(r.stderr)); return file; };
test('in the studio: export, delete nothing, import, render — the same frames; media that moved is found; missing media is named', { skip }, async () => {
  const a = await make('media/day 1/a & b #1.mp4', 20), b = await make('media/b.mp4', 12);
  const p = await studio.createProject({ name: 'Trip', inputs: [a, b], options: { title: 'Hi', fadeIn: 0, look: 'cinema', texts: [{ start: 0.5, end: 2, text: 'DAY 1', style: 'big' }], captions: [{ sourceIndex: 1, start: 2, end: 4, text: 'words' }] } });
  const saved = await studio.saveProject(p.id, { revision: 1, clips: [{ id: 'x1', sourceIndex: 0, start: 1, end: 4, locked: true }, { id: 'x2', sourceIndex: 1, start: 1, end: 7, speed: 2, transition: 'fade', transitionSeconds: 0.4 }, { id: 'x3', sourceIndex: 0, start: 10, end: 12.5 }] });
  const exported = {};
  for (const format of ['otio', 'fcpxml', 'edl']) exported[format] = await studio.exportTimelineProject(p.id, { format });
  const copy = await studio.importTimeline({ file: exported.otio.file, name: 'Back' });
  assert.equal(copy.import.exact, true); assert.deepEqual(copy.import.skipped, []); assert.equal(copy.project.name, 'Back');
  assert.deepEqual(coreClips(copy.project.plan.clips), coreClips(saved.plan.clips));
  for (const k of ['title', 'look', 'texts', 'captions', 'fadeIn', 'loudnessTarget']) assert.deepEqual(copy.project.options[k], saved.options[k], k);
  const shot = async (id, revision) => { await studio.exportProject(id, { revision, preview: true }); const done = (await studio.waitProject(id, { timeoutSeconds: 120 })).project; assert.equal(done.status, 'ready', done.message); return String(spawnSync(tools.ffmpeg, ['-v', 'error', '-i', done.exports.at(-1).output, '-map', '0:v', '-f', 'md5', '-']).stdout); };
  assert.equal(await shot(copy.project.id, copy.project.revision), await shot(p.id, saved.revision), 'both projects render the same picture');
  for (const format of ['fcpxml', 'edl']) {
    const made = await studio.importTimeline({ file: exported[format].file, mediaFolder: path.join(root, 'media'), ...(format === 'edl' ? { fps: 25 } : {}) });
    assert.equal(made.project.plan.clips.length, 3, format); assert.ok(Math.abs(made.project.plan.actualDuration - saved.plan.actualDuration) < 0.09, `${format} ${made.project.plan.actualDuration}`);
  }
  // back into the same project: a new revision that can be undone
  const doc = JSON.parse(await fs.readFile(exported.otio.file, 'utf8')); doc.tracks.children[0].children.pop();
  const trimmed = path.join(root, 'trimmed.otio'); await fs.writeFile(trimmed, JSON.stringify(doc));
  await assert.rejects(studio.importTimeline({ file: trimmed, projectId: p.id }), /revision is required/);
  await assert.rejects(studio.importTimeline({ file: trimmed, projectId: p.id, revision: 99 }), { code: 'REVISION_CONFLICT' });
  const into = await studio.importTimeline({ file: trimmed, projectId: p.id, revision: saved.revision });
  assert.equal(into.project.plan.clips.length, 2); assert.equal(into.project.revision, saved.revision + 1); assert.equal(into.project.sources.length, 2);
  assert.equal((await studio.restoreRevision(p.id, { revision: into.project.revision, toRevision: saved.revision })).plan.clips.length, 3);
  // the disk letter or folder changed
  const moved = path.join(root, 'moved.fcpxml'), text = (await fs.readFile(exported.fcpxml.file, 'utf8')).replaceAll(pathToFileURL(path.join(root, 'media')).href, 'file:///Volumes/OLD');
  assert.ok(text.includes('/Volumes/OLD/')); await fs.writeFile(moved, text);
  const dry = await studio.importTimeline({ file: moved, dryRun: true }); // found next to the file (in media/)
  assert.equal(dry.import.relinked.length, 2); assert.equal(dry.import.shots, 3);
  const lost = path.join(root, 'elsewhere', 'moved.fcpxml'); await fs.mkdir(path.dirname(lost)); await fs.writeFile(lost, text.replace('b.mp4"/>', 'gone.mp4"/>'));
  await assert.rejects(studio.importTimeline({ file: lost, mediaFolder: path.join(root, 'media') }), e => e.code === 'MEDIA_MISSING' && /gone\.mp4/.test(e.message));
  const part = await studio.importTimeline({ file: lost, mediaFolder: path.join(root, 'media'), allowMissing: true });
  assert.equal(part.import.shots, 2); assert.ok(part.import.skipped.some(x => /gone\.mp4/.test(x)));
  await assert.rejects(studio.importTimeline({ file: 'relative.otio' }), { code: 'LOCAL_FILE_REQUIRED' });
  await assert.rejects(studio.importTimeline({ file: a }), { code: 'INVALID_MEDIA' });
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
