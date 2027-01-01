import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { runShoot } from '../lib/adapter.mjs';
import { readAssets } from '../lib/assets.mjs';
import { checkEdit, renderRun } from '../lib/cut.mjs';
import { find } from '../lib/library.mjs';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { createRun } from '../lib/run-record.mjs';
import { expand } from '../lib/shotlist.mjs';
import { entry, preset } from '../lib/specs.mjs';
import { checkVideo, loudness, toolPath } from '../lib/validate-video.mjs';
import { tmpDir } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'sl-cut.mjs');

// Two short frame runs are enough: a long cut repeats a clip.
const SHOTS = [
  { id: 'play', scene: 'harvest', use: 'video', interface: 'on', order: 1, seconds: 4, settings: { presets: ['preview-phone'] }, sizes: [] },
  { id: 'calm', scene: 'pond', use: 'master', interface: 'off', order: 2, seconds: 5, settings: { presets: ['master-1x1'] }, sizes: [] },
];
const PREVIEW = preset('preview-phone', 'portrait').size;
const SQUARE = preset('master-1x1').size;

let shot;
async function app(cuts) {
  if (!shot) {
    const dir = path.join(tmpDir(), 'app');
    execFileSync(process.execPath, [path.join(ROOT, 'bin', 'sl-sample.mjs'), 'new', dir, '--profile', 'phone']);
    const { id, answers } = createRun(dir, { app: 'Sample App' });
    const list = expand({ run: id, mainTarget: 'phone', scenes: SHOTS }, { profile: loadProfile(dir), stores: answers.stores });
    writeFileSync(runPaths(dir, id).shotlist, JSON.stringify(list));
    const result = await runShoot(dir, id);
    assert.equal(result.error, null);
    assert.deepEqual(result.failed, []);
    shot = { dir, id };
  }
  const dir = path.join(tmpDir(), 'app');
  cpSync(shot.dir, dir, { recursive: true });
  writeEdit(dir, shot.id, cuts);
  return { dir, id: shot.id };
}
const writeEdit = (dir, id, cuts) => writeFileSync(runPaths(dir, id).edit, JSON.stringify({ cuts }));

// `seconds` of the four-second run, repeated as often as needed
function clips(source, seconds, each) {
  const out = [];
  for (let left = seconds; left > 0; left -= each) out.push({ source, in: 0, out: Math.min(each, left) });
  return out;
}
const music = { file: 'audio/theme.wav', gainDb: -6, fadeOut: 1 };
const preview = (seconds, extra = {}) => ({
  id: 'phone-1', preset: 'preview-phone', size: PREVIEW, clips: clips(`frames/play@${PREVIEW}`, seconds, 4),
  captions: [{ text: 'Grow your garden', from: 1, to: 3, place: 'top' }], music, ...extra,
});
const master = (extra = {}) => ({
  id: 'square', preset: 'master-1x1', size: SQUARE, clips: [{ source: `frames/calm@${SQUARE}`, in: 0, out: 5 }],
  captions: [], music, ...extra,
});
const cutFile = (dir, id, cut) => path.join(runPaths(dir, id).cutsDir, `${cut}.mp4`);

// Stand-ins for ffmpeg and ffprobe that only leave a note that they were called.
async function noTools(work) {
  const dir = tmpDir();
  const log = path.join(dir, 'calls.log');
  for (const name of ['ffmpeg', 'ffprobe']) {
    const file = path.join(dir, name);
    writeFileSync(file, `#!/bin/sh\necho ${name} >> '${log}'\nexit 1\n`);
    chmodSync(file, 0o755);
  }
  const before = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${before}`;
  try {
    assert.equal(toolPath('ffmpeg'), path.join(dir, 'ffmpeg'));
    await work();
  } finally {
    process.env.PATH = before;
  }
  return existsSync(log) ? readFileSync(log, 'utf8') : '';
}

test('a 16-second preview from sample frames passes the video validator and goes to the listing', async () => {
  const { dir, id } = await app([preview(16)]);
  const result = await renderRun(dir, id);
  const [cut] = result.cuts;
  assert.deepEqual(cut.problems, []);
  assert.equal(cut.ok, true);
  assert.ok(Math.abs(cut.seconds - 16) < 0.05, String(cut.seconds));
  assert.ok(cut.renderSeconds > 0);
  assert.equal(checkVideo(cutFile(dir, id, 'phone-1'), preset('preview-phone', 'portrait')).ok, true);
  assert.deepEqual(JSON.parse(readFileSync(runPaths(dir, id).cuts, 'utf8')), result);
  const file = 'apple/previews/en-US/01_phone-1.mp4';
  assert.ok(existsSync(path.join(appPaths(dir).listing, file)));
  assert.deepEqual(readAssets(dir).videos, [{ file, preset: 'preview-phone', orientation: 'portrait' }]);
  assert.deepEqual(find(dir, { kind: 'cut' }), []); // previews are store files, not library footage
});

test('a 31-second preview is refused before any rendering', async () => {
  const { dir, id } = await app([preview(31), master()]);
  let result;
  const calls = await noTools(async () => { result = await renderRun(dir, id); });
  assert.equal(calls, '');
  assert.deepEqual(result.cuts, []);
  assert.match(result.problems.join('\n'), /phone-1.*31 seconds.*15 to 30/);
  assert.equal(existsSync(runPaths(dir, id).cutsDir), false);
  assert.equal(existsSync(path.join(appPaths(dir).listing, 'apple', 'previews')), false);
});

test('a missing source is named', async () => {
  const { dir, id } = await app([preview(16, { clips: clips('frames/nowhere@886x1920', 16, 4) })]);
  const { ok, problems } = await checkEdit(dir, id);
  assert.equal(ok, false);
  assert.match(problems.join('\n'), /phone-1.*frames\/nowhere@886x1920/);
});

test('every other fault of an edit is found, all at once', async () => {
  const { dir, id } = await app([
    preview(16, {
      clips: [...clips(`frames/play@${PREVIEW}`, 16, 4), { source: `frames/play@${PREVIEW}`, in: 2, out: 2 },
        { source: `frames/play@${PREVIEW}`, in: 0, out: 9 }, { source: `frames/calm@${SQUARE}`, in: 0, out: 1 }],
      captions: [
        { text: 'Only $2.99', from: 1, to: 2, place: 'top' },
        { text: 'Out May 5', from: 3, to: 3, place: 'middle' },
        { text: 'Late', from: 20, to: 40, place: 'top' },
      ],
      music: { ...music, file: 'audio/none.wav' },
      voice: [{ file: '../outside.wav', at: 1 }],
    }),
    master({ size: PREVIEW }),
    { ...master(), id: 'bad id', preset: 'nothing' },
    { ...preview(16), id: 'tab', preset: 'preview-tablet' },
  ]);
  const text = (await checkEdit(dir, id)).problems.join('\n');
  for (const wanted of [/price/, /date/, /"middle"/, /"to" \(3\) must be after "from"/, /past the end/, /audio\/none\.wav/,
    /outside\.wav/, /"out" \(2\) must be at least a frame after "in"/, /120 frames|frame 00121/, new RegExp(`${SQUARE}.*${PREVIEW}|${PREVIEW}.*${SQUARE}`),
    /square.*size/, /bad id/, /"nothing"/, /tab.*tablet/]) {
    assert.match(text, wanted);
  }
});

test('the wide promo may not open on a blank picture', async () => {
  const { dir, id } = await app([]);
  const size = preset('promo-wide').size;
  const frames = path.join(runPaths(dir, id).shootDir, 'frames', `blank@${size}`);
  mkdirSync(frames, { recursive: true });
  const black = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: '#000000' } }).png().toBuffer();
  for (let i = 1; i <= 450; i++) writeFileSync(path.join(frames, `${String(i).padStart(5, '0')}.png`), black);
  writeEdit(dir, id, [{ id: 'promo', preset: 'promo-wide', size, clips: [{ source: `frames/blank@${size}`, in: 0, out: 15 }], captions: [] }]);
  assert.match((await checkEdit(dir, id)).problems.join('\n'), /promo.*blank/);
});

test('a house cut lands within the loudness tolerance and goes to the library', async () => {
  const { dir, id } = await app([master({ music: { ...music, gainDb: -30 }, voice: [{ file: 'audio/theme.wav', at: 2 }] })]);
  const [cut] = (await renderRun(dir, id)).cuts;
  assert.deepEqual(cut.problems, []);
  const { integratedLufs, toleranceLu, maxTruePeakDbtp } = entry('house-loudness');
  assert.ok(Math.abs(cut.measured.integratedLufs - integratedLufs) <= toleranceLu, String(cut.measured.integratedLufs));
  assert.ok(cut.measured.truePeakDbtp <= maxTruePeakDbtp, String(cut.measured.truePeakDbtp));
  const [kept] = find(dir, { kind: 'cut' });
  assert.equal(kept.scene, 'square');
  assert.equal(kept.size, SQUARE);
  assert.equal(kept.interface, 'off');
  assert.deepEqual(kept.tags, ['master-1x1']);
  assert.equal(kept.run, id);
});

test('a store preview with quiet music is brought to the house loudness too', async () => {
  const { dir, id } = await app([preview(15, { music: { ...music, gainDb: -30 }, captions: [] })]);
  const [cut] = (await renderRun(dir, id)).cuts;
  assert.deepEqual(cut.problems, []);
  const { integratedLufs, toleranceLu } = entry('house-loudness');
  const heard = loudness(cutFile(dir, id, 'phone-1')).integratedLufs;
  assert.ok(Math.abs(heard - integratedLufs) <= toleranceLu, `the preview is at ${heard} LUFS`);
});

test('a cut with no music or voice still gets a sound track and validates', async () => {
  const { dir, id } = await app([preview(15, { music: undefined, captions: [] })]);
  const [cut] = (await renderRun(dir, id)).cuts;
  assert.deepEqual(cut.problems, []);
  assert.equal(cut.measured.audioCodec, 'aac');
});

test('a redo leaves no stale preview file, and --only keeps the other cuts', async () => {
  const { dir, id } = await app([preview(15), master()]);
  await renderRun(dir, id);
  writeEdit(dir, id, [preview(15, { id: 'phone-new' }), master()]);
  const result = await renderRun(dir, id, { only: ['phone-new'] });
  assert.deepEqual(result.cuts.map((c) => c.id), ['phone-new', 'square']);
  const folder = path.join(appPaths(dir).listing, 'apple', 'previews', 'en-US');
  assert.deepEqual(readdirSync(folder), ['01_phone-new.mp4']);
  assert.deepEqual(readAssets(dir).videos.map((v) => v.file), ['apple/previews/en-US/01_phone-new.mp4']);
  assert.equal(existsSync(cutFile(dir, id, 'phone-1')), false);
  await assert.rejects(renderRun(dir, id, { only: ['nope'] }), /no cut "nope"/);
});

test('a caption appears only between its from and to', async () => {
  const caption = { text: 'Water the beds', from: 2, to: 3, place: 'bottom' };
  const { dir, id } = await app([master({ captions: [caption] }), master({ id: 'plain' })]);
  await renderRun(dir, id);
  const out = tmpDir();
  // the same frame of both cuts: only the caption can differ
  const frame = async (cut, n) => {
    const file = path.join(out, `${cut}-${n}.png`);
    execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-i', cutFile(dir, id, cut), '-vf', `select=eq(n\\,${n})`,
      '-frames:v', '1', '-y', file]);
    return sharp(file).removeAlpha().raw().toBuffer();
  };
  // pixels that differ clearly, so that compression noise does not count
  const changed = async (n) => {
    const [a, b] = [await frame('square', n), await frame('plain', n)];
    let count = 0;
    for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) count += 1;
    return count;
  };
  for (const n of [0, 59, 90, 149]) assert.ok(await changed(n) < 500, `frame ${n} has a caption`);
  for (const n of [60, 75, 89]) assert.ok(await changed(n) > 5000, `frame ${n} has no caption`);
});

test('sl-cut prints cuts.json, and exits 1 on a refused edit and 2 on bad usage', async () => {
  const { dir, id } = await app([preview(31)]);
  const refused = spawnSync(process.execPath, [CLI, '--dir', dir, '--run', id], { encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^sl-cut: /m); // the font library may warn first
  assert.deepEqual(JSON.parse(refused.stdout).cuts, []);
  writeEdit(dir, id, [master()]);
  const fine = spawnSync(process.execPath, [CLI, '--dir', dir], { encoding: 'utf8' });
  assert.equal(fine.status, 0, fine.stderr);
  assert.deepEqual(JSON.parse(fine.stdout).cuts.map((c) => c.id), ['square']);
  assert.equal(spawnSync(process.execPath, [CLI, '--nope']).status, 2);
});
