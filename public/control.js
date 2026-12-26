// Director 0.15: stop and resume a job, protect shots, follow a subject, open a timeline of another editor, and
// merge a copy back. Every action is the same engine call an agent makes.
import { t } from './i18n.js';
import { formatTime, trackedAt } from './edit-ops.js';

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

export function renderControl() { renderJob(); renderLock(); renderTracks(); renderTrackBoxes(ctx.state.playhead); }
export function resetControl() { S.copies = null; S.merge = null; S.report = null; renderCopies(); renderImportReport(); }
export function onTabControl(tab) { if (tab === 'history') loadCopies(); }
export function initControl(context) {
  ctx = context;
  $('job-stop').onclick = stopJob; $('job-resume').onclick = resumeJob;
  $('shot-locked').onchange = toggleLock;
  $('copy-make').onclick = makeCopy;
  for (const id of ['welcome-timeline', 'create-timeline']) $(id).onclick = () => { $('create-dialog').close(); $('timeline-message').textContent = ''; $('timeline-dialog').showModal(); };
  $('timeline-form').onsubmit = openTimeline;
}
