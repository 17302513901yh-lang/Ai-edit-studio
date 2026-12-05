// Director 0.13 editor UI verification: split screen and green screen on layers, hidden areas (blur, pixelate, box)
// with their outline in the monitor, the waveform option, Dutch labels.
// Usage: node tools/verify-director13-ui.mjs <playwright-module> <browser-exe> <new-output-dir-under-data-root> <project-id-with-an-edit-and-two-sources>
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { DATA_ROOT, safeResolveWithin } from '../src/paths.mjs';
const [modulePath, browserPath, output, sourceProject] = process.argv.slice(2);
if (!sourceProject) throw new Error('Provide Playwright path, browser path, new output dir and a project ID.');
safeResolveWithin(DATA_ROOT, path.relative(DATA_ROOT, path.resolve(output)));
await fs.mkdir(output, { recursive: false });
const port = process.env.GAME_TRAILER_STUDIO_PORT || '32146';
const base = `http://127.0.0.1:${port}`;
const api = async (route, body) => { const r = await fetch(`${base}/api${route}`, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!r.ok) throw new Error(j.error?.message ?? r.status); return j; };
const playwright = await import(pathToFileURL(modulePath).href);
const chromium = playwright.chromium ?? playwright.default?.chromium;
const context = await chromium.launchPersistentContext(path.join(output, 'browser-profile'), { executablePath: browserPath, headless: true,
  viewport: { width: 1500, height: 950 }, args: ['--disable-background-networking', '--autoplay-policy=no-user-gesture-required'] });
const report = { checks: [], errors: [], externalRequests: [] };
const pass = name => { report.checks.push(name); console.error(`PASS ${name}`); };
const rev = page => page.locator('#revision').textContent().then(x => Number(x.replace(/\D/g, '')));
const revAbove = (page, r, timeout = 60000) => page.waitForFunction(v => Number(document.querySelector('#revision').textContent.replace(/\D/g, '')) > v, r, { timeout });
const saved = async (page, projectId) => { const r = await rev(page); await page.keyboard.press('Control+s'); await revAbove(page, r); return (await api(`/studio/projects/${projectId}`)).project; };
try {
  await context.route('**/*', route => { const url = new URL(route.request().url()); if (url.hostname === '127.0.0.1' && url.port === port) return route.continue(); report.externalRequests.push(url.origin); return route.abort(); });
  // A fresh copy with one picture-in-picture layer, so the check is repeatable and never touches the original.
  const copy = (await api(`/studio/projects/${sourceProject}/duplicate`, { name: 'UI check 0.13' })).project;
  const projectId = copy.id;
  assert.ok(copy.sources.length >= 2, 'the project needs two sources');
  await api(`/studio/projects/${projectId}/edit`, { revision: copy.revision, operations: [{ op: 'set_options', options: { overlays: [], regions: [], waveform: 'off' } },
    { op: 'add_overlay', sourceIndex: 1, start: 0, end: 2, at: 0.5, mode: 'pip', position: 'top-right' }] });
  const page = await context.newPage(); page.on('pageerror', e => report.errors.push(e.message)); page.on('dialog', d => d.accept());
  await page.goto(`${base}/#${projectId}`);
  await page.locator('#lane-video .clip').first().waitFor();
  await page.click('.right .tabs [data-tab="shot"]');   // layers and hidden areas belong to the whole edit: no shot has to be selected
  const row = page.locator('#overlay-list .overlay-row').first();
  await row.waitFor();
  const selects = row.locator('select');   // mode, position, size, sound, key

  // Split screen: the mode brings its own places, and the corner is replaced by a half.
  assert.deepEqual(await selects.nth(1).locator('option').evaluateAll(n => n.map(o => o.value)), ['top-right', 'top-left', 'bottom-right', 'bottom-left', 'center']);
  await selects.nth(0).selectOption('split');
  assert.deepEqual(await page.locator('#overlay-list .overlay-row').first().locator('select').nth(1).locator('option').evaluateAll(n => n.map(o => o.value)), ['left', 'right', 'top', 'bottom']);
  await page.locator('#overlay-list .overlay-row').first().locator('select').nth(1).selectOption('left');
  let p = await saved(page, projectId);
  assert.deepEqual([p.options.overlays[0].mode, p.options.overlays[0].position], ['split', 'left']);
  pass('split screen: mode and half are chosen in the layer row and saved');

  // The monitor shows the layer on its half (a click on the row jumps to the layer).
  await page.locator('#overlay-list .overlay-row .muted').first().click();
  await page.waitForFunction(() => { const n = document.querySelector('#stage-layer'); return n && !n.hidden && /split left/.test(n.className); }, null, { timeout: 8000 });
  pass('monitor previews the split half');

  // Green screen.
  await page.locator('#overlay-list .overlay-row').first().locator('select').nth(4).selectOption('#00ff00');
  p = await saved(page, projectId);
  assert.equal(p.options.overlays[0].key, '#00ff00'); assert.equal(p.options.overlays[0].keySimilarity, 0.3);
  // The monitor keys the layer live: the green of the layer is transparent on the canvas.
  await page.locator('#overlay-list .overlay-row .muted').first().click();
  const clear = await page.waitForFunction(() => {
    const c = document.querySelector('#stage-key'); if (!c || c.hidden || !c.width) return null;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] === 0) n++;
    return n > 0 ? n / (d.length / 4) : null;
  }, null, { timeout: 15000 }).then(h => h.jsonValue());
  assert.ok(clear > 0.3, `share of transparent pixels ${clear}`);
  pass('green screen is keyed live in the monitor');
  await page.locator('#overlay-list .overlay-row').first().locator('select').nth(4).selectOption('');
  p = await saved(page, projectId);
  assert.equal(p.options.overlays[0].key, undefined);
  // Back to picture-in-picture gives a corner again.
  await page.locator('#overlay-list .overlay-row').first().locator('select').nth(0).selectOption('pip');
  p = await saved(page, projectId);
  assert.deepEqual([p.options.overlays[0].mode, p.options.overlays[0].position], ['pip', 'top-right']);
  pass('green screen key is set and removed; leaving split restores a corner');

  // Hidden areas.
  assert.match(await page.locator('#region-list').textContent(), /Nothing is hidden|Er is niets verborgen/);
  await page.click('#region-add');
  const region = page.locator('#region-list .region-row').first();
  await region.waitFor();
  const numbers = () => page.locator('#region-list .region-row').first().locator('input[type=number]');   // left, top, width, height, from, to
  await numbers().nth(0).fill('10'); await numbers().nth(0).dispatchEvent('change');
  await numbers().nth(2).fill('95'); await numbers().nth(2).dispatchEvent('change');   // too wide for left 10 %: kept inside the frame
  await page.locator('#region-list .region-row').first().locator('select').selectOption('pixelate');
  p = await saved(page, projectId);
  const g = p.options.regions[0];
  assert.deepEqual([g.x, g.w, g.mode], [0.1, 0.9, 'pixelate']); assert.ok(g.end > g.start);
  await numbers().nth(0).fill('250'); await numbers().nth(0).dispatchEvent('change');   // refused, not stored
  assert.equal(await numbers().nth(0).inputValue(), '10');
  // Outline in the monitor while the playhead is inside the range.
  await page.locator('#region-list .region-row .muted').first().click();
  await page.locator('#stage-regions i.pixelate').waitFor({ timeout: 5000 });
  const box = await page.locator('#stage-regions i').first().evaluate(n => [n.style.left, n.style.width]);
  assert.deepEqual(box, ['10%', '90%']);
  // Drag in the monitor: narrow it with the numbers first, then move it by 20 % of the frame width.
  await numbers().nth(2).fill('30'); await numbers().nth(2).dispatchEvent('change');
  const handle = page.locator('#stage-regions i').first(), frame = await page.locator('#stage-regions').boundingBox(), at = await handle.boundingBox();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2); await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 + frame.width * 0.2, at.y + at.height / 2 + frame.height * 0.1, { steps: 6 }); await page.mouse.up();
  p = await saved(page, projectId);
  assert.ok(Math.abs(p.options.regions[0].x - 0.3) < 0.02 && Math.abs(p.options.regions[0].w - 0.3) < 0.005, JSON.stringify(p.options.regions[0]));
  const corner = await page.locator('#stage-regions i b').first().boundingBox();
  await page.mouse.move(corner.x + 5, corner.y + 5); await page.mouse.down();
  await page.mouse.move(corner.x + 5 + frame.width * 0.1, corner.y + 5, { steps: 4 }); await page.mouse.up();
  p = await saved(page, projectId);
  assert.ok(Math.abs(p.options.regions[0].w - 0.4) < 0.02, JSON.stringify(p.options.regions[0]));
  pass('hidden area is moved and resized by dragging in the monitor');
  await page.locator('#region-list .region-row').first().locator('button.danger').click();
  p = await saved(page, projectId);
  assert.deepEqual(p.options.regions, []); assert.equal(await page.locator('#stage-regions i').count(), 0);
  pass('hidden area: add, place (kept inside the frame), mode, outline in the monitor, remove');

  // Waveform.
  await page.click('.right .tabs [data-tab="audio"]');
  await page.selectOption('#waveform', 'bottom');
  p = await saved(page, projectId);
  assert.equal(p.options.waveform, 'bottom');
  pass('waveform option saves');

  // Dutch.
  await page.evaluate(() => localStorage.setItem('studio-lang', 'nl')); await page.reload();
  await page.locator('#lane-video .clip').first().waitFor();
  await page.click('.right .tabs [data-tab="shot"]');
  assert.equal((await page.locator('#region-add').textContent()).trim(), 'Gebied verbergen bij afspeelkop');
  assert.ok((await page.locator('#overlay-list select').first().locator('option').allTextContents()).includes('Split screen (helft van het beeld)'));
  pass('Dutch labels');

  await page.screenshot({ path: path.join(output, 'editor-013.png') });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.externalRequests, []);
  await api(`/studio/projects/${projectId}`).catch(() => {});
} finally {
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await context.close();
}
console.log(JSON.stringify({ ok: true, checks: report.checks.length }));
