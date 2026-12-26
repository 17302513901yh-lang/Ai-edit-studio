// Timelines from other editors: OpenTimelineIO (.otio), Final Cut Pro XML (.fcpxml), Premiere / Resolve XML
// (FCP 7 "xmeml", .xml) and CMX3600 EDL (.edl). Parsing and conversion are pure: text in, a neutral timeline
// out, then clips for this engine. Everything the engine cannot take over is named in the report, never dropped
// in silence. Files are data: no entities, no includes, no scripts.
import { LIMITS, newClipId, coreClip, totalDuration, layout } from '../public/edit-ops.js';

const r3 = n => Math.round(n * 1000) / 1000;
const EPS = 0.002;
export const IMPORT_FORMATS = Object.freeze(['otio', 'fcpxml', 'xml', 'edl']);
const fail = (message, code = 'INVALID_TIMELINE') => Object.assign(new Error(message), { code });

// ---------------------------------------------------------------- XML

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => (e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, parseInt(e[1].toLowerCase() === 'x' ? e.slice(2) : e.slice(1), e[1].toLowerCase() === 'x' ? 16 : 10) || 0xfffd)) : ENTITIES[e] ?? all));
/** Small strict-enough XML reader: { name, attrs, children, text }. Refuses entity declarations. */
export function parseXml(source) {
  const text = String(source).replace(/^\uFEFF/, '');
  if (/<!ENTITY/i.test(text)) throw fail('This XML declares entities; that is not accepted.');
  const root = { name: '#root', attrs: {}, children: [], text: '' }, stack = [root];
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m, at = 0;
  while ((m = token.exec(text))) {
    if (m.index !== at) throw fail(`This is not well-formed XML (near character ${at}).`);
    at = token.lastIndex;
    const top = stack.at(-1);
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length < 2 || top.name !== m[2]) throw fail(`This XML closes <${m[2]}> where <${top.name}> is open.`); stack.pop(); }
    else if (m[3]) {
      const node = { name: m[3], attrs: {}, children: [], text: '' };
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[a[1]] = decode(a[2] ?? a[3]);
      top.children.push(node);
      if (!m[5]) { stack.push(node); if (stack.length > 200) throw fail('This XML is nested too deeply.'); }
    } else if (m[6] !== undefined) top.text += decode(m[6]);
  }
  if (at !== text.length || stack.length !== 1) throw fail('This XML is cut off or not well-formed.');
  return root;
}
const kids = (node, name) => (node?.children ?? []).filter(c => c.name === name);
const kid = (node, name) => kids(node, name)[0] ?? null;
const textOf = (node, name) => kid(node, name)?.text.trim() ?? '';
function* walk(node) { for (const c of node.children) { yield c; yield* walk(c); } }

/** file:// URL or plain path → a local path; other addresses are kept as they are (and will not be found). */
export function pathOfUrl(value) {
  let v = String(value ?? '').trim();
  if (!v) return '';
  const url = v.match(/^file:\/\/(localhost|127\.0\.0\.1)?(\/.*)$/i);
  if (url) v = url[2]; else if (/^file:\/\/[^/]/i.test(v)) v = `//${v.slice(7)}`;
  if (/^file:/i.test(String(value))) { try { v = decodeURIComponent(v); } catch { /* a stray % is part of the name */ } }
  return /^\/[a-z](:|\|)\//i.test(v) ? v.slice(1).replace('|', ':') : v;
}
export const baseName = file => String(file).split(/[\\/]/).at(-1);
/** One key per file. Windows writes the same file as C:\a\b.mp4 and, in a timeline, as file:///c:/a/b.mp4. */
export const mediaKey = m => !m.file ? `name:${m.name}` : /^([a-z]:[\\/]|\\\\)/i.test(m.file) ? m.file.replaceAll('/', '\\').toLowerCase() : m.file;

// ---------------------------------------------------------------- neutral timeline
//
// { name, fps, clips: [{ media, name, at, duration, start, speed, gain, own? }], transitions: [{ at, before, after, name }],
//   layers: [{ media, name, at, duration, start, gain, own? }], texts, markers, audio: [{ media, role, at, start, gain }], notes, own? }
// `at` and `duration` are timeline seconds between the edit points; `start` is the media second shown at `at`.

const blank = (name, fps) => ({ name: String(name || 'Imported timeline').slice(0, 100), fps, clips: [], transitions: [], layers: [], texts: [], markers: [], audio: [], notes: [], own: null });

// --- OpenTimelineIO
const secondsOf = t => (t && Number(t.rate) > 0 ? Number(t.value) / Number(t.rate) : 0);
function parseOtio(text) {
  let doc; try { doc = JSON.parse(text); } catch { throw fail('This .otio file is not valid JSON.'); }
  const schema = x => String(x?.OTIO_SCHEMA ?? '').split('.')[0];
  if (schema(doc) === 'SerializableCollection') doc = (doc.children ?? []).find(c => schema(c) === 'Timeline');
  if (schema(doc) !== 'Timeline') throw fail('This .otio file holds no timeline.');
  const tracks = (doc.tracks?.children ?? []).filter(t => schema(t) === 'Track' && t.enabled !== false);
  let fps = 0;
  const lengthOf = item => {
    if (item?.source_range) return secondsOf(item.source_range.duration);
    if (schema(item) === 'Clip') return secondsOf(reference(item)?.available_range?.duration);
    if (schema(item) === 'Track') return (item.children ?? []).filter(c => schema(c) !== 'Transition').reduce((s, c) => s + lengthOf(c), 0);
    if (schema(item) === 'Stack') return Math.max(0, ...(item.children ?? []).map(lengthOf));
    return 0;
  };
  const reference = c => c.media_references?.[c.active_media_reference_key ?? 'DEFAULT_MEDIA'] ?? c.media_reference ?? null;
  const out = blank(doc.name, 30);
  out.own = doc.metadata?.aiEditStudio?.version === 1 ? doc.metadata.aiEditStudio : null;
  const video = tracks.filter(t => /^video$/i.test(t.kind ?? 'Video')), audio = tracks.filter(t => /^audio$/i.test(t.kind ?? ''));
  video.forEach((track, layer) => {
    let at = 0;
    for (const item of track.children ?? []) {
      const kind = schema(item);
      if (kind === 'Transition') { if (!layer) out.transitions.push({ at, before: secondsOf(item.in_offset), after: secondsOf(item.out_offset), name: item.metadata?.aiEditStudio?.transition ?? item.name ?? '' }); continue; }
      const duration = lengthOf(item);
      if (kind === 'Clip' && item.enabled !== false) {
        const ref = reference(item), available = secondsOf(ref?.available_range?.start_time), range = item.source_range;
        fps ||= Number(range?.start_time?.rate) || 0;
        let speed = 1;
        for (const e of item.effects ?? []) {
          if (schema(e) === 'LinearTimeWarp') speed *= Number(e.time_scalar) || 1;
          else if (schema(e) === 'FreezeFrame') { speed = 0; } else if (e?.effect_name || e?.name) out.notes.push(`"${item.name}": effect ${e.effect_name || e.name} was left behind.`);
        }
        const start = (range ? secondsOf(range.start_time) : available) - available, own = item.metadata?.aiEditStudio;
        if (schema(ref) === 'GeneratorReference') { out.notes.push(`"${item.name}" is generated by the other editor and has no media file.`); if (!layer) out.clips.push({ gap: true, at, duration }); }
        else {
          const media = { file: pathOfUrl(ref?.target_url), name: baseName(pathOfUrl(ref?.target_url)) || ref?.name || item.name };
          (layer ? out.layers : out.clips).push({ media, name: item.name ?? '', at, duration, start, speed, gain: layer ? 0 : 1, ...(own ? { own } : {}) });
        }
      } else if (kind !== 'Gap' && kind !== 'Clip') { out.notes.push(`"${item.name || kind}" is a nested sequence (${duration.toFixed(1)} s); render it in the other editor and import it as a file.`); if (!layer) out.clips.push({ gap: true, at, duration }); }
      else if (!layer) out.clips.push({ gap: true, at, duration, ...(kind === 'Clip' ? { off: true } : {}) });
      at += duration;
    }
    if (!layer) for (const m of [...(track.markers ?? []), ...(doc.tracks?.markers ?? [])]) out.markers.push({ time: secondsOf(m.marked_range?.start_time), label: m.name ?? '', color: String(m.color ?? '').toLowerCase() });
  });
  for (const track of audio) {
    let at = 0;
    for (const item of track.children ?? []) {
      if (schema(item) === 'Transition') continue;
      const duration = lengthOf(item);
      if (schema(item) === 'Clip' && item.enabled !== false) {
        const ref = reference(item), file = pathOfUrl(ref?.target_url);
        out.audio.push({ media: { file, name: baseName(file) || item.name }, role: item.metadata?.aiEditStudio?.role ?? '', at, duration, start: secondsOf(item.source_range?.start_time) - secondsOf(ref?.available_range?.start_time), gain: 1 });
      }
      at += duration;
    }
  }
  out.fps = fps || 30;
  return out;
}

// --- FCPXML
const rational = v => { const m = String(v ?? '').trim().match(/^(-?[\d.]+)(?:\/([\d.]+))?s?$/); return m ? Number(m[1]) / (m[2] ? Number(m[2]) || 1 : 1) : 0; };
const decibel = v => { const m = String(v ?? '').match(/(-?[\d.]+)\s*dB/i); if (!m) return 1; const db = Number(m[1]); return db <= -90 ? 0 : 10 ** (db / 20); };
/** Time map → { speed, from } where from(t) is the media time at clip time t; a ramp becomes its average speed. */
function timeMap(node) {
  const points = kids(node, 'timept').map(p => [rational(p.attrs.time), rational(p.attrs.value)]).sort((a, b) => a[0] - b[0]);
  if (points.length < 2 || !(points.at(-1)[0] > points[0][0])) return null;
  const slope = (points.at(-1)[1] - points[0][1]) / (points.at(-1)[0] - points[0][0]);
  const straight = points.every(([t, v]) => Math.abs(v - (points[0][1] + slope * (t - points[0][0]))) < 0.05);
  const from = t => { let i = 1; while (i < points.length - 1 && points[i][0] < t) i++; const [a, x] = points[i - 1], [b, y] = points[i]; return x + (y - x) * (t - a) / (b - a || 1); };
  return { slope, straight, from };
}
function parseFcpxml(root, wanted) {
  const doc = kid(root, 'fcpxml'), assets = new Map(), formats = new Map();
  for (const n of walk(doc)) {
    if (n.name === 'format') formats.set(n.attrs.id, n.attrs);
    if (n.name === 'asset') assets.set(n.attrs.id, { file: pathOfUrl(n.attrs.src ?? kid(n, 'media-rep')?.attrs.src), name: n.attrs.name ?? '', start: rational(n.attrs.start), hasVideo: n.attrs.hasVideo === '1', hasAudio: n.attrs.hasAudio === '1' });
  }
  const projects = [...walk(doc)].filter(n => n.name === 'project');
  const project = wanted ? projects.find(p => p.attrs.name === wanted) : projects[0];
  if (!project) throw fail(wanted ? `No project named "${wanted}" in this file. It has: ${projects.map(p => p.attrs.name).join(', ') || 'none'}.` : 'This FCPXML holds no project (timeline). In Final Cut select the project, then File ▸ Export XML.');
  const sequence = kid(project, 'sequence'), spine = kid(sequence, 'spine');
  if (!spine) throw fail('This FCPXML project has no edit.');
  const frame = rational(formats.get(sequence.attrs.format)?.frameDuration), out = blank(project.attrs.name, frame > 0 ? 1 / frame : 30);
  if (projects.length > 1 && !wanted) out.notes.push(`The file holds ${projects.length} projects; "${project.attrs.name}" was taken. Others: ${projects.slice(1, 6).map(p => p.attrs.name).join(', ')} (choose one with sequence).`);
  // A clip element with its media: { asset, start (media second at clip time `start`), speed }
  const mediaOf = (node, clipStart) => {
    let ref = node, inner = clipStart;
    if (['clip', 'sync-clip'].includes(node.name)) {
      const bed = node.name === 'sync-clip' && kid(node, 'spine') ? kid(node, 'spine') : node;
      ref = kids(bed, 'video').concat(kids(bed, 'asset-clip'), kids(bed, 'audio'), kids(bed, 'clip'))[0];
      if (!ref) return null;
      inner = clipStart - rational(ref.attrs.offset) + rational(ref.attrs.start);
      if (ref.name === 'clip') return mediaOf(ref, inner);
    }
    const asset = assets.get(ref.attrs.ref);
    if (!asset) return null;
    return { asset, start: inner - (ref.attrs.start === undefined && node.name === 'asset-clip' ? 0 : asset.start) };
  };
  const media = a => ({ file: a.file, name: baseName(a.file) || a.name });
  const read = (node, at, into) => {
    const base = rational(node.attrs.start), duration = rational(node.attrs.duration), name = node.attrs.name ?? '';
    const map = kid(node, 'timeMap') ? timeMap(kid(node, 'timeMap')) : null;
    const from = map ? map.from(base) : base, found = ['asset-clip', 'clip', 'video', 'sync-clip'].includes(node.name) ? mediaOf(node, from) : null;
    const volume = kid(node, 'adjust-volume')?.attrs.amount, gain = volume === undefined ? 1 : decibel(volume);
    if (!found || !found.asset.hasVideo && into === 'clips') {
      if (node.name !== 'title') out.notes.push(`"${name || node.name}" (${node.name}, ${duration.toFixed(1)} s) has no plain media file here; render it in the other editor and import it as a file.`);
      if (into === 'clips') out.clips.push({ gap: true, at, duration });
    } else {
      if (map && !map.straight) out.notes.push(`"${name}" has a speed ramp; it was taken over at its average speed.`);
      out[into].push({ media: media(found.asset), name, at, duration, start: Math.max(0, found.start), speed: map ? map.slope : 1, gain: into === 'layers' && !found.asset.hasAudio ? 0 : gain });
    }
    for (const c of node.children) {
      if (c.name === 'marker' || c.name === 'chapter-marker') { const t = at + rational(c.attrs.start) - base; if (t > at - EPS && t < at + duration + EPS) out.markers.push({ time: Math.max(0, t), label: c.attrs.value ?? '' }); continue; }
      if (c.attrs.lane === undefined || c.attrs.enabled === '0') continue;
      const t = at + rational(c.attrs.offset) - base, length = rational(c.attrs.duration);
      if (c.name === 'title') { const words = [...walk(c)].filter(n => n.name === 'text-style' && n.text.trim()).map(n => n.text).join('') || c.attrs.name || ''; out.texts.push({ start: t, end: t + length, text: words.replace(/\s+/g, ' ').trim() }); continue; }
      if (c.name === 'spine') { let u = t; for (const d of c.children) { if (d.name !== 'gap' && d.name !== 'transition') connect(d, u); if (d.name !== 'transition') u += rational(d.attrs.duration); } continue; }
      connect(c, t);
    }
  };
  const connect = (node, at) => {
    const asset = assets.get(node.attrs.ref) ?? assets.get(kid(node, 'video')?.attrs.ref ?? kid(node, 'audio')?.attrs.ref);
    if (asset && !asset.hasVideo) {
      const volume = kid(node, 'adjust-volume')?.attrs.amount;
      out.audio.push({ media: media(asset), role: /music/i.test(node.attrs.audioRole ?? node.attrs.role ?? '') ? 'music' : /dialogue|voice/i.test(node.attrs.audioRole ?? node.attrs.role ?? '') ? 'narration' : '', at, duration: rational(node.attrs.duration), start: node.attrs.start === undefined ? 0 : rational(node.attrs.start) - asset.start, gain: volume === undefined ? 1 : decibel(volume) });
    } else read(node, at, 'layers');
  };
  let cursor = 0;
  for (const node of spine.children) {
    if (node.name === 'transition') { const d = rational(node.attrs.duration), o = node.attrs.offset === undefined ? cursor - d / 2 : rational(node.attrs.offset) - rational(sequence.attrs.tcStart); out.transitions.push({ at: cursor, before: Math.max(0, cursor - o), after: Math.max(0, o + d - cursor), name: node.attrs.name ?? '' }); continue; }
    if (!['asset-clip', 'clip', 'video', 'gap', 'ref-clip', 'mc-clip', 'sync-clip', 'title', 'audition'].includes(node.name)) continue;
    const item = node.name === 'audition' ? node.children[0] : node; if (!item) continue;
    const at = cursor, duration = rational(item.attrs.duration);
    if (item.name === 'gap' || item.attrs.enabled === '0') { out.clips.push({ gap: true, at, duration, ...(item.name === 'gap' ? {} : { off: true }) }); if (item.name === 'gap') read({ ...item, name: 'gap-content', attrs: { ...item.attrs, name: '' } }, at, 'none'); }
    else read(item, at, 'clips');
    cursor += duration;
  }
  return out;
}

// --- FCP 7 XML (Premiere "Final Cut Pro XML", Resolve "FCP 7 XML")
function parseXmeml(root, wanted) {
  const doc = kid(root, 'xmeml'), sequences = [...walk(doc)].filter(n => n.name === 'sequence' && kid(n, 'media'));
  const sequence = wanted ? sequences.find(s => textOf(s, 'name') === wanted) : sequences[0];
  if (!sequence) throw fail(wanted ? `No sequence named "${wanted}". It has: ${sequences.map(s => textOf(s, 'name')).join(', ') || 'none'}.` : 'This XML holds no sequence.');
  const rateOf = n => { const r = kid(n, 'rate'), base = Number(textOf(r, 'timebase')) || 0; return base ? (/true/i.test(textOf(r, 'ntsc')) ? base * 1000 / 1001 : base) : 0; };
  const fps = rateOf(sequence) || 30, out = blank(textOf(sequence, 'name'), fps), files = new Map();
  for (const n of walk(doc)) if (n.name === 'file' && n.attrs.id && kid(n, 'pathurl')) files.set(n.attrs.id, { file: pathOfUrl(textOf(n, 'pathurl')), name: textOf(n, 'name'), video: Boolean(kid(kid(n, 'media'), 'video')) });
  const fileOf = item => { const f = kid(item, 'file'); return f ? files.get(f.attrs.id) ?? (kid(f, 'pathurl') ? { file: pathOfUrl(textOf(f, 'pathurl')), name: textOf(f, 'name') } : null) : null; };
  const media = f => ({ file: f.file, name: baseName(f.file) || f.name });
  const tracks = kids(kid(kid(sequence, 'media'), 'video'), 'track');
  tracks.forEach((track, layer) => {
    const items = track.children.filter(c => ['clipitem', 'transitionitem', 'generatoritem'].includes(c.name));
    const cutOf = t => { const a = Number(textOf(t, 'start')), b = Number(textOf(t, 'end')), side = textOf(t, 'alignment'); return /^start/.test(side) ? a : /^end/.test(side) ? b : (a + b) / 2; };
    let cursor = 0;
    items.forEach((item, i) => {
      if (item.name === 'transitionitem') {
        const a = Number(textOf(item, 'start')), b = Number(textOf(item, 'end')), cut = cutOf(item);
        if (!layer && items[i - 1] && items[i + 1]) out.transitions.push({ at: cut / fps, before: (cut - a) / fps, after: (b - cut) / fps, name: textOf(kid(item, 'effect'), 'name') });
        return;
      }
      // -1 = the edge lies under the neighbouring transition; `in`/`out` then include that overlap.
      let start = Number(textOf(item, 'start')), end = Number(textOf(item, 'end')), inn = Number(textOf(item, 'in')) || 0;
      const before = items[i - 1]?.name === 'transitionitem' ? items[i - 1] : null, after = items[i + 1]?.name === 'transitionitem' ? items[i + 1] : null;
      let speed = 1;
      for (const e of [...walk(item)].filter(n => n.name === 'effect' && /time\s*remap/i.test(`${textOf(n, 'name')} ${textOf(n, 'effectid')}`))) {
        const value = id => { const p = kids(e, 'parameter').find(x => textOf(x, 'parameterid') === id); return p ? textOf(p, 'value') : ''; };
        speed = (Number(value('speed')) || 100) / 100; if (/true/i.test(value('reverse'))) speed = -Math.abs(speed);
        if (/true/i.test(value('variablespeed')) || value('variablespeed') === '1') out.notes.push(`"${textOf(item, 'name')}" has a speed ramp; it was taken over at ${speed}×.`);
      }
      if (start < 0 && before) { const a = Number(textOf(before, 'start')), cut = cutOf(before); inn += (cut - a) * Math.abs(speed); start = cut; }
      if (end < 0 && after) end = cutOf(after);
      if (start < 0) start = cursor; if (end < 0) end = start + (Number(textOf(item, 'out')) - inn);
      if (!layer && start > cursor + 0.5) out.clips.push({ gap: true, at: cursor / fps, duration: (start - cursor) / fps });
      const file = fileOf(item), rate = rateOf(item) || fps, name = textOf(item, 'name'), duration = (end - start) / fps, at = start / fps;
      cursor = end;
      if (/false/i.test(textOf(item, 'enabled'))) { if (!layer) out.clips.push({ gap: true, at, duration, off: true }); return; }
      if (item.name === 'generatoritem' || !file) {
        out.notes.push(`"${name || item.name}" (${duration.toFixed(1)} s) is a title, a generator or a nested sequence without a media file; render it in the other editor or make it here.`);
        if (!layer) out.clips.push({ gap: true, at, duration }); return;
      }
      (layer ? out.layers : out.clips).push({ media: media(file), name, at, duration, start: inn / rate, speed, gain: layer ? 0 : 1 });
      for (const m of kids(item, 'marker')) out.markers.push({ time: at + (Number(textOf(m, 'in')) - inn) / rate / Math.abs(speed || 1), label: textOf(m, 'name') || textOf(m, 'comment') });
    });
  });
  for (const track of kids(kid(kid(sequence, 'media'), 'audio'), 'track')) for (const item of kids(track, 'clipitem')) {
    const file = fileOf(item); if (!file || file.video || out.clips.some(c => c.media?.file === file.file) || out.layers.some(c => c.media.file === file.file) || /false/i.test(textOf(item, 'enabled'))) continue;
    const start = Math.max(0, Number(textOf(item, 'start')));
    if (!out.audio.some(a => a.media.file === file.file)) out.audio.push({ media: media(file), role: '', at: start / fps, duration: (Number(textOf(item, 'end')) - start) / fps, start: (Number(textOf(item, 'in')) || 0) / (rateOf(item) || fps), gain: 1 });
  }
  for (const m of kids(sequence, 'marker')) out.markers.push({ time: (Number(textOf(m, 'in')) || 0) / fps, label: textOf(m, 'name') || textOf(m, 'comment') });
  if (sequences.length > 1 && !wanted) out.notes.push(`The file holds ${sequences.length} sequences; "${out.name}" was taken (choose another with sequence).`);
  return out;
}

// --- CMX3600 EDL
/** Frames of a timecode; `;` (or a DROP FRAME header) counts drop-frame. */
export function framesOfTimecode(tc, base, drop = /;/.test(tc)) {
  const m = String(tc).match(/^(\d{1,2}):(\d\d):(\d\d)[:;.](\d{2,3})$/); if (!m) return null;
  const [h, min, s, f] = m.slice(1).map(Number), minutes = h * 60 + min, skip = base >= 60 ? 4 : 2;
  return (minutes * 60 + s) * base + f - (drop ? skip * (minutes - Math.floor(minutes / 10)) : 0);
}
function parseEdl(text, fpsWanted) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r\n|\n|\r/), drop = /^FCM:\s*DROP/im.test(text);
  const fps = Number(fpsWanted) || (drop ? 30000 / 1001 : 30), base = Math.round(fps), out = blank((text.match(/^TITLE:\s*(.+)$/im)?.[1] ?? '').trim(), fps);
  if (!fpsWanted) out.notes.push(`An EDL does not say its frame rate; ${drop ? '29.97 (drop frame)' : '30'} was assumed. Give fps when the edit has another rate.`);
  const events = []; let current = null, zero = null;
  const seconds = tc => framesOfTimecode(tc, base, drop || /;/.test(tc)) / fps;
  for (const line of lines) {
    const e = line.match(/^\s*(\d{1,6})\s+(\S+)\s+(\S+)\s+(C|D|W\d{3}|K\s*[BO]?)\s*(\d{1,3})?\s+(\d{1,2}:\d\d:\d\d[:;.]\d{2,3})\s+(\S+)\s+(\S+)\s+(\S+)\s*$/i);
    if (e) {
      current = { number: e[1], reel: e[2], track: e[3].toUpperCase(), kind: e[4][0].toUpperCase(), wipe: Number(e[5]) || 0, in: seconds(e[6]), out: seconds(e[7]), recIn: seconds(e[8]), recOut: seconds(e[9]), speed: 1, name: '', label: '' };
      events.push(current); zero = zero === null ? current.recIn : Math.min(zero, current.recIn); continue;
    }
    // In a dissolve event the M2 and FROM lines can speak of the outgoing shot; its start timecode tells.
    const m2 = line.match(/^\s*M2\s+(\S+)\s+(-?[\d.]+)(?:\s+(\d{1,2}:\d\d:\d\d[:;.]\d{2,3}))?/i);
    if (m2 && current) { if (m2[3] && current.kind !== 'C' && Math.abs(seconds(m2[3]) - current.in) > 1.5 / fps) continue; current.speed = Number(m2[2]) / base || 1; if (Math.abs(Number(m2[2]) / fps - 1) < 0.002) current.speed = 1; continue; }
    const to = line.match(/^\*\s*TO CLIP( NAME)?:\s*(.+?)\s*$/i); if (to && current && current.kind !== 'C') { if (to[1]) current.name = to[2]; else current.file = to[2]; continue; }
    const from = line.match(/^\*\s*(?:FROM CLIP NAME|CLIP NAME|SOURCE FILE):\s*(.+?)\s*$/i); if (from && current) { if (!current.name) current.name = from[1]; continue; }
    const file = line.match(/^\*\s*(?:FROM CLIP|FROM FILE|FROM CLIP MEDIA|MEDIA FILE)(?: IS A)?[^:]*:\s*(.+?)\s*$/i); if (file && current && /[\\/]/.test(file[1])) { current.file = file[1]; continue; }
    const comment = line.match(/^\*\s*COMMENT:\s*(.+?)\s*$/i); if (comment && current) { current.label = comment[1]; continue; }
    const marker = line.match(/^\*\s*(?:MARKER|LOC:)\s*(\d{1,2}:\d\d:\d\d[:;.]\d{2,3}):?\s*(?:(?:RED|GREEN|BLUE|YELLOW|CYAN|MAGENTA|WHITE|BLACK)\s+)?(.*)$/i); if (marker) out.markers.push({ time: seconds(marker[1]), label: marker[2].trim(), absolute: true });
  }
  const video = events.filter(e => e.track.includes('V') || e.track === 'B');
  if (!video.length) throw fail('This EDL has no video events.');
  // A one-hour (or other) record start is the zero of the timeline.
  const offset = zero >= 3600 - EPS ? Math.floor(zero / 3600 + 1e-6) * 3600 : 0, shift = Math.abs(zero - offset) < 60 && zero >= offset - EPS ? offset : zero;
  let cursor = 0;
  for (const e of video) {
    if (e.recOut - e.recIn < 1e-6) continue; // the outgoing half of a dissolve
    const at = e.recIn - shift, duration = e.recOut - e.recIn;
    if (at > cursor + 0.5 / fps) out.clips.push({ gap: true, at: cursor, duration: at - cursor });
    cursor = at + duration;
    if (/^(BL|BLK|BLACK)$/i.test(e.reel)) { out.clips.push({ gap: true, at, duration }); continue; }
    if (e.kind === 'D' || e.kind === 'W') out.transitions.push({ at, before: 0, after: e.wipe / fps, name: e.kind === 'W' ? 'wipe' : 'dissolve' });
    out.clips.push({ media: { file: /^([a-z]:[\\/]|\/)/i.test(pathOfUrl(e.file)) ? pathOfUrl(e.file) : '', name: e.name || e.reel, reel: e.reel }, name: e.label || e.name, at, duration, start: e.in, speed: e.speed, gain: 1, timecode: true });
  }
  out.markers = out.markers.map(m => ({ ...m, time: m.time - shift }));
  return out;
}

/** Text of a timeline file → the neutral timeline. `format` is found from the content when it is not given. */
export function parseTimeline(text, { format, sequence, fps } = {}) {
  const head = String(text).slice(0, 4000);
  const kind = format ?? (/^\uFEFF?\s*\{/.test(head) ? 'otio' : /<fcpxml[\s>]/.test(head) ? 'fcpxml' : /<xmeml[\s>]/.test(head) ? 'xml' : /^\s*\d{1,6}\s+\S+\s+\S+\s+[CDWK]/m.test(text) || /^TITLE:/m.test(head) ? 'edl' : null);
  if (!kind) throw fail('Not a timeline this studio can read. Give an .otio, .fcpxml, .xml (Final Cut Pro XML from Premiere or Resolve) or .edl file.', 'UNSUPPORTED_TIMELINE');
  if (kind === 'otio') return { format: 'otio', ...parseOtio(text) };
  if (kind === 'edl') return { format: 'edl', ...parseEdl(text, fps) };
  const root = parseXml(text);
  if (kid(root, 'fcpxml')) return { format: 'fcpxml', ...parseFcpxml(root, sequence) };
  if (kid(root, 'xmeml')) return { format: 'xml', ...parseXmeml(root, sequence) };
  throw fail('This XML is neither FCPXML nor Final Cut Pro 7 XML.', 'UNSUPPORTED_TIMELINE');
}

// ---------------------------------------------------------------- neutral timeline → clips of this engine

const transitionName = name => { const n = String(name).toLowerCase(), own = n.match(/\((\w+)\)$/)?.[1] ?? n; return ['fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft', 'slideright', 'circleopen', 'smoothleft', 'pixelize', 'radial', 'fade'].includes(own) ? own : /black/.test(n) ? 'fadeblack' : /white/.test(n) ? 'fadewhite' : /wipe/.test(n) ? 'wipeleft' : /push|slide/.test(n) ? 'slideleft' : 'fade'; };
/**
 * Fit a timeline to the rules of this engine (one gapless track, shots of at least 0.5 s, speed 0.5–2).
 * `sourceOf(media)` returns { index, duration } or null; `repeat(index)` may return the index of a second entry
 * of the same file, so that footage used twice stays used twice. Lengths are kept: what one shot gains, its
 * neighbour gives, so sound and later cuts do not shift.
 */
export function buildFromTimeline(timeline, { sourceOf, repeat = () => null, repeatLayer = null }) {
  const skipped = [], changed = [], fps = timeline.fps || 30, frame = 1 / fps, half = frame / 2 + 1e-6;
  const clips = [], positions = []; // positions: original timeline span of every kept shot, for texts, layers and markers
  let own = 0;
  for (const c of timeline.clips) {
    if (c.gap) { if (c.duration > half) (c.off ? skipped : changed).push(c.off ? `A disabled clip of ${c.duration.toFixed(1)} s at ${c.at.toFixed(1)} s was left out.` : `A gap of ${c.duration.toFixed(2)} s at ${c.at.toFixed(1)} s was closed (this timeline has no gaps).`); continue; }
    const name = c.name || c.media.name, source = sourceOf(c.media);
    if (!source) { skipped.push(`"${name}": media not found (${c.media.file || c.media.name}).`); continue; }
    let speed = c.speed;
    if (!speed) { skipped.push(`"${name}" is a freeze frame; make it here with studio_freeze.`); continue; }
    if (speed < 0) { changed.push(`"${name}" plays backwards in the other editor; here it plays forwards.`); speed = -speed; }
    if (speed < 0.5 - 1e-6 || speed > 2 + 1e-6) { const to = Math.min(2, Math.max(0.5, speed)); changed.push(`"${name}": speed ${speed.toFixed(2)}× became ${to}× (this engine does 0.5–2×).`); speed = to; }
    speed = r3(speed);
    let start = c.start, length = c.duration * speed;
    if (start >= source.duration - 0.05) { skipped.push(`"${name}": starts at ${start.toFixed(2)} s, after the end of its file (${source.duration.toFixed(2)} s).`); continue; }
    if (start + length > source.duration + 1e-6) { if (start + length > source.duration + 2 * frame * speed) changed.push(`"${name}" ran ${(start + length - source.duration).toFixed(2)} s past the end of its file and was shortened.`); length = source.duration - start; }
    const exact = c.own?.clip, row = { id: newClipId(), sourceIndex: source.index, start, end: start + length, speed, label: c.name && c.name !== c.media.name ? c.name.slice(0, 60) : '', gain: Math.min(2, Math.round((c.gain ?? 1) * 1000) / 1000) };
    if (exact && typeof exact === 'object') {
      // Our own export: take the look of the shot along, and its exact cut points when nobody moved them.
      const { sourceIndex: _s, start: _a, end: _b, speed: _v, transition: _t, transitionSeconds: _u, ...look } = coreClip(exact);
      Object.assign(row, look, { sourceIndex: source.index }); own++;
      if (typeof exact.id === 'string' && /^[a-z0-9]{1,24}$/.test(exact.id) && !clips.some(x => x.id === exact.id)) row.id = exact.id; else row.id = newClipId();
      row.exact = { start: Number(exact.start), end: Number(exact.end), speed: Number(exact.speed) || 1, seconds: Number(exact.transitionSeconds) || 0 };
    }
    clips.push({ ...row, media: c.media, duration: source.duration, at: c.at, until: c.at + c.duration });
  }
  if (!clips.length) throw fail(`None of the shots can be used here. ${skipped.slice(0, 3).join(' ')}`, 'NOTHING_TO_IMPORT');

  // Shots under the minimum length borrow from a neighbour, so the edit keeps its length.
  const min = LIMITS.minSource;
  clips.forEach((c, i) => {
    const need = () => min - (c.end - c.start); if (need() <= 1e-6) return;
    const was = (c.end - c.start) / c.speed;
    for (const [n, side] of [[clips[i + 1], 1], [clips[i - 1], -1]]) {
      if (need() <= 1e-6) break;
      const room = side > 0 ? c.duration - c.end : c.start, t = Math.min(need(), room) / c.speed; // timeline seconds
      if (t <= 0) continue;
      const spare = n ? (n.end - n.start) / n.speed - min / n.speed : 0, take = Math.min(t, Math.max(0, spare));
      if (side > 0) c.end += t * c.speed; else c.start -= t * c.speed;
      if (n && take > 0) { if (side > 0) n.start += take * n.speed; else n.end -= take * n.speed; }
    }
    if (need() > 1e-6) { c.drop = true; skipped.push(`"${c.label || c.media.name}": ${was.toFixed(2)} s is too short for this engine (0.5 s) and its file has no more footage.`); }
    else changed.push(`"${c.label || c.media.name}" at ${c.at.toFixed(2)} s was ${was.toFixed(2)} s and became ${((c.end - c.start) / c.speed).toFixed(2)} s (the shortest shot here); its neighbour gave the difference.`);
    delete c.exact;
  });
  const kept = clips.filter(c => !c.drop);

  // Transitions: the other editor centres them on the cut, here the two shots overlap.
  for (const t of timeline.transitions) {
    const b = kept.findIndex(c => Math.abs(c.at - t.at) < half + 0.02), a = b - 1;
    if (b < 1 || Math.abs(kept[a].until - t.at) > half + 0.02) { if (t.before + t.after > half) changed.push(`A transition at ${t.at.toFixed(1)} s (start, end or next to something that was left out) was not taken over.`); continue; }
    const A = kept[a], B = kept[b], free = (c, from, to) => !kept.some(o => o !== c && o.sourceIndex === c.sourceIndex && o.end > from + EPS && o.start < to - EPS);
    let after = Math.min(t.after, (A.duration - A.end) / A.speed), before = Math.min(t.before, B.start / B.speed);
    if (!free(A, A.end, A.end + after * A.speed)) after = 0; if (!free(B, B.start - before * B.speed, B.start)) before = 0;
    const limit = Math.min((A.end - A.start) / A.speed, (B.end - B.start) / B.speed) / 2, total = before + after;
    if (total < 0.1) { changed.push(`The transition at ${t.at.toFixed(1)} s became a cut: the files have no spare footage around it.`); continue; }
    const k = Math.min(1, Math.min(3, limit) / total); before *= k; after *= k;
    if (before + after < t.before + t.after - 0.05) changed.push(`The transition at ${t.at.toFixed(1)} s is ${(before + after).toFixed(2)} s instead of ${(t.before + t.after).toFixed(2)} s.`);
    A.end += after * A.speed; B.start -= before * B.speed; A.until += after; B.at -= before;
    B.transition = transitionName(t.name); B.transitionSeconds = before + after;
  }
  // Our own cut points, when they still agree with the timeline to within the rounding of a frame.
  for (const c of kept) if (c.exact) {
    const tolerance = frame * (0.75 + c.speed) + 0.002; // the first frame and the length are each rounded
    if (Math.abs(c.exact.speed - c.speed) < 0.002 && Math.abs(c.exact.start - c.start) <= tolerance && Math.abs(c.exact.end - c.end) <= tolerance) { c.start = c.exact.start; c.end = c.exact.end; c.speed = c.exact.speed; if (c.transition && c.exact.seconds && Math.abs(c.exact.seconds - c.transitionSeconds) <= 2.1 * frame) c.transitionSeconds = c.exact.seconds; }
    delete c.exact;
  }
  // The same footage twice: a second entry of the file, or less of it.
  const placed = [];
  for (const c of kept) {
    for (let guard = 0; guard < LIMITS.sources; guard++) {
      const clash = placed.find(o => o.sourceIndex === c.sourceIndex && Math.min(o.end, c.end) - Math.max(o.start, c.start) > 0.001);
      if (!clash) break;
      if (Math.min(clash.end, c.end) - Math.max(clash.start, c.start) <= 2 * frame * c.speed + 0.002) { // rounding of neighbours
        if (c.start < clash.start) c.end = clash.start; else c.start = clash.end; continue;
      }
      const other = repeat(c.sourceIndex, i => placed.every(o => o.sourceIndex !== i || Math.min(o.end, c.end) - Math.max(o.start, c.start) <= 0.001));
      if (other === null) { c.drop = true; skipped.push(`"${c.label || c.media.name}" at ${c.at.toFixed(1)} s repeats footage that is already used, and the project is full (${LIMITS.sources} sources).`); break; }
      c.sourceIndex = other;
    }
    if (!c.drop && c.end - c.start < min - 1e-6) { if (c.start + min <= c.duration) c.end = c.start + min; else c.start = c.end - min; }
    if (!c.drop) placed.push(c);
  }
  if (!placed.length) throw fail('None of the shots can be used here.', 'NOTHING_TO_IMPORT');
  const rows = placed.map(({ media, duration, at, until, drop, exact, ...c }) => coreClip({ ...c, start: r3(c.start), end: Math.min(r3(c.end), duration), ...(c.transition ? { transitionSeconds: r3(c.transitionSeconds) } : {}) }));
  if (rows[0].transition) { delete rows[0].transition; delete rows[0].transitionSeconds; }
  if (rows.length > LIMITS.clips) throw fail(`This timeline has ${rows.length} shots; an edit here holds at most ${LIMITS.clips}. Export a part of it from the other editor.`, 'TIMELINE_TOO_LONG');
  const total = totalDuration(rows);
  if (total > LIMITS.editSeconds + 0.05) throw fail(`This timeline is ${(total / 60).toFixed(1)} minutes long; an edit here holds at most ${LIMITS.editSeconds / 60}. Export a part of it from the other editor.`, 'TIMELINE_TOO_LONG');

  // Where a moment of the old timeline is now (gaps are closed, skipped shots are gone).
  const now = layout(rows);
  const move = t => {
    let best = null;
    placed.forEach((c, i) => { if (t >= c.at - half && t <= c.until + half) best ??= now[i].timelineStart + Math.max(0, t - c.at); });
    if (best === null) { const next = placed.findIndex(c => c.at > t); best = next < 0 ? total : now[next].timelineStart; }
    return Math.max(0, Math.min(total, best));
  };
  const layers = [];
  for (const o of timeline.layers) {
    const own = o.own?.overlay, source = sourceOf(o.media), name = o.name || o.media.name;
    if (!source) { skipped.push(`Layer "${name}": media not found (${o.media.file || o.media.name}).`); continue; }
    if (o.duration < min - 1e-6) { skipped.push(`Layer "${name}" is shorter than 0.5 s.`); continue; }
    if (Math.abs((o.speed ?? 1) - 1) > 0.01) changed.push(`Layer "${name}" plays at normal speed here.`);
    const at = move(o.at), start = Math.max(0, Math.min(o.start, source.duration - min)), end = Math.min(source.duration, start + o.duration);
    if (at >= total - 0.1) { skipped.push(`Layer "${name}" lies after the end of the edit.`); continue; }
    const base = own && typeof own === 'object' ? own : { mode: 'full', gain: Math.min(2, o.gain ?? 0) };
    const near = own && Math.abs(own.start - start) <= 1.5 * frame && Math.abs(own.end - own.start - o.duration) <= 2 * frame && Math.abs(own.at - at) <= 1.5 * frame;
    layers.push({ ...base, sourceIndex: repeatLayer ? repeatLayer(source.index) : source.index, start: near ? own.start : r3(start), end: near ? own.end : r3(end), at: near ? own.at : r3(at) });
  }
  if (layers.length > LIMITS.overlays) { skipped.push(`${layers.length - LIMITS.overlays} layer(s): at most ${LIMITS.overlays} fit.`); layers.length = LIMITS.overlays; }
  const texts = timeline.texts.map(t => ({ start: r3(move(t.start)), end: r3(move(t.end)), text: t.text.slice(0, 120), style: 'title', position: 'center' })).filter(t => t.text && t.end - t.start > 0.2).slice(0, LIMITS.texts);
  const markers = timeline.markers.filter(m => Number.isFinite(m.time) && m.time >= -EPS).map(m => ({ time: r3(move(m.time)), label: String(m.label ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 60), color: ['yellow', 'red', 'green', 'blue'].includes(m.color) ? m.color : 'yellow' })).sort((a, b) => a.time - b.time).slice(0, LIMITS.markers);
  return { clips: rows, overlays: layers, texts, markers, skipped, changed: [...changed, ...timeline.notes], duration: r3(total), originalDuration: r3(Math.max(0, ...timeline.clips.map(c => c.at + c.duration))), ownShots: own };
}
