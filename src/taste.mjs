// Editing memory: what you keep changing after an automatic edit, so the next one starts there. Off until you turn it
// on, kept in one readable file in the data folder, never sent anywhere. It stores settings and numbers, no footage, names
// or words. One finished render of an edited auto-edit is one note; a preference needs three notes that mostly agree.
import { PLATFORMS } from './autoedit.mjs';

export const TASTE_KEYS = Object.freeze(['look', 'lookStrength', 'captionStyle', 'captionPosition', 'captionAnimation', 'captionCase', 'fadeIn', 'fadeOut', 'progressBar']);
const NEEDED = 3, AGREE = 0.7, KEEP = 200, RECENT = 12;
const r2 = v => Math.round(v * 100) / 100;
const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
export const emptyTaste = () => ({ schemaVersion: 1, enabled: false, notes: [] });

/** A stored file as it may be used: unknown or damaged parts are dropped, nothing is guessed. */
export function normalizeTaste(value) {
  const notes = Array.isArray(value?.notes) ? value.notes : [];
  return { schemaVersion: 1, enabled: value?.enabled === true, notes: notes.filter(n => n && PLATFORMS[n.platform] && n.kept && typeof n.kept === 'object').slice(-KEEP).map(n => ({ at: String(n.at ?? ''), project: String(n.project ?? ''), platform: n.platform,
    ...(Number.isFinite(n.pace) && n.pace > 0.1 && n.pace < 10 ? { pace: r2(n.pace) } : {}), ...(typeof n.version === 'string' ? { version: n.version.slice(0, 40) } : {}),
    kept: Object.fromEntries(TASTE_KEYS.filter(k => ['string', 'number', 'boolean'].includes(typeof n.kept[k])).map(k => [k, n.kept[k]])) })) };
}

/** What an automatic edit starts from; stored with it so a later look can tell what the person changed. */
export function startOf({ platform, options, averageShot, paceScale = 1, fixed = [] }) {
  return { platform, averageShot: r2(averageShot), paceScale, options: Object.fromEntries(TASTE_KEYS.filter(k => options[k] !== undefined && !fixed.includes(k)).map(k => [k, options[k]])) };
}

/** One note from a finished edit. The same project counts once: its newest render replaces the older note. */
export function addNote(taste, { project, start, options, averageShot, version = null, at = new Date().toISOString() }) {
  if (!start?.platform || !PLATFORMS[start.platform]) return taste;
  const before = taste.notes.find(n => n.project === project), kept = Object.fromEntries(Object.keys(start.options).filter(k => options[k] !== undefined).map(k => [k, options[k]]));
  const pace = start.averageShot > 0 && averageShot > 0 ? r2(averageShot / start.averageShot * start.paceScale) : undefined;
  const note = { at, project, platform: start.platform, ...(pace ? { pace } : {}), kept, ...(version ?? before?.version ? { version: version ?? before.version } : {}) };
  return { ...taste, notes: [...taste.notes.filter(n => n.project !== project), note].slice(-KEEP) };
}

/** The preferences that follow from the notes of one platform: [{key, value, usual, times, of}]. */
export function learned(taste, platform) {
  const rows = taste.notes.filter(n => n.platform === platform).slice(-RECENT), out = [], usual = PLATFORMS[platform]?.options ?? {};
  for (const key of TASTE_KEYS) {
    const values = rows.map(n => n.kept[key]).filter(v => v !== undefined); if (values.length < NEEDED) continue;
    const count = new Map(); for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
    const [value, times] = [...count].sort((a, b) => b[1] - a[1])[0];
    if (usual[key] !== undefined && value !== usual[key] && times >= NEEDED && times / values.length >= AGREE) out.push({ key, value, usual: usual[key], times, of: values.length });
  }
  const paces = rows.map(n => n.pace).filter(Number.isFinite);
  for (const [value, side] of [['longer', v => v > 1.15], ['shorter', v => v < 0.87]]) {
    const same = paces.filter(side); if (same.length >= NEEDED && same.length / paces.length >= AGREE) out.push({ key: 'pace', value: r2(Math.max(0.6, Math.min(1.7, median(same)))), meaning: `shots ${value} than usual`, usual: 1, times: same.length, of: paces.length });
  }
  return out;
}
export const learnedEverywhere = taste => Object.keys(PLATFORMS).flatMap(platform => learned(taste, platform).map(x => ({ platform, ...x })));

/** Forget one preference (key, or platform:key) by removing what it was learned from. */
export function forget(taste, name) {
  const [platform, key] = String(name).includes(':') ? String(name).split(':') : [null, String(name)];
  if (key !== 'pace' && key !== 'version' && !TASTE_KEYS.includes(key)) return null;
  return { ...taste, notes: taste.notes.map(n => { if (platform && n.platform !== platform) return n; const c = { ...n, kept: { ...n.kept } }; delete c.kept[key]; if (key === 'pace') delete c.pace; if (key === 'version') delete c.version; return c; })
    .filter(n => Object.keys(n.kept).length || n.pace || n.version) };
}
