// Stop and resume: a running job ends within seconds, finished files stay, and resume makes only what is left.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-jobs-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
process.env.GAME_TRAILER_STUDIO_SOFTWARE = '1';
const { runProcess, runInJob, endWithJob } = await import('../src/process.mjs');
const { findFfmpegTools } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const { compactProject, callAgentTool } = await import('../src/agent-tools.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const partials = async dir => (await fs.readdir(dir, { recursive: true }).catch(() => [])).filter(n => /\.partial(\.|$)/.test(n));
const until = async (check, ms = 60_000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error('timed out'); await sleep(20); } };

let file;
async function project({ seconds = 8, shot = 4, options = {} } = {}) {
  file ??= path.join(root, 'moving.mp4');
  if (!(await fs.stat(file).catch(() => null))) {
    const made = spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=42', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=42', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
    assert.equal(made.status, 0, String(made.stderr));
  }
  const p = await studio.createProject({ name: 'Jobs', inputs: [file], options });
  const clips = []; for (let t = 0; t < seconds; t += shot) clips.push({ sourceIndex: 0, start: t, end: t + shot });
  return studio.saveProject(p.id, { revision: 1, clips });
}

test('a stop reaches every process of a job, also the ones spawned deep inside it, and nothing outside it', { skip }, async () => {
  const controller = new AbortController();
  const args = ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=d=30', '-f', 'null', '-'];
  const outside = runProcess(tools.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=d=1', '-f', 'null', '-']);
  const { spawn } = await import('node:child_process');
  const inside = runInJob(controller.signal, async () => {
    const own = endWithJob(spawn(tools.ffmpeg, args));
    const closed = new Promise(r => own.once('close', r));
    await assert.rejects(runProcess(tools.ffmpeg, args), { code: 'JOB_STOPPED' });
    await closed; assert.equal(own.stoppedByJob, true);
    await assert.rejects(runProcess(tools.ffmpeg, args), { code: 'JOB_STOPPED' }, 'nothing new starts after the stop');
  });
  await sleep(300);
  const t = Date.now(); controller.abort(); await inside;
  assert.ok(Date.now() - t < 4000, 'stopped quickly');
  assert.equal((await outside).code, 0, 'a process outside the job is not touched');
});

test('stop keeps the finished files and leaves no half files; resume renders only the rest', { skip }, async () => {
  const p = await project();
  await studio.exportProject(p.id, { revision: p.revision, formats: ['hd', 'square720', 'vertical720'] });
  await assert.rejects(studio.resumeJob(p.id), { code: 'PROJECT_BUSY' });
  await until(async () => (await studio.getProject(p.id)).exports.length === 1);
  const listed = studio.listQueue();
  assert.equal(listed.running.projectId, p.id); assert.equal(listed.running.kind, 'export');
  await sleep(150);
  const t = Date.now(), stopped = await studio.stopJob(p.id);
  assert.ok(Date.now() - t < 6000);
  assert.equal(stopped.stopped, true); assert.equal(stopped.resumable, true);
  assert.equal(stopped.project.status, 'stopped'); assert.equal(stopped.project.errorCode, undefined, 'a stop is not an error');
  assert.match(stopped.project.message, /1 of 3 file\(s\) finished and kept/);
  assert.equal(compactProject(stopped.project).job.status, 'stopped');
  const first = stopped.project.exports[0];
  assert.ok((await fs.stat(first.output)).size > 1000);
  assert.deepEqual(await partials(path.join(root, 'studio', 'projects', p.id)), []);
  await assert.rejects(studio.stopJob(p.id), { code: 'NOTHING_RUNNING' });
  const resumed = await studio.resumeJob(p.id);
  assert.deepEqual(resumed.remaining, ['square720', 'vertical720']); assert.deepEqual(resumed.kept, ['hd']);
  const done = await studio.waitProject(p.id, { timeoutSeconds: 200 });
  assert.equal(done.project.status, 'ready', done.project.message);
  assert.deepEqual(done.project.exports.map(e => e.format), ['hd', 'square720', 'vertical720']);
  assert.equal(done.project.exports[0].id, first.id, 'the finished file was not made again');
  assert.equal(done.project.revision, p.revision, 'stop and resume do not change the edit');
  await assert.rejects(studio.resumeJob(p.id), { code: 'NOTHING_TO_RESUME' });
});

test('a long edit resumes from its encoded segments, and the result has the same frames as a render without a stop', { skip }, async () => {
  const options = { segmentedRender: 'on' };
  const clean = await project({ seconds: 40, shot: 0.5, options }), cut = await project({ seconds: 40, shot: 0.5, options });
  await studio.exportProject(clean.id, { revision: clean.revision, preview: true });
  const whole = (await studio.waitProject(clean.id, { timeoutSeconds: 200 })).project.exports[0];
  assert.ok(whole.segments.count >= 2, `segments: ${JSON.stringify(whole.segments)}`);
  await studio.exportProject(cut.id, { revision: cut.revision, preview: true });
  const cache = path.join(root, 'studio', 'projects', cut.id, 'render-cache');
  await until(async () => (await fs.readdir(cache).catch(() => [])).filter(n => /^[0-9a-f]+\.wav$/.test(n)).length >= 1);
  assert.equal((await studio.stopJob(cut.id)).project.status, 'stopped');
  await studio.resumeJob(cut.id);
  const resumed = (await studio.waitProject(cut.id, { timeoutSeconds: 200 })).project;
  assert.equal(resumed.status, 'ready', resumed.message);
  assert.ok(resumed.exports[0].segments.reused >= 1, 'at least one segment came from before the stop');
  const hash = f => String(spawnSync(tools.ffmpeg, ['-v', 'error', '-i', f, '-map', '0:v', '-f', 'framemd5', '-']).stdout).split('\n').filter(l => /^0,/.test(l)).map(l => l.split(',').at(-1).trim());
  assert.deepEqual(hash(resumed.exports[0].output), hash(whole.output));
});

test('a render cut off by a crash is resumable, half files are cleaned, and a changed edit is refused', { skip }, async () => {
  const p = await project({ seconds: 8 });
  // what a killed server leaves behind: a project file that says "rendering", one finished format, a half file
  const dir = path.join(root, 'studio', 'projects', p.id), run = path.join(dir, 'renders', 'dead');
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  await fs.mkdir(run, { recursive: true }); await fs.writeFile(path.join(run, '.square720.x.partial.mp4'), 'half');
  Object.assign(saved, { id: p.id, status: 'rendering', job: { id: 'x', kind: 'export', status: 'running', revision: saved.revision, startedAt, request: { formats: ['hd', 'square720'], preview: false } },
    exports: [{ id: 'done', format: 'hd', revision: saved.revision, output: file, createdAt: new Date().toISOString() }] });
  const id = '00000000-0000-4000-8000-000000000001', copy = path.join(root, 'studio', 'projects', id);
  await fs.cp(dir, copy, { recursive: true }); saved.id = id; await fs.writeFile(path.join(copy, 'project.json'), JSON.stringify(saved));
  const opened = await studio.getProject(id);
  assert.equal(opened.status, 'interrupted'); assert.equal(opened.job.status, 'interrupted'); assert.match(opened.message, /resume/);
  assert.deepEqual((await studio.resumeJob(id)).remaining, ['square720']);
  const done = (await studio.waitProject(id, { timeoutSeconds: 200 })).project;
  assert.equal(done.status, 'ready', done.message); assert.deepEqual(done.exports.map(e => e.format), ['hd', 'square720']);
  assert.deepEqual(await partials(copy), []);

  await studio.exportProject(p.id, { revision: p.revision, formats: ['landscape'] });
  await sleep(200); await studio.stopJob(p.id);
  const edited = await studio.editProject(p.id, { revision: p.revision, operations: [{ op: 'delete', clip: 0 }] });
  assert.equal(edited.project.revision, p.revision + 1);
  await assert.rejects(studio.resumeJob(p.id), { code: 'EDIT_CHANGED' });
});

test('stop during an analysis leaves the old state; a waiting job is taken out of the queue; the tool names what is missing', { skip }, async () => {
  const a = await project({ seconds: 8 }), b = await project({ seconds: 8 });
  await studio.analyzeProject(a.id, { revision: a.revision });
  const queued = await studio.exportProject(b.id, { revision: b.revision, formats: ['hd'], queue: true });
  assert.equal(queued.job.position, 1);
  assert.equal((await studio.stopJob(b.id)).cancelled, queued.job.id);
  const stopped = await studio.stopJob(a.id);
  assert.equal(stopped.project.status, 'stopped'); assert.equal(stopped.project.revision, a.revision); assert.equal(stopped.project.plan.clips.length, 2);
  await studio.resumeJob(a.id);
  const done = (await studio.waitProject(a.id, { timeoutSeconds: 100 })).project;
  assert.equal(done.status, 'ready', done.message); assert.equal(done.analyzed, true);
  const api = async () => ({ ok: true, service: 'AI Edit Studio', version: '0.15.0' });
  await assert.rejects(callAgentTool('studio_queue', { action: 'stop' }, api), /stop needs projectId/);
  await assert.rejects(callAgentTool('studio_queue', { action: 'cancel' }, api), /cancel needs jobId/);
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
