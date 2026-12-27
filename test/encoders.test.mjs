// Which encoder a render uses: hardware only when it works here, and never a failed render because of the choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aes-enc-'));
process.env.GAME_TRAILER_STUDIO_DATA_ROOT = root;
process.env.GAME_TRAILER_STUDIO_ALLOW_CUSTOM_DRIVE = '1';
delete process.env.GAME_TRAILER_STUDIO_SOFTWARE;
const { encoderOptions, encoderChoice, hardwareEncoders, inspectFfmpeg, findFfmpegTools, HARDWARE_ENCODERS, probeMedia } = await import('../src/ffmpeg.mjs');
const studio = await import('../src/studio.mjs');
const tools = (() => { try { return findFfmpegTools(); } catch { return {}; } })();
const skip = tools.ffmpeg ? false : 'FFmpeg is not installed';

test('encoders: the choice is read strictly, and every encoder has options by quality and by size', () => {
  assert.equal(encoderChoice({}), 'auto'); assert.equal(encoderChoice({ AI_EDIT_STUDIO_ENCODER: ' AMF ' }), 'amf'); assert.equal(encoderChoice({ AI_EDIT_STUDIO_ENCODER: 'h264_amf; rm' }), 'auto');
  for (const id of [...Object.keys(HARDWARE_ENCODERS), 'libx264']) {
    const quality = encoderOptions(id, { preview: true }), size = encoderOptions(id, { kbps: 900 });
    assert.equal(quality[1], HARDWARE_ENCODERS[id]?.codec ?? 'libx264'); assert.equal(size[size.indexOf('-maxrate') + 1], '900k'); assert.ok(size.every(v => typeof v === 'string'));
    if (id !== 'nvenc') assert.ok(!quality.includes('-maxrate'));
  }
});

test('encoders: what is reported as working renders a real file; a choice that does not work falls back and says so', { skip, timeout: 300_000 }, async () => {
  const rows = await hardwareEncoders(tools), working = rows.filter(r => r.works).map(r => r.id), broken = Object.keys(HARDWARE_ENCODERS).find(id => id !== 'nvenc' && !working.includes(id));
  const file = path.join(root, 'a.mp4'); assert.equal(spawnSync(tools.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]).status, 0);
  const p = await studio.createProject({ name: 'Encoders', inputs: [file] }), saved = await studio.saveProject(p.id, { revision: 1, clips: [{ sourceIndex: 0, start: 0, end: 2 }] });
  try {
    for (const id of [...working, broken, 'software'].filter(Boolean)) {
      process.env.AI_EDIT_STUDIO_ENCODER = id;
      await studio.exportProject(p.id, { revision: saved.revision, formats: ['hd'] }); const { project: done } = await studio.waitProject(p.id, { timeoutSeconds: 120 }); assert.equal(done.status, 'ready', `${id}: ${done.message}`);
      const made = done.exports.at(-1), info = await probeMedia(made.output); assert.equal(info.video.codec, 'h264'); assert.ok(Math.abs(info.duration - 2) < 0.1);
      assert.equal(made.encoder, working.includes(id) ? HARDWARE_ENCODERS[id].codec : 'libx264', id);
      if (id === broken) assert.ok(made.warnings.some(w => w.includes(`${HARDWARE_ENCODERS[id].name} was chosen but does not work here`)), JSON.stringify(made.warnings));
      if (id === 'software') assert.ok(!made.warnings.some(w => /NVENC/.test(w)));
    }
  } finally { delete process.env.AI_EDIT_STUDIO_ENCODER; }
  const auto = await inspectFfmpeg({ tools }); assert.equal(auto.encoder, working.includes('nvenc') ? 'nvenc' : 'libx264');
});

test.after(() => fs.rm(root, { recursive: true, force: true }).catch(() => {}));
