// The scopes of the editor on pictures whose answer is known.
import test from 'node:test';
import assert from 'node:assert/strict';
import { waveform, vectorscope, pictureStats, chroma, SKIN_ANGLE } from '../public/scopes.js';

const picture = (w, h, colour) => { const p = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) p.set([...colour(x / w, y / h), 255], (y * w + x) * 4); return p; };

test('waveform: a ramp from black to white is a rising line; every pixel is counted once', () => {
  const wave = waveform(picture(200, 20, x => [x * 255, x * 255, x * 255]), 200, 20, 100, 100);
  for (const c of [5, 50, 95]) { const column = wave.subarray(c * 100, c * 100 + 100); assert.ok(Math.abs(column.indexOf(Math.max(...column)) - c) <= 2, `column ${c}`); }
  assert.equal(wave.reduce((a, b) => a + b, 0), 4000);
});

test('vectorscope: grey is the middle, colours lie in their own direction, and skin of light and dark tones on one line', () => {
  const at = rgb => { const v = vectorscope(picture(4, 4, () => rgb), 120), i = v.indexOf(16); return [i % 120 - 60, 60 - Math.floor(i / 120)]; };
  const [gx, gy] = at([128, 128, 128]); assert.ok(Math.abs(gx) <= 1 && Math.abs(gy) <= 1);
  assert.ok(at([220, 30, 30])[1] > 25, 'red is up'); assert.ok(at([30, 30, 220])[0] > 25, 'blue is right');
  for (const skin of [[255, 219, 190], [224, 172, 128], [176, 122, 84], [110, 70, 46], [66, 42, 28]]) { const { cb, cr } = chroma(...skin), off = Math.abs(Math.atan2(cr, cb) - SKIN_ANGLE) * 180 / Math.PI; assert.ok(off < 12, `${skin}: ${off.toFixed(1)}° off`); }
});

test('numbers: crushed, blown out, the middle and the cast of the greys; no grey means no verdict', () => {
  const s = pictureStats(picture(100, 10, x => (x < 0.1 ? [0, 0, 0] : x < 0.3 ? [255, 255, 255] : [128, 128, 128])));
  assert.deepEqual([s.crushed, s.clipped, s.middle, s.cast], [10, 20, 50, 'none']);
  assert.equal(pictureStats(picture(10, 10, () => [138, 128, 116])).cast, 'warm'); assert.equal(pictureStats(picture(10, 10, () => [116, 128, 140])).cast, 'cool'); assert.equal(pictureStats(picture(10, 10, () => [122, 134, 122])).cast, 'green');
  assert.equal(pictureStats(picture(10, 10, () => [220, 20, 20])).cast, null);
});
