// Director 0.17: scopes for colour work, and the editing memory you can see, change and switch off.
import { t } from './i18n.js';
import { waveform, vectorscope, pictureStats, SKIN_ANGLE } from './scopes.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
let ctx, memory = null, last = '';

// ------------------------------------------------------------------ scopes
const small = document.createElement('canvas'); small.width = 160; small.height = 90;
function paint(canvas, counts, w, h, place, colour) {
  const g = canvas.getContext('2d'), image = g.createImageData(canvas.width, canvas.height); let top = 0; for (const v of counts) if (v > top) top = v;
  for (let i = 0; i < counts.length; i++) { if (!counts[i]) continue; const [x, y] = place(i), k = (y * w + x) * 4, [r, gr, b] = colour(x, y); image.data[k] = r; image.data[k + 1] = gr; image.data[k + 2] = b; image.data[k + 3] = 60 + 195 * Math.min(1, Math.sqrt(counts[i] / top) * 1.6); }
  g.putImageData(image, 0, 0); return g;
}
function drawScopes() {
  const box = $('scopes'); if (!box?.open || !box.offsetParent) return;
  const v = ctx.player.video; if (!v?.videoWidth || v.readyState < 2) return;
  const key = `${v.currentSrc}|${v.currentTime.toFixed(3)}|${v.style.filter}`; if (key === last) return; last = key;
  const g = small.getContext('2d', { willReadFrequently: true }); g.filter = v.style.filter && v.style.filter !== 'none' ? v.style.filter : 'none';
  let pixels; try { g.drawImage(v, 0, 0, small.width, small.height); pixels = g.getImageData(0, 0, small.width, small.height).data; } catch { return; }
  const wave = $('scope-wave'), W = wave.width, H = wave.height, a = paint(wave, waveform(pixels, small.width, small.height, W, H), W, H, i => [Math.floor(i / H), H - 1 - i % H], () => [190, 240, 190]);
  a.strokeStyle = '#ffffff40'; a.fillStyle = '#ffffffa0'; a.font = '8px sans-serif';
  for (const p of [0, 25, 50, 75, 100]) { const y = Math.round((1 - p / 100) * (H - 1)) + 0.5; a.beginPath(); a.moveTo(0, y); a.lineTo(W, y); a.stroke(); if (p % 50 === 0) a.fillText(String(p), 2, Math.min(H - 2, Math.max(8, y - 2))); }
  const vec = $('scope-vector'), S = vec.width, c = paint(vec, vectorscope(pixels, S), S, S, i => [i % S, Math.floor(i / S)], (x, y) => { const cb = x / S - 0.5, cr = 0.5 - y / S; return [150 + 300 * cr, 150 - 120 * cr - 60 * cb, 150 + 300 * cb].map(n => Math.max(60, Math.min(255, n))); });
  c.strokeStyle = '#ffffff40'; c.beginPath(); c.arc(S / 2, S / 2, S * 0.375, 0, 7); c.moveTo(S / 2, 0); c.lineTo(S / 2, S); c.moveTo(0, S / 2); c.lineTo(S, S / 2); c.stroke();
  c.strokeStyle = '#ffcf9e'; c.beginPath(); c.moveTo(S / 2, S / 2); c.lineTo(S / 2 + Math.cos(SKIN_ANGLE) * S * 0.42, S / 2 - Math.sin(SKIN_ANGLE) * S * 0.42); c.stroke();
  const s = pictureStats(pixels), cast = { none: 'greys are neutral', warm: 'greys lean warm', cool: 'greys lean cool', green: 'greys lean green', magenta: 'greys lean magenta' }[s.cast];
  $('scope-text').textContent = [t('middle {n}%', { n: s.middle }), t('black {n}%', { n: s.crushed }), t('blown out {n}%', { n: s.clipped }), cast && t(cast)].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------ editing memory
const NAMES = { look: 'Look', lookStrength: 'Look strength', captionStyle: 'Caption style', captionPosition: 'Caption place', captionAnimation: 'Caption animation', captionCase: 'Caption capitals', fadeIn: 'Fade in', fadeOut: 'Fade out', progressBar: 'Progress bar', pace: 'Pace' };
async function remember(body) {
  try { memory = (await ctx.api('/api/studio/memory', body ? 'POST' : 'GET', body)).memory; renderMemory(); } catch (e) { if (body) ctx.toast(e.message); }
}
function renderMemory() {
  if (!memory || !$('memory-on')) return;
  $('memory-on').checked = memory.enabled; $('memory-clear').hidden = !memory.edits;
  $('memory-list').replaceChildren(...memory.learned.map(x => {
    const row = el('div', 'overlay-row memory-row'), b = el('button', 'ghost danger', '×'); b.type = 'button'; b.title = t('Forget this'); b.onclick = () => remember({ forget: `${x.platform}:${x.key}` });
    row.append(el('span', 'small', `${x.platform} · ${t(NAMES[x.key])}: ${x.key === 'pace' ? t(x.meaning) : x.value} · ${t('{a} of {b} edits', { a: x.times, b: x.of })}`), b); return row;
  }));
  $('memory-text').textContent = !memory.enabled ? t('Off: nothing is stored.') : memory.learned.length ? t('The next auto-edit starts from these. What you choose yourself always wins.') : t('Learning from {n} finished edit(s). A preference needs three that agree.', { n: memory.edits });
}
export function onTabCraft(tab) { if (tab === 'style') { remember(); last = ''; drawScopes(); } }
export function initCraft(context) {
  ctx = context; if (!$('scopes')) return;
  $('scopes').ontoggle = () => { last = ''; drawScopes(); };
  setInterval(drawScopes, 125);
  $('memory-on').onchange = () => remember({ set: $('memory-on').checked ? 'on' : 'off' });
  $('memory-clear').onclick = () => { if (confirm(t('Forget everything the studio learned from your edits?'))) remember({ set: 'clear' }); };
}
