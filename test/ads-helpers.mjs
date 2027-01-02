// The app and the files the ads tests start from. Everything runs on one fixed day.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { add } from '../lib/library.mjs';
import { loadProfile, saveProfile } from '../lib/profile.mjs';
import { decide } from '../lib/ads/plan.mjs';
import { readResearch, takeResearch } from '../lib/ads/research.mjs';
import { openRound, startRound } from '../lib/ads/round.mjs';
import { toolPath } from '../lib/validate-video.mjs';
import { makePng, tmpDir } from './helpers.mjs';

process.env.SL_FALLBACK_FONT ??= '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf';
export const TODAY = '2027-01-01';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const fixture = (name) => JSON.parse(readFileSync(path.join(ROOT, 'test', 'fixtures', 'ads', name), 'utf8'));
export const BIN = (n) => path.join(ROOT, 'bin', `${n}.mjs`);

export function app({ kind = 'phone', change = {} } = {}) {
  const dir = path.join(tmpDir(), 'app');
  execFileSync(process.execPath, [BIN('sl-sample'), 'new', dir, '--profile', kind]);
  const p = loadProfile(dir);
  saveProfile(dir, {
    ...p, price: { ...p.price, amount: 2.99, decidedOn: TODAY }, ids: { ...p.ids, ascAppId: '123456789' }, ads: { appleProviderToken: '654321' }, ...change,
  });
  return dir;
}

export function researched(options = {}) {
  const dir = app(options);
  const { round } = startRound(dir, { today: TODAY });
  takeResearch(dir, round, loadProfile(dir), options.found ?? fixture('found.json'), { today: TODAY });
  return { dir, round: openRound(dir) };
}

export function decided({ markets = ['meta/US/apple'], budget = '100 USD total', ...options } = {}) {
  const { dir, round } = researched(options);
  decide(dir, round, { markets, budget, on: TODAY }, { today: TODAY });
  return { dir, round: openRound(dir), finding: readResearch(dir, round.id).ideas[0].finding };
}

// A moving test picture in the library, as an interface-off master.
export function footage(dir, { scene, size, seconds, ui = 'off' }) {
  const file = path.join(tmpDir(), 'clip.mp4');
  execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30:duration=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-y', file]);
  return add(dir, { file, kind: 'cut', scene, size, seconds, interface: ui, run: '2027-01-01-a', today: TODAY });
}
export async function picture(dir, { scene, size }) {
  const [w, h] = size.split('x').map(Number);
  const file = await makePng(path.join(tmpDir(), 'p.png'), { w, h, rects: [{ x: 50, y: 50, w: 300, h: 300, colour: '#40a060' }] });
  return add(dir, { file, kind: 'still', scene, size, interface: 'off', run: '2027-01-01-a', today: TODAY });
}

const text = (n) => ({ primary: `A garden that grows while you rest. Plot ${n}, on iPhone and iPad.`, headline: `Grow it slowly, ${n}` });
// An idea whose footage is all still to be shot.
export const idea = (id, finding, more = {}) => ({
  id, title: `Idea ${id}`, finding, why: 'Similar games keep this idea for months.',
  cuts: [{ shape: '9:16', wanted: { scene: 'pond', seconds: 8 } }], stills: [],
  texts: { 'meta/US/apple': [text(1), text(2), text(3)] }, ...more,
});
export const MIDDLE = [0.3, 0.35, 0.3, 0.2];
