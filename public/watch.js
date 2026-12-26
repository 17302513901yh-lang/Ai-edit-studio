// Watch and fix (Check tab): the director's review of the finished render (studio_watch) and the finish loop.
import { t } from './i18n.js';
import { formatTime } from './edit-ops.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
let ctx;
const W = { report: null, loop: null, sheet: null, loading: false, seen: null };

const platform = () => $('watch-platform').value || undefined;
const videos = p => (p?.exports ?? []).filter(e => !['stems', 'range', 'compare'].includes(e.format));

async function post(body) {
  const data = await ctx.api(ctx.endpoint('watch'), 'POST', body);
  return data.watch;
}

async function watchNow() {
  const p = ctx.state.project; if (!p || ctx.busy() || W.loading) return;
  if (!(await ctx.save({ quiet: true }))) return;
  W.loading = true; renderWatch(); ctx.status(t('Watching the render…'));
  try { W.report = await post({ ...(platform() ? { platform: platform() } : {}) }); W.loop = null; W.sheet = null; ctx.status(t('Render watched')); }
  catch (e) { ctx.toast(e.message); }
  finally { W.loading = false; renderWatch(); }
}

async function fixNow() {
  const { state } = ctx; if (!state.project || ctx.busy() || W.loading) return;
  if (!(await ctx.save({ quiet: true }))) return;
  W.loading = true; renderWatch();
  try {
    const started = await post({ action: 'fix', revision: state.project.revision, apply: $('watch-all').checked ? 'all' : 'safe', ...(platform() ? { platform: platform() } : {}) });
    if (started.project) { ctx.acceptProject(started.project); ctx.renderAll(); ctx.statusView(); ctx.pollSoon(); }
    W.report = null; W.loop = null; W.sheet = null; W.seen = null;
    ctx.toast(t('Watching, fixing and rendering again… every pass is a step in History.'));
  } catch (e) { if (e.code === 'REVISION_CONFLICT') ctx.conflict(); else ctx.toast(e.message); }
  finally { W.loading = false; renderWatch(); }
}

/** Fetch the stored loop report (with the before/after sheet) once the loop of this project has finished. */
async function loadLoop() {
  const p = ctx.state.project; if (!p?.watch || p.watch.status !== 'done' || W.loading) return;
  const key = `${p.id}:${p.watch.finishedAt}`;
  if (W.seen === key) return;
  W.seen = key;
  try {
    const report = await post({ action: 'report', image: true });
    if (ctx.state.project?.id !== p.id) return;
    W.loop = report; W.sheet = report.imageBase64 ? `data:image/jpeg;base64,${report.imageBase64}` : null; W.report = null;
    renderWatch();
  } catch { /* the report is optional */ }
}

function issueItem(issue) {
  const li = el('li', `issue-item ${issue.severity}`); li.append(el('div', '', issue.message));
  const acts = el('div', 'acts');
  if (Number.isFinite(issue.time)) { const go = el('button', 'ghost', t('Go to {t}', { t: formatTime(issue.time, 1) })); go.type = 'button'; go.onclick = () => ctx.seek(issue.time); acts.append(go); }
  if (issue.fix?.operations) {
    const fix = el('button', 'secondary', issue.fix.label ?? t('Fix')); fix.type = 'button'; fix.disabled = ctx.busy();
    fix.onclick = async () => { await ctx.edit(issue.fix.operations, issue.fix.label ?? issue.code); W.report = null; renderWatch(); };
    acts.append(fix);
    if (issue.fix.auto === 'creative') acts.append(el('small', 'muted', t('your call')));
  }
  if (acts.childElementCount) li.append(acts);
  return li;
}

export function renderWatch() {
  if (!ctx) return;
  const p = ctx.state.project, root = $('watch-result'); if (!root) return;
  const running = p?.watch?.status === 'running' && ['rendering', 'previewing'].includes(p.status);
  const has = videos(p).length > 0, locked = ctx.busy() || W.loading || !p || !ctx.state.clips.length;
  $('watch-run').disabled = locked || !has;
  $('watch-run').title = has ? '' : t('Render a preview first, or use Watch and fix.');
  $('watch-fix').disabled = locked;
  if (!p) { root.replaceChildren(); return; }
  if (W.loading && !running) { root.replaceChildren(el('p', 'muted', t('Watching the render…'))); return; }
  if (running) { root.replaceChildren(el('p', 'muted', p.message || t('Watching the render…'))); return; }
  if (p.watch?.status === 'done' && !W.report) void loadLoop();
  const nodes = [];
  const verdict = (r, title) => { const head = el('div', 'watch-verdict'); head.append(el('strong', `watch-grade ${r.grade === 'C' || r.grade === 'B' ? 'mid' : 'good'}`, r.grade), el('span', '', `${title} · ${r.score}/100 · ${t('{e} errors, {w} warnings, {tp} tips', { e: r.errors, w: r.warnings, tp: r.tips })}`)); return head; };
  if (W.report) {
    const r = W.report;
    nodes.push(verdict(r, t('This render')));
    if (r.watched) nodes.push(el('p', 'help', t('Measured: {f} frames, {x} of {xt} texts, {c} of {ct} captions, {s} s of sound.', { f: r.watched.frames, x: r.watched.texts.measured, xt: r.watched.texts.total, c: r.watched.captions.measured, ct: r.watched.captions.total, s: r.watched.audioSeconds })));
    if (r.watched?.coverage && r.watched.coverage.percent < 100) nodes.push(el('p', 'help warn', t('{p} % of what is on screen was measured: {n} of {m} texts, titles and captions.', { p: r.watched.coverage.percent, n: r.watched.coverage.measured, m: r.watched.coverage.onScreen })));
    const list = el('ol', 'issues'); list.id = 'watch-issues';
    const shown = r.issues.filter(i => !i.intended);
    list.replaceChildren(...(shown.length ? shown.map(issueItem) : [el('li', 'issue-item ok', t('✓ Nothing found in this render.'))]));
    nodes.push(list);
    if (r.issueCount > r.issues.length) nodes.push(el('p', 'help', t('{n} more in studio_watch.', { n: r.issueCount - r.issues.length })));
  } else if (W.loop) {
    const r = W.loop, head = el('div', 'watch-verdict');
    head.append(el('strong', 'watch-grade bad', `${r.before.grade} ${r.before.score}`), el('span', '', '→'), el('strong', `watch-grade ${r.after.grade === 'C' || r.after.grade === 'B' ? 'mid' : 'good'}`, `${r.after.grade} ${r.after.score}`),
      el('span', '', t('{n} fix(es) in {p} pass(es), {r} left', { n: r.fixed.length, p: r.passes.filter(x => x.pass > 0 && x.applied.length && !x.reverted).length, r: r.remainingCount })));
    nodes.push(head);
    if (W.sheet) { const img = el('img', 'watch-sheet'); img.id = 'watch-sheet'; img.alt = t('Before (top row) and after (bottom row), the same moments'); img.src = W.sheet; nodes.push(img); }
    if (r.fixed.length) { const done = el('ul', 'watch-fixed'); done.id = 'watch-fixed'; done.replaceChildren(...r.fixed.slice(0, 12).map(f => el('li', '', `${Number.isFinite(f.time) ? `${formatTime(f.time, 1)} · ` : ''}${f.fix}`))); nodes.push(done); }
    if (r.remaining.length) { const list = el('ol', 'issues'); list.id = 'watch-issues'; list.replaceChildren(...r.remaining.slice(0, 20).map(issueItem)); nodes.push(el('p', 'help', t('Left for you to judge:')), list); }
    if (r.revisionAfter !== r.revisionBefore) nodes.push(el('p', 'help', t('Every pass is a step in History; restore revision {n} to undo the whole loop.', { n: r.revisionBefore })));
  } else if (p.watch?.status === 'done' && p.watch.summary) nodes.push(el('p', 'muted', p.watch.summary));
  else if (['failed', 'interrupted', 'stopped'].includes(p.watch?.status)) {
    // a loop that stopped half way: say so, and how to undo the passes it already applied
    nodes.push(el('p', 'help', p.watch.status === 'failed' ? t('The finish loop failed: {e}', { e: p.watch.error ?? '' }) : p.watch.status === 'stopped' ? t('The finish loop was stopped.') : t('The finish loop was cut off by a restart.')));
    if (p.watch.undo) nodes.push(el('p', 'help', t('The passes it applied are steps in History; restore revision {n} to undo them.', { n: p.watch.revisionBefore })));
  }
  root.replaceChildren(...nodes);
}

export function resetWatch() { W.report = null; W.loop = null; W.sheet = null; W.seen = null; W.loading = false; }
export function onTabWatch(tab) { if (tab === 'check') renderWatch(); }
export function initWatch(context) {
  ctx = context;
  $('watch-run').onclick = watchNow;
  $('watch-fix').onclick = fixNow;
}
