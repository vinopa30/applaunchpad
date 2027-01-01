// Fixtures are made by ffmpeg here. nal-hrd=cbr pads a flat picture up to the asked bit rate.
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkVideo, loudness, probe } from '../lib/validate-video.mjs';
import { createRun, writeJsonAtomic } from '../lib/run-record.mjs';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { entry, preset, slotsFor } from '../lib/specs.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const dir = tmpDir();
const at = (name) => path.join(dir, name);
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);

function make(name, { size, seconds, fps = 30, mbps = 11, audio = true, gainDb = 0, extra = [] }) {
  const file = at(name);
  const sound = audio ? [
    '-f', 'lavfi', '-i', `sine=frequency=1000:sample_rate=48000:duration=${seconds}`,
    '-af', `pan=stereo|c0=c0|c1=c0,volume=${gainDb}dB`, '-c:a', 'aac', '-b:a', '256k',
  ] : [];
  ffmpeg(
    '-f', 'lavfi', '-i', `color=c=0x336699:size=${size}:rate=${fps}:duration=${seconds}`,
    ...sound,
    '-c:v', 'libx264', '-preset', 'superfast', '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    ...(fps > 30 ? [] : ['-level', '4.0']),
    '-b:v', `${mbps}M`, '-minrate', `${mbps}M`, '-maxrate', `${mbps}M`, '-bufsize', `${mbps}M`,
    '-x264-params', 'nal-hrd=cbr', ...extra, file,
  );
  return file;
}

const preview = preset('preview-phone', 'portrait');
const master = preset('master-1x1');
const failsOnlyOn = (file, entry, ...patterns) => {
  const { ok, problems } = checkVideo(file, entry);
  assert.equal(ok, false);
  assert.equal(problems.length, patterns.length, problems.join('; '));
  patterns.forEach((pattern, i) => assert.match(problems[i], pattern));
};

before(() => {
  make('good.mp4', { size: preview.size, seconds: 16 });
  // joined copies of the good file: real length, no second encode
  ffmpeg('-stream_loop', '1', '-i', at('good.mp4'), '-t', '31', '-c', 'copy', at('long.mp4'));
  make('fast.mp4', { size: preview.size, seconds: 16, fps: 60 });
  make('master.mp4', { size: master.size, seconds: 6, gainDb: 4 });
  make('loud.mp4', { size: master.size, seconds: 6, gainDb: 18 });
});

describe('probe and loudness', () => {
  it('measures a correct preview', () => {
    const facts = probe(at('good.mp4'));
    assert.ok(Math.abs(facts.seconds - 16) < 0.05, `${facts.seconds}`);
    assert.ok(facts.videoMbps > 10 && facts.videoMbps < 12, `${facts.videoMbps}`);
    assert.ok(facts.fileMB > 20 && facts.fileMB < 25, `${facts.fileMB}`);
    const { seconds, videoMbps, fileMB, ...rest } = facts;
    assert.deepEqual(rest, {
      size: preview.size, fps: 30, videoCodec: 'h264', profile: 'High', level: '4.0',
      audioCodec: 'aac', audioRate: 48000, audioChannels: 2, progressive: true,
    });
  });

  it('measures integrated loudness and true peak', () => {
    const measured = loudness(at('master.mp4'));
    assert.ok(Math.abs(measured.integratedLufs + 14) < 1, `${measured.integratedLufs}`);
    assert.ok(measured.truePeakDbtp < -10, `${measured.truePeakDbtp}`);
  });

  it('gives nulls for a file with no sound track and for silence', () => {
    const none = { integratedLufs: null, truePeakDbtp: null };
    assert.deepEqual(loudness(make('mute.mp4', { size: '160x160', seconds: 2, audio: false })), none);
    assert.deepEqual(loudness(make('silent.mp4', { size: '160x160', seconds: 2, gainDb: -200 })), none);
  });
});

describe('checkVideo', () => {
  it('passes a correct preview on every check', () => {
    const result = checkVideo(at('good.mp4'), preview);
    assert.deepEqual(result.problems, []);
    assert.equal(result.ok, true);
    assert.equal(result.measured.size, preview.size);
  });

  it('fails a 31-second preview on length', () => {
    failsOnlyOn(at('long.mp4'), preview, /31.*longer than 30/);
  });

  it('fails a short file on length', () => {
    failsOnlyOn(at('master.mp4'), { ...master, minSeconds: 15 }, /shorter than 15/);
  });

  it('fails a file at 60 frames a second', () => {
    const { problems, ok } = checkVideo(at('fast.mp4'), preview);
    assert.equal(ok, false);
    assert.match(problems.join('; '), /60 frames a second/);
    assert.match(problems.join('; '), /level is 4\.2/);
  });

  it('names wrong size, codec, profile, bit rate, sound and file size', () => {
    const file = at('wrong.mp4');
    ffmpeg(
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=16',
      '-f', 'lavfi', '-i', 'sine=sample_rate=22050:duration=16',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'libmp3lame', '-ac', '1', file,
    );
    const text = checkVideo(file, { ...preview, encoding: { ...preview.encoding, maxMB: 0.001 } }).problems.join('\n');
    for (const pattern of [
      /320x240.*886x1920/, /Baseline/, /bit rate/, /sound codec is mp3/, /22050/, /1 sound channel/, /MB/,
    ]) assert.match(text, pattern);
    assert.match(checkVideo(file, { ...preview, encoding: { videoCodec: 'hevc' } }).problems.join('; '), /h264/);
  });

  it('skips a check the preset has no limit for', () => {
    assert.deepEqual(checkVideo(at('fast.mp4'), { encoding: {} }).problems, []);
  });

  it('wants a sound track, and progressive frames', () => {
    const mute = make('mute16.mp4', { size: preview.size, seconds: 16, audio: false });
    failsOnlyOn(mute, preview, /no sound track/);
    const woven = make('woven.mp4', {
      size: '160x160', seconds: 2, extra: ['-flags', '+ildct+ilme', '-field_order', 'tt'],
    });
    assert.match(checkVideo(woven, { encoding: { progressive: true } }).problems.join('; '), /progressive/);
  });

  it('holds our own cuts to the house loudness, and only ours', () => {
    assert.deepEqual(checkVideo(at('master.mp4'), master).problems, []);
    const { problems, measured } = checkVideo(at('loud.mp4'), master);
    assert.match(problems.join('; '), /LUFS/);
    assert.match(problems.join('; '), /true peak/);
    assert.ok(measured.integratedLufs > -13);
    assert.equal(checkVideo(at('loud.mp4'), { ...master, ours: false }).ok, true);
  });

  it('fails a missing or unreadable file', () => {
    assert.match(checkVideo(at('none.mp4'), preview).problems[0], /missing/);
    writeFileSync(at('junk.mp4'), 'not a video');
    assert.match(checkVideo(at('junk.mp4'), preview).problems[0], /cannot be read/);
  });
});

describe('sl-validate', () => {
  const script = fileURLToPath(new URL('../bin/sl-validate.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const slot = slotsFor('play', 'phone', 'portrait')[0];
  const [w, h] = slot.size.split('x').map(Number);

  async function app({ stores = ['play'], apple = [], pictures = 2, assets } = {}) {
    const root = tmpDir();
    const { profile, listing } = appPaths(root);
    const sample = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));
    sample.orientation = 'portrait';
    sample.devices = { ...sample.devices, apple, play: ['phone'], mainTarget: 'phone' };
    writeJsonAtomic(profile, sample);
    const manifest = { pictures: [], videos: [] };
    for (let i = 1; i <= pictures; i++) {
      const file = `android/en-US/phoneScreenshots/${i}.png`;
      await makePng(path.join(listing, file), { w, h });
      manifest.pictures.push({ file, slot: slot.id });
    }
    // a Play run also needs its icon and feature graphic
    if (pictures > 0 && stores.includes('play')) {
      for (const [id, extra] of [['play-icon', { bg: '#20283080' }], ['play-feature-graphic', {}]]) {
        const [iw, ih] = entry(id).size.split('x').map(Number);
        const file = `android/en-US/${id}.png`;
        await makePng(path.join(listing, file), { w: iw, h: ih, ...extra });
        manifest.pictures.push({ file, slot: id });
      }
    }
    mkdirSync(path.join(listing, 'videos'), { recursive: true });
    copyFileSync(at('good.mp4'), path.join(listing, 'videos/preview.mp4'));
    manifest.videos.push({ file: 'videos/preview.mp4', preset: 'preview-phone' });
    writeJsonAtomic(path.join(listing, 'assets.json'), assets ? assets(manifest) : manifest);
    const { id } = createRun(root, { app: 'Sample App', answers: { stores } });
    return { root, id, listing, validation: () => JSON.parse(readFileSync(runPaths(root, id).validation, 'utf8')) };
  }
  const problemsOf = (report) => report.files.flatMap((f) => f.problems.map((p) => `${f.file}: ${p}`)).join('\n');

  it('passes a good run, writes validation.json and exits 0', async () => {
    const { root, id, validation } = await app();
    const done = run('--dir', root, '--run', id);
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const report = validation();
    assert.deepEqual(Object.keys(report), ['run', 'checkedAt', 'files', 'ok']);
    assert.equal(report.run, id);
    assert.equal(report.ok, true);
    assert.deepEqual(report.files.filter((f) => f.kind !== 'slot').map((f) => f.kind), ['picture', 'picture', 'picture', 'picture', 'video']);
    assert.equal(JSON.parse(done.stdout).ok, true);
  });

  it('takes the latest run and exits 1 on one screenshot in a Play phone slot', async () => {
    const { root, validation } = await app({ pictures: 1 });
    const done = run('--dir', root);
    assert.equal(done.status, 1);
    assert.match(done.stderr, /sl-validate:/);
    assert.equal(validation().ok, false);
    assert.match(problemsOf(validation()), /1 picture/);
  });

  it('fails files on disk that the manifest leaves out, and listed files that are gone', async () => {
    const { root, listing, validation } = await app({
      assets: (m) => ({ ...m, pictures: [...m.pictures, { file: 'android/en-US/phoneScreenshots/9.png', slot: slot.id }] }),
    });
    await makePng(path.join(listing, 'stray.png'), { w: 10, h: 10 });
    assert.equal(run('--dir', root).status, 1);
    const text = problemsOf(validation());
    assert.match(text, /stray\.png: .*not listed/);
    assert.match(text, /9\.png: .*missing/);
  });

  it('fails a required Apple slot that has no picture', async () => {
    const { root, validation } = await app({ stores: ['apple', 'play'], apple: ['phone'] });
    assert.equal(run('--dir', root).status, 1);
    const text = problemsOf(validation());
    assert.match(text, /apple-shot-iphone-large: 0 pictures/);
    assert.match(text, /apple-shot-iphone-medium: 0 pictures/);
    assert.doesNotMatch(text, /ipad/);
  });

  it('counts each language folder on its own', async () => {
    const { root, listing, validation } = await app({
      pictures: 8,
      assets: (m) => ({
        ...m,
        pictures: [...m.pictures, ...[1, 2].map((i) => ({ file: `android/de-DE/phoneScreenshots/${i}.png`, slot: slot.id }))],
      }),
    });
    for (const i of [1, 2]) await makePng(path.join(listing, `android/de-DE/phoneScreenshots/${i}.png`), { w, h });
    assert.equal(run('--dir', root).status, 0, problemsOf(validation()));
  });

  it('fails a bad manifest line and a run with nothing listed', async () => {
    const bad = await app({
      assets: () => ({
        pictures: [{ file: '../profile.json', slot: slot.id }, { file: 'a.png', slot: 'no-such-slot' }],
        videos: [{ file: 'videos/preview.mp4', preset: 'no-such-preset' }],
      }),
    });
    assert.equal(run('--dir', bad.root).status, 1);
    const text = problemsOf(bad.validation());
    assert.match(text, /outside store\/listing/);
    assert.match(text, /no-such-slot/);
    assert.match(text, /no-such-preset/);

    const empty = await app({ pictures: 0, assets: () => ({ pictures: [], videos: [] }) });
    assert.equal(run('--dir', empty.root).status, 1);
    assert.equal(empty.validation().ok, false);
  });

  it('exits 2 on bad usage and 1 when there is no run', () => {
    assert.equal(run('--nonsense').status, 2);
    const done = run('--dir', tmpDir());
    assert.equal(done.status, 1);
    assert.match(done.stderr, /^sl-validate:/);
  });
});
