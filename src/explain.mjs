// Why is this shot here? What is known about every cut, kept apart by where it comes from:
//  - `by`: the revision that made the shot what it is (author, summary) — a fact from the history;
//  - `rule`: the rule an automatic edit used to pick it — recorded when it was made, never guessed afterwards;
//  - `measured`: how the footage compares with the rest of its own recording, and where the cut falls.
// Nothing here says whether the shot is good, and a missing measurement is left out instead of filled in.
import { layout } from '../public/edit-ops.js';
import { clipEnergy } from '../public/insights.js';

const r2 = n => Math.round(n * 100) / 100;
const STEP = 0.5;

/** Share of all equally long stretches of the same recording that are weaker (0–100), or null without a comparison. */
export function rankInSource(series, black, start, end) {
  const n = Math.max(1, Math.round((end - start) / STEP)), i0 = Math.min(Math.floor(start / STEP + 1e-6), series.length - n);
  if (series.length < n * 3 || i0 < 0) return null; // a shot that is most of its recording has nothing to compare with
  const value = i => { let s = 0, k = 0; for (let j = i; j < i + n; j++) if (series[j] != null) { s += series[j]; k++; } return k ? s / k : null; };
  const own = value(i0); if (own === null) return null;
  let weaker = 0, equal = 0, all = 0;
  for (let i = 0; i + n <= series.length; i++) {
    if (i === i0 || black?.slice(i, i + n).some(Boolean)) continue;
    const v = value(i); if (v === null) continue;
    all++; if (v < own - 1e-9) weaker++; else if (Math.abs(v - own) <= 1e-9) equal++;
  }
  return all ? Math.round(100 * (weaker + equal / 2) / all) : null;
}

/** The spoken word a source second falls in (at least 60 ms from both of its edges), or null. */
const wordAt = (words, t) => words?.find(w => t > w.start + 0.06 && t < w.end - 0.06) ?? null;
const near = (times, t, max) => { let best = null; for (const x of times ?? []) if (Math.abs(x - t) <= max && (best === null || Math.abs(x - t) < Math.abs(best - t))) best = x; return best; };

/**
 * revisions: [{revision, author, summary, at, clips}] from new to old, as far back as was read. The origin of a shot
 * is the oldest revision in an unbroken row that has it with the same footage.
 */
export function originOf(clip, revisions) {
  let origin = null;
  for (const r of revisions) {
    const same = r.clips?.find(c => c.id === clip.id);
    if (!same || same.sourceIndex !== clip.sourceIndex || Math.abs(same.start - clip.start) > 0.0015 || Math.abs(same.end - clip.end) > 0.0015) break;
    origin = { revision: r.revision, author: r.author, summary: r.summary, at: r.at };
  }
  return origin;
}

export function explainClips({ clips, sources, curves = null, beats = [], transcripts = {}, revisions = [], reasons = {} }) {
  return layout(clips).map((row, i) => {
    const source = sources[row.sourceIndex], curve = curves?.[row.sourceIndex], words = transcripts[row.sourceIndex]?.words;
    const why = {}, says = [];
    const by = originOf(row, revisions); if (by) why.by = by;
    if (reasons[row.id]) { why.rule = reasons[row.id]; says.push(reasons[row.id]); }
    const measured = {};
    if (curve && !source?.still && (source.motion?.length || source.audio?.length)) {
      const rank = rankInSource(curve.energy, curve.black, row.start, row.end), motion = source.motion?.length ? rankInSource(curve.motion, curve.black, row.start, row.end) : null, loud = source.audio?.length ? rankInSource(curve.loudness, curve.black, row.start, row.end) : null;
      measured.energy = Math.round(100 * clipEnergy(curves, row));
      if (rank !== null) { measured.strongerThanPercent = rank; says.push(`more motion and sound than ${rank} % of the equally long parts of ${source.name}`); }
      if (motion !== null) measured.motionRank = motion; if (loud !== null) measured.loudnessRank = loud;
    }
    // where the cut into this shot falls: in the footage, on the music, in the speech
    const cut = {};
    if (i || row.start > 0.05) {
      const scene = near(source?.scenes, row.start, 0.12); if (scene !== null) { cut.sceneChange = r2(scene); says.push('starts on a scene change of the footage'); }
      if (i && beats.length) { const beat = near(beats, row.timelineStart, 5); if (beat !== null) { cut.offBeatMs = Math.round(1000 * (row.timelineStart - beat)); if (Math.abs(cut.offBeatMs) <= 60) says.push('cut on the beat'); } }
      if (words?.length) { const word = wordAt(words, row.start); if (word) { cut.insideWord = word.text; says.push(`starts inside the word "${word.text}"`); } else cut.betweenWords = true; }
    }
    if (words?.length) {
      const said = words.filter(w => w.start < row.end - 0.05 && w.end > row.start + 0.05).map(w => w.text).join(' ').replace(/\s+/g, ' ').trim();
      if (said) measured.said = said.length > 120 ? `${said.slice(0, 117)}…` : said;
      const word = wordAt(words, row.end); if (word) { cut.endsInsideWord = word.text; says.push(`ends inside the word "${word.text}"`); }
    }
    if (Object.keys(cut).length) measured.cut = cut;
    if (Object.keys(measured).length) why.measured = measured;
    if (by) says.push(`since revision ${by.revision} by ${by.author}: ${by.summary}`);
    why.text = says.length ? `${says[0][0].toUpperCase()}${says[0].slice(1)}${says.slice(1).map(x => `; ${x}`).join('')}.` : 'Nothing is recorded or measured about this shot.';
    return { id: row.id, why };
  });
}
