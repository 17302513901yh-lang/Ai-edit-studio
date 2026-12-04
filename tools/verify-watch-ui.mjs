// Editor UI verification of "Watch the render" (Check tab): the report of a finished finish loop with its
// before/after sheet, watching the last render, and the layout at 1280 px.
// Usage: node tools/verify-watch-ui.mjs <playwright-module> <browser-exe|-> <new-output-dir-under-data-root> <id of a project on which studio_watch {action:"fix"} has finished>
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DATA_ROOT, safeResolveWithin } from '../src/paths.mjs';
const [modulePath, browserPath, output, projectId] = process.argv.slice(2);
if (!projectId) throw new Error('Provide Playwright path, browser path (or -), new output dir and a project ID.');
safeResolveWithin(DATA_ROOT, path.relative(DATA_ROOT, path.resolve(output)));
await fs.mkdir(output, { recursive: false });
const port = process.env.GAME_TRAILER_STUDIO_PORT || '32146';
const base = `http://127.0.0.1:${port}`;
const playwright = createRequire(import.meta.url)(modulePath);
const chromium = playwright.chromium ?? playwright.default?.chromium;
const context = await chromium.launchPersistentContext(path.join(output, 'browser-profile'), { ...(browserPath && browserPath !== '-' ? { executablePath: browserPath } : {}), headless: true,
  viewport: { width: 1280, height: 900 }, locale: 'en-US', args: ['--disable-background-networking'] });
const report = { checks: [], errors: [], externalRequests: [] };
const pass = name => { report.checks.push(name); console.error(`PASS ${name}`); };
try {
  await context.route('**/*', route => { const url = new URL(route.request().url()); if (url.hostname === '127.0.0.1' && url.port === port) return route.continue(); report.externalRequests.push(url.origin); return route.abort(); });
  const page = await context.newPage(); page.on('pageerror', e => report.errors.push(e.message)); page.on('dialog', d => d.accept());
  await page.goto(`${base}/#${projectId}`);
  await page.locator('#lane-video .clip').first().waitFor();
  await page.click('.right .tabs [data-tab="check"]');
  await page.locator('#watch-fix').waitFor();
  assert.equal(await page.locator('#watch-platform option').count(), 11);
  pass('the Check tab has the "Watch the render" controls');

  // The finished loop: before → after, the sheet, what was fixed.
  await page.locator('#watch-sheet').waitFor({ timeout: 20000 });
  const sheet = await page.locator('#watch-sheet').evaluate(img => new Promise(done => { const ok = () => done({ w: img.naturalWidth, h: img.naturalHeight }); if (img.complete) ok(); else img.onload = ok; }));
  assert.ok(sheet.w >= 360 && sheet.h >= 180, `sheet ${sheet.w}x${sheet.h}`);
  const verdict = await page.locator('.watch-verdict').first().textContent();
  assert.match(verdict, /[ABC]+ \d+→A{1,3} \d+\d+ fix\(es\) in \d+ pass\(es\), \d+ left/);
  assert.ok(await page.locator('#watch-fixed li').count() >= 1);
  pass(`the finished loop is shown with its before/after sheet (${verdict.trim()})`);
  await page.locator('#watch-result').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'watch-loop.png') });

  // Watch the last render: a verdict and issues with a "Go to" button.
  await page.selectOption('#watch-platform', 'tiktok');
  await page.click('#watch-run');
  await page.locator('#watch-issues .issue-item').first().waitFor({ timeout: 120000 });
  assert.match(await page.locator('.watch-verdict').first().textContent(), /This render · \d+\/100/);
  assert.match(await page.locator('#watch-result .help').first().textContent(), /Measured: \d+ frames, \d+ of \d+ texts/);
  pass('watching the last render lists what was measured and the issues');
  // Nothing spills out of the side panel at 1280 px.
  const overflow = await page.evaluate(() => { const panel = document.querySelector('.right'), r = panel.getBoundingClientRect();
    return [...panel.querySelectorAll('#watch-result *, #watch-run, #watch-fix, #watch-platform')].filter(n => { const b = n.getBoundingClientRect(); return b.width && (b.right > r.right + 1 || b.left < r.left - 1); }).length; });
  assert.equal(overflow, 0, 'nothing overflows the panel');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal page scroll');
  pass('layout holds at 1280 px');
  await page.locator('#watch-result').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(output, 'watch-report.png') });
  assert.deepEqual(report.errors, []); assert.deepEqual(report.externalRequests, []);
  pass('no page errors, no external requests');
} finally {
  await context.close();
  await fs.writeFile(path.join(output, 'watch-ui-report.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
