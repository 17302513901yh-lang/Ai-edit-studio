// Director 0.15: stop and resume a job, protect shots, follow a subject, open a timeline of another editor, and
// merge a copy back. Every action is the same engine call an agent makes.
import { t } from './i18n.js';
import { formatTime, trackedAt, clipAt, framingMap, INSET_POSITIONS, cameraAt } from './edit-ops.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
const button = (text, cls, onclick, title) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; if (title) b.title = title; return b; };
let ctx;
const S = { stopping: false, tracking: false, copies: null, merge: null };
const RUNNING = ['analyzing', 'rendering', 'previewing'], RESUMABLE = ['export', 'range', 'analyze', 'transcribe'];

// ------------------------------------------------------------------ stop and resume
export function renderJob() {
  const p = ctx.state.project, stop = $('job-stop'), resume = $('job-resume'); if (!stop) return;
  const running = RUNNING.includes(p?.status); if (!running) S.stopping = false;
  stop.hidden = !running; stop.disabled = S.stopping; stop.textContent = S.stopping ? t('Stopping…') : t('■ Stop');
  resume.hidden = running || !p?.job || !['stopped', 'interrupted', 'failed'].includes(p.job.status) || !RESUMABLE.includes(p.job.kind) || p.job.revision !== p.revision || ctx.state.dirty;
}
async function stopJob() {
  S.stopping = true; renderJob();
  try { const r = await ctx.api('/api/studio/queue', 'POST', { stop: ctx.state.project.id }); ctx.pollSoon(); if (r.project) ctx.toast(r.project.message); } catch (e) { ctx.toast(e.message); }
  S.stopping = false; renderJob();
}
async function resumeJob() {
  try { const r = await ctx.api('/api/studio/queue', 'POST', { resume: ctx.state.project.id }); if (r.project) { ctx.acceptProject(r.project); ctx.renderAll(); ctx.statusView(); ctx.pollSoon(); } } catch (e) { ctx.toast(e.message); }
}

// ------------------------------------------------------------------ protected shots
export function toggleLock() {
  const { state } = ctx, chosen = state.clips.filter(c => state.selection.has(c.id)); if (!chosen.length) return ctx.toast(t('Select a shot first.'));
  const locked = !chosen.every(c => c.locked);
  ctx.edit([{ op: 'set', clips: chosen.map(c => c.id), locked }], locked ? t('Shot protected') : t('Protection removed'));
}
function renderLock() {
  const box = $('shot-locked'); if (!box) return;
  const chosen = ctx.state.clips.filter(c => ctx.state.selection.has(c.id));
  box.checked = chosen.length > 0 && chosen.every(c => c.locked); box.indeterminate = !box.checked && chosen.some(c => c.locked); box.disabled = ctx.busy();
}

// ------------------------------------------------------------------ follow a subject
const USES = { blur: 'Blur', pixelate: 'Pixelate', box: 'Box', none: '9:16 crop' };
/** The outline (a hidden area at the playhead) points at the subject; the engine follows it through the shot. */
export async function trackRegion(index, use) {
  const { state } = ctx, g = state.options.regions?.[index]; if (!g || ctx.busy() || S.tracking) return;
  const at = state.playhead;
  if (at < (g.start ?? 0) || (g.end != null && at > g.end)) return ctx.toast(t('Put the playhead where the outline is on the subject.'));
  if (!(await ctx.save({ quiet: true }))) return;
  S.tracking = true; renderControl(); ctx.status(t('Following the subject…'));
  try {
    const r = await ctx.api(ctx.endpoint('track'), 'POST', { revision: state.project.revision, at, x: g.x, y: g.y, w: g.w, h: g.h, use, strength: g.strength, color: g.color, label: g.label });
    ctx.acceptProject(r.project); ctx.renderAll();
    ctx.edit([{ op: 'set_options', options: { regions: (state.options.regions ?? []).filter((_, k) => k !== index) } }], t('Follows the subject'));
    ctx.toast(r.confidence === 'high' ? t('The subject was followed through the whole shot. Play it back to check.') : r.warnings?.[0] ?? t('Followed with some doubt: check the whole shot.'));
  } catch (e) { if (e.code === 'REVISION_CONFLICT') ctx.conflict(); else ctx.toast(e.message); }
  finally { S.tracking = false; renderControl(); }
}
function renderTracks() {
  const root = $('track-list'); if (!root) return;
  const tracks = ctx.state.options.tracks ?? [], names = ctx.state.project?.sources ?? [];
  $('track-busy').hidden = !S.tracking;
  root.replaceChildren(...tracks.map(k => {
    const row = el('div', 'overlay-row track-row'), head = el('div', 'muted small', `◎ ${k.label || t('Subject')} · ${t(USES[k.mode] ?? 'Blur')} · ${names[k.sourceIndex]?.name ?? ''} ${formatTime(k.keys[0][0], 1)}–${formatTime(k.keys.at(-1)[0], 1)}`);
    const acts = el('div', 'row-actions');
    if (k.mode !== 'none') {
      const how = el('select'); how.setAttribute('aria-label', t('How')); for (const m of ['blur', 'pixelate', 'box']) { const o = el('option', '', t(USES[m])); o.value = m; how.append(o); } how.value = k.mode; how.disabled = ctx.busy();
      how.onchange = () => ctx.edit([{ op: 'set_options', options: { tracks: tracks.map(x => (x === k ? { ...x, mode: how.value } : x)) } }], t('Hidden area')); acts.append(how);
    }
    acts.append(button('×', 'ghost danger', () => {
      const clips = ctx.state.clips.filter(c => c.follow === k.id).map(c => c.id);
      ctx.edit([{ op: 'set_options', options: { tracks: tracks.filter(x => x !== k) } }, ...(clips.length ? [{ op: 'set', clips, follow: '' }] : [])], t('No longer followed'));
    }, t('Stop following')));
    row.append(head);
    if (k.lost?.length) row.append(el('p', 'help warn', t('Lost at {s} (source): look there.', { s: k.lost.slice(0, 3).map(([a, b]) => `${formatTime(a, 1)}–${formatTime(b, 1)}`).join(', ') })));
    row.append(acts); return row;
  }));
}
/** Outlines of followed areas in the monitor. */
export function renderTrackBoxes(time) {
  const root = $('stage-tracks'); if (!root) return;
  const { state } = ctx, boxes = state.mode === 'program' ? trackedAt(state.options.tracks ?? [], state.clips, state.project?.sources ?? [], time) : [];
  const key = boxes.map(b => `${b.track.id}${b.track.mode}|${b.x.toFixed(3)}|${b.y.toFixed(3)}|${b.w.toFixed(3)}`).join(';');
  if (root.dataset.key === key) return; root.dataset.key = key;
  root.replaceChildren(...boxes.map(b => { const i = el('i', b.track.mode); Object.assign(i.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }); if (b.track.mode === 'box') i.style.background = b.track.color; return i; }));
}

// ------------------------------------------------------------------ insets: a part of the picture on top of the 9:16 crop
const POSITIONS = { top: 'Top', bottom: 'Bottom', 'top-left': 'Top left', 'top-right': 'Top right', 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right' };
/** The outline (a hidden area) becomes an inset: from the monitor's frame to the same place in the source picture. */
export function insetFromRegion(index) {
  const { state } = ctx, g = state.options.regions?.[index], hit = clipAt(state.clips, state.playhead); if (!g || !hit || ctx.busy()) return;
  const insets = state.options.insets ?? []; if (insets.length >= 3) return ctx.toast(t('At most 3 parts on top.'));
  const v = state.project.sources[hit.clip.sourceIndex]?.video, c = hit.clip, r3 = n => Math.round(n * 1000) / 1000, cut = n => Math.max(0, Math.min(1, n));
  const m = framingMap(v?.width > 0 && v?.height > 0 ? v.width / v.height : 16 / 9, 16 / 9, c.framing === 'fill' ? { cover: true, ...cameraAt(c, hit.sourceTime) } : {});
  let x0 = cut((g.x - m.bx) / m.kx), x1 = cut((g.x + g.w - m.bx) / m.kx); const y0 = cut((g.y - m.by) / m.ky), y1 = cut((g.y + g.h - m.by) / m.ky);
  if (c.mirror) [x0, x1] = [1 - x1, 1 - x0];
  if (x1 - x0 < 0.02 || y1 - y0 < 0.02) return ctx.toast(t('The outline is outside the picture.'));
  ctx.edit([{ op: 'set_options', options: { insets: [...insets, { x: r3(x0), y: r3(y0), w: r3(x1 - x0), h: r3(y1 - y0), position: insets.length ? 'bottom' : 'top', size: 1 }], regions: (state.options.regions ?? []).filter((_, k) => k !== index) } }], t('On top in 9:16'));
  ctx.toast(t('Choose 9:16 above the monitor to see it.'));
}
async function findHud() {
  if (ctx.busy() || !(await ctx.save({ quiet: true }))) return;
  const b = $('hud-find'); b.disabled = true; b.textContent = t('Looking…');
  try {
    const r = await ctx.api(ctx.endpoint('reframe'), 'POST', { revision: ctx.state.project.revision, hud: 'apply' });
    if (r.applied) { ctx.acceptProject(r.project); ctx.renderAll(); ctx.toast(t('{n} part(s) put on top in 9:16. Remove what you do not want.', { n: r.applied })); } else ctx.toast(t('Nothing stands still outside the 9:16 crop. Put an outline on it yourself.'));
  } catch (e) { if (e.code === 'REVISION_CONFLICT') ctx.conflict(); else ctx.toast(e.message); }
  finally { b.textContent = t('▣ Find face cam, map or score'); renderControl(); }
}
function renderInsets() {
  if ($('hud-find')) $('hud-find').disabled = ctx.busy() || !ctx.state.clips.length;
  const root = $('inset-list'); if (!root) return;
  const rows = ctx.state.options.insets ?? [], set = (next, label) => ctx.edit([{ op: 'set_options', options: { insets: next } }], label);
  root.replaceChildren(...rows.map((g, index) => {
    const row = el('div', 'overlay-row inset-row'), acts = el('div', 'row-actions'), where = el('select'), size = el('input');
    where.setAttribute('aria-label', t('Place')); for (const p of INSET_POSITIONS) { const o = el('option', '', t(POSITIONS[p])); o.value = p; where.append(o); } where.value = g.position; where.disabled = ctx.busy();
    where.onchange = () => set(rows.map((r, k) => (k === index ? { ...r, position: where.value } : r)), t('On top in 9:16'));
    Object.assign(size, { type: 'range', min: '15', max: '100', step: '5', value: String(Math.round(g.size * 100)), title: t('Width') }); size.setAttribute('aria-label', t('Width')); size.disabled = ctx.busy();
    size.onchange = () => set(rows.map((r, k) => (k === index ? { ...r, size: Number(size.value) / 100 } : r)), t('On top in 9:16'));
    acts.append(where, size, button('×', 'ghost danger', () => set(rows.filter((_, k) => k !== index), t('Removed')), t('Remove')));
    row.append(el('div', 'muted small', `▣ ${t('On top in 9:16')} · ${Math.round(g.w * 100)} × ${Math.round(g.h * 100)} %`), acts); return row;
  }));
}

// ------------------------------------------------------------------ camera points
const cameraShot = () => { const { state } = ctx; return state.selection.size === 1 ? state.clips.find(c => state.selection.has(c.id)) : null; };
/** The footage second under the playhead, when the playhead is in the selected shot; else the start of that shot. */
function cameraSecond(clip) { const hit = clipAt(ctx.state.clips, ctx.state.playhead); return hit?.clip.id === clip.id ? Math.round(hit.sourceTime * 1000) / 1000 : null; }
const cameraValues = () => [Number($('camera-zoom').value), Number($('camera-x').value), Number($('camera-y').value)];
function setCamera(clip, camera, label) { ctx.edit([{ op: 'set', clip: clip.id, camera }], label); }
function cameraPoint() {
  const clip = cameraShot(); if (!clip || ctx.busy()) return;
  const at = cameraSecond(clip); if (at === null) return ctx.toast(t('Put the playhead in the selected shot first.'));
  const points = (clip.camera ?? []).filter(p => Math.abs(p[0] - at) >= 0.1); if (points.length >= 40) return ctx.toast(t('At most 40 points per shot.'));
  setCamera(clip, [...points, [at, ...cameraValues()]].sort((a, b) => a[0] - b[0]), t('Camera point'));
}
export function renderCamera() {
  const box = $('camera-box'); if (!box || !ctx) return; const clip = cameraShot(), points = clip?.camera ?? [];
  $('camera-count').textContent = points.length ? String(points.length) : ''; $('camera-clear').hidden = !points.length;
  for (const id of ['camera-zoom', 'camera-x', 'camera-y', 'camera-add']) $(id).disabled = !clip || ctx.busy();
  if (!clip) { $('camera-list').replaceChildren(); return; }
  const at = cameraSecond(clip), now = cameraAt(clip, at ?? clip.start);
  for (const [id, value, text] of [['camera-zoom', now.zoom, `${now.zoom.toFixed(2)}×`], ['camera-x', now.focusX, `${Math.round(now.focusX * 100)}%`], ['camera-y', now.focusY, `${Math.round(now.focusY * 100)}%`]]) { if (document.activeElement !== $(id) || !$(id).matches(':active')) $(id).value = String(value); $(`${id}-out`).textContent = text; }
  const key = JSON.stringify([clip.id, clip.start, clip.speed, points, ctx.busy()]); if ($('camera-list').dataset.key === key) return; $('camera-list').dataset.key = key;
  const row = ctx.rowOf(clip.id);
  $('camera-list').replaceChildren(...points.map((p, i) => {
    const line = el('div', 'overlay-row memory-row'), when = row.timelineStart + (p[0] - clip.start) / (clip.speed || 1), inside = p[0] >= clip.start - 0.001 && p[0] <= clip.end + 0.001;
    const go = button(`◆ ${inside ? formatTime(when, 1) : t('outside the shot')} · ${p[1].toFixed(2)}×`, 'ghost', () => ctx.seek(Math.min(when, row.timelineEnd - 0.02)), t('Go to this point')); go.disabled = !inside;
    line.append(go, button('×', 'ghost danger', () => setCamera(clip, points.filter((_, k) => k !== i), t('Camera point removed')), t('Remove'))); return line;
  }));
}

// ------------------------------------------------------------------ why is this shot here
async function why() {
  const { state } = ctx, id = [...state.selection][0], out = $('shot-why-text'); if (!id) return ctx.toast(t('Select a shot first.'));
  if (!(await ctx.save({ quiet: true }))) return;
  try {
    const { timeline } = await ctx.api(`${ctx.endpoint('timeline')}?explain=true`), w = timeline.clips.find(c => c.id === id)?.why; if (!w || !state.selection.has(id)) return;
    const lines = [], m = w.measured ?? {};
    if (w.rule) lines.push(`${t('Rule')}: ${w.rule}`);
    if (m.strongerThanPercent !== undefined) lines.push(t('More motion and sound than {n} % of the equally long parts of this recording.', { n: m.strongerThanPercent }));
    if (m.cut?.sceneChange !== undefined) lines.push(t('Starts on a scene change of the footage.'));
    if (m.cut?.offBeatMs !== undefined) lines.push(Math.abs(m.cut.offBeatMs) <= 60 ? t('Cut on the beat.') : t('{n} ms from the nearest beat.', { n: Math.abs(m.cut.offBeatMs) }));
    if (m.cut?.insideWord) lines.push(t('Starts inside the word "{w}".', { w: m.cut.insideWord })); if (m.cut?.endsInsideWord) lines.push(t('Ends inside the word "{w}".', { w: m.cut.endsInsideWord }));
    if (w.by) lines.push(t('Since revision {r}, by {a}: {s}', { r: w.by.revision, a: w.by.author, s: w.by.summary }));
    S.why = id; out.hidden = false; out.replaceChildren(...(lines.length ? lines : [t('Nothing is recorded or measured about this shot.')]).map(x => el('span', 'why-line', x)));
  } catch (e) { ctx.toast(e.message); }
}
function renderWhy() { const b = $('shot-why'); if (!b) return; b.disabled = ctx.busy() || ctx.state.selection.size !== 1; if (S.why && !ctx.state.selection.has(S.why)) { S.why = null; $('shot-why-text').hidden = true; } }

// ------------------------------------------------------------------ open a timeline
async function openTimeline(ev) {
  ev.preventDefault();
  const file = $('timeline-file').files[0], message = $('timeline-message'); if (!file) { message.textContent = t('Choose a timeline file.'); return; }
  $('timeline-submit').disabled = true; message.textContent = t('Reading the timeline…');
  try {
    const body = { fileName: file.name, content: await file.text(), allowMissing: $('timeline-missing').checked, ...($('timeline-folder').value.trim() ? { mediaFolder: $('timeline-folder').value.trim() } : {}), ...(Number($('timeline-fps').value) ? { fps: Number($('timeline-fps').value) } : {}) };
    const r = await ctx.api('/api/studio/import-timeline', 'POST', body), n = r.import;
    $('timeline-dialog').close(); await ctx.refreshList(); await ctx.openProject(r.project.id);
    const lines = [...n.skipped, ...n.changed]; S.report = { name: file.name, lines, shots: n.shots };
    ctx.toast(lines.length ? t('{n} shots taken over; {m} remarks (History tab).', { n: n.shots, m: lines.length }) : t('{n} shots taken over, nothing left behind.', { n: n.shots }));
    renderImportReport();
  } catch (e) { message.textContent = e.message; } finally { $('timeline-submit').disabled = false; }
}
function renderImportReport() {
  const box = $('import-report'); if (!box) return;
  if (!S.report?.lines.length) { box.replaceChildren(); return; }
  const list = el('ul', 'watch-fixed'); list.replaceChildren(...S.report.lines.slice(0, 40).map(x => el('li', '', x)));
  box.replaceChildren(el('h3', '', t('From {f}', { f: S.report.name })), list);
}

// ------------------------------------------------------------------ copies: make one, merge it back
export async function loadCopies() {
  if (!ctx.state.project) return;
  try { const id = ctx.state.project.id, r = await ctx.api(ctx.endpoint('merge'), 'POST', {}); if (ctx.state.project?.id === id) { S.copies = r; renderCopies(); } } catch { /* optional */ }
}
async function makeCopy() {
  if (!(await ctx.save({ quiet: true }))) return;
  try { const r = await ctx.api(ctx.endpoint('duplicate'), 'POST', { name: t('{n} · try-out', { n: ctx.state.project.name }).slice(0, 100) }); await ctx.refreshList(); await ctx.openProject(r.project.id); ctx.toast(t('You are in a copy now. Its changes can be merged back from History.')); } catch (e) { ctx.toast(e.message); }
}
async function merge(from, name, extra = {}) {
  if (ctx.busy() || !(await ctx.save({ quiet: true }))) return;
  try {
    const r = await ctx.api(ctx.endpoint('merge'), 'POST', { from, revision: ctx.state.project.revision, ...extra });
    if (r.merged) { S.merge = null; ctx.acceptProject(r.project); ctx.fillOptions?.(); ctx.renderAll(); ctx.toast(r.unchanged ? t('Nothing new in "{n}".', { n: name }) : t('Changes of "{n}" merged as revision {r}.', { n: name, r: r.project.revision })); ctx.loadHistory?.(); loadCopies(); }
    else { S.merge = { from, name, conflicts: r.conflicts, answers: {} }; renderCopies(); }
  } catch (e) { if (e.code === 'REVISION_CONFLICT') ctx.conflict(); else ctx.toast(e.message); }
}
/** A conflict in the reader's language; the engine's own sentence when it is something else. */
function conflictText(c) {
  const [kind, id, group] = c.key.split(':'), index = ctx.state.clips.findIndex(x => x.id === id), shot = index < 0 ? id : `${index + 1}${ctx.state.clips[index].label ? ` (${ctx.state.clips[index].label})` : ''}`;
  if (kind === 'clip' && group) return t('Shot {n}: {g}', { n: shot, g: t({ cut: 'cut, length or speed', framing: 'framing', transition: 'transition', label: 'label', gain: 'volume' }[group] ?? group) });
  if (kind === 'option') return t('Setting: {g}', { g: id });
  if (kind === 'order') return t('The order of the shots');
  return c.what;
}
function renderCopies() {
  const root = $('copies'); if (!root) return;
  const r = S.copies, nodes = [];
  const row = (id, name, text) => { const line = el('div', 'queue-row'); line.append(el('span', '', name), button(text, 'ghost', () => merge(id, name))); return line; };
  if (r?.copyOf) nodes.push(el('p', 'help', t('This is a copy of "{n}".', { n: r.copyOf.name })), button(t('Go to the original'), 'ghost', () => ctx.openProject(r.copyOf.projectId)), row(r.copyOf.projectId, r.copyOf.name, t('Get its changes')));
  for (const c of r?.copies ?? []) nodes.push(row(c.projectId, c.name, t('Merge into this edit')));
  if (S.merge) {
    const m = S.merge, box = el('div', 'merge-box'); box.setAttribute('role', 'group');
    box.append(el('p', 'help', t('You both changed these. Choose per item; nothing is saved until you merge.')));
    for (const c of m.conflicts) {
      const label = el('label', 'merge-item', ''), pick = el('select'); label.append(el('span', '', conflictText(c)), pick);
      for (const [v, text] of [['', t('Choose…')], ['mine', t('Keep this edit')], ['theirs', t('Take "{n}"', { n: m.name })]]) { const o = el('option', '', text); o.value = v; pick.append(o); }
      pick.value = m.answers[c.key] ?? ''; pick.onchange = () => { m.answers[c.key] = pick.value; go.disabled = m.conflicts.some(x => !m.answers[x.key]); }; box.append(label);
    }
    const go = button(t('Merge'), 'secondary', () => merge(m.from, m.name, { resolve: m.answers })); go.id = 'merge-go'; go.disabled = m.conflicts.some(x => !m.answers[x.key]);
    const acts = el('div', 'row-actions'); acts.append(go, button(t('Cancel'), 'ghost', () => { S.merge = null; renderCopies(); })); box.append(acts); nodes.push(box);
  }
  root.replaceChildren(...nodes);
}

/** The controls of the selected shot: redrawn on every selection, not only when the project changes. */
export function renderShotControls() { if (ctx) { renderLock(); renderWhy(); renderCamera(); } }
export function renderControl() { renderJob(); renderLock(); renderTracks(); renderInsets(); renderWhy(); renderCamera(); renderTrackBoxes(ctx.state.playhead); }
export function resetControl() { S.copies = null; S.merge = null; S.report = null; renderCopies(); renderImportReport(); }
export function onTabControl(tab) { if (tab === 'history') loadCopies(); }
export function initControl(context) {
  ctx = context;
  $('job-stop').onclick = stopJob; $('job-resume').onclick = resumeJob;
  $('shot-locked').onchange = toggleLock; $('shot-why').onclick = why; $('hud-find').onclick = findHud;
  $('camera-add').onclick = cameraPoint; $('camera-clear').onclick = () => { const clip = cameraShot(); if (clip) setCamera(clip, [], t('Camera points removed')); };
  for (const id of ['camera-zoom', 'camera-x', 'camera-y']) { $(id).onchange = cameraPoint; $(id).oninput = () => { $(`${id}-out`).textContent = id === 'camera-zoom' ? `${Number($(id).value).toFixed(2)}×` : `${Math.round(Number($(id).value) * 100)}%`; }; }
  $('copy-make').onclick = makeCopy;
  for (const id of ['welcome-timeline', 'create-timeline']) $(id).onclick = () => { $('create-dialog').close(); $('timeline-message').textContent = ''; $('timeline-dialog').showModal(); };
  $('timeline-form').onsubmit = openTimeline;
}
