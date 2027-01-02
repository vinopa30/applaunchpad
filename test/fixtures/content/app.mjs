// A sample app with a small library, findings, channels and posting settings, made once per test process.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { add } from '../../../lib/library.mjs';
import { addDecision, loadProfile, saveProfile } from '../../../lib/profile.mjs';
import { addFinding } from '../../../lib/research.mjs';
import { toolPath } from '../../../lib/validate-video.mjs';
import { makePng, tmpDir } from '../../helpers.mjs';

export const SL = fileURLToPath(new URL('../../../bin/sl-content.mjs', import.meta.url));
export const TODAY = '2027-03-01'; // a Monday
export const NOW = '2027-03-01T12:00:00.000Z';
const PERIOD = { run: '2027-03-01-a', today: TODAY };

let master;
// profile: changes laid over the sample's profile.
export async function contentApp(profile = {}) {
  if (!master) {
    const dir = path.join(tmpDir(), 'app');
    execFileSync(process.execPath, [fileURLToPath(new URL('../../../bin/sl-sample.mjs', import.meta.url)), 'new', dir, '--profile', 'phone']);
    const made = tmpDir();
    const clip = (name, size, filter) => {
      const file = path.join(made, `${name}.mp4`);
      execFileSync(toolPath('ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', `${filter}=size=${size}:rate=30:duration=8`, '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-y', file]);
      return file;
    };
    add(dir, { file: clip('a', '270x480', 'testsrc2'), kind: 'cut', scene: 'pond', size: '270x480', seconds: 8, interface: 'off', tags: ['master-9x16'], ...PERIOD });
    add(dir, { file: clip('b', '270x480', 'testsrc'), kind: 'cut', scene: 'harvest', size: '270x480', seconds: 8, interface: 'off', tags: ['master-9x16'], ...PERIOD });
    add(dir, { file: clip('c', '480x270', 'testsrc2'), kind: 'cut', scene: 'tour', size: '480x270', seconds: 8, interface: 'off', tags: ['master-16x9'], ...PERIOD });
    for (const [scene, colour] of [['stall', '#2060a0'], ['night', '#402060']]) {
      const file = await makePng(path.join(made, `${scene}.png`), { w: 1200, h: 900, bg: colour, rects: [{ x: 300, y: 300, w: 500, h: 200, colour: '#ffd54a' }] });
      add(dir, { file, kind: 'still', scene, size: '1200x900', interface: 'off', ...PERIOD });
    }
    for (const [area, text] of [[21, 'Before and after clips beat the account\'s usual numbers. signal: beats-own-average'], [22, 'The standout clips last 10 to 20 seconds.'], [23, 'They open on the finished garden.'], [24, 'A business account may only use music cleared for it.']]) {
      addFinding(dir, { area, date: '2027-02-20', source: 'https://example.com/post', sureness: 'seen', text }, { today: TODAY });
    }
    addDecision(dir, { what: 'audience', value: { appleKids: false, playTargetAges: ['13-15', '18 and over'] }, on: '2027-02-01' });
    const p = loadProfile(dir);
    saveProfile(dir, {
      ...p,
      posting: {
        timezone: 'America/New_York', perWeek: { facebook: 3, tiktok: 3, instagram: 3, youtube: 2 }, pullHours: 24,
        times: { facebook: ['12:00'], tiktok: ['18:00'], instagram: ['18:30'], youtube: ['17:00'] },
      },
      channels: {
        handle: 'sampleapp',
        facebook: { url: 'https://www.facebook.com/sampleapp', connectedOn: '2027-02-20', schedulerId: 'int-facebook' },
        tiktok: { url: 'https://www.tiktok.com/@sampleapp', connectedOn: '2027-02-20', schedulerId: 'int-tiktok' },
        instagram: { url: 'https://www.instagram.com/sampleapp/', connectedOn: '2027-02-20', schedulerId: 'int-instagram' },
        youtube: { url: 'https://www.youtube.com/@sampleapp', connectedOn: '2027-02-20', schedulerId: 'int-youtube' },
      },
    });
    master = dir;
  }
  const dir = path.join(tmpDir(), 'app');
  cpSync(master, dir, { recursive: true });
  saveProfile(dir, { ...loadProfile(dir), ...profile });
  return dir;
}

export const LIVE = { sample: false, live: { push: false, browser: false, schedule: true, replies: true, channels: true } };

export function planOf(findings) {
  const week = [
    ...['mon', 'wed', 'fri'].flatMap((day) => [{ day, channel: 'tiktok', series: 'grow' }, { day, channel: 'instagram', series: 'grow' }, { day, channel: 'facebook', series: 'day-picture' }]),
    { day: 'tue', channel: 'youtube', series: 'grow' }, { day: 'sun', channel: 'youtube', series: 'tour' },
  ];
  return {
    series: [
      { id: 'grow', name: 'From seed to harvest', what: 'A bed grows in fast motion.', form: 'short', channels: ['tiktok', 'instagram', 'youtube', 'facebook'], findings },
      { id: 'day-picture', name: 'Plant of the day', what: 'A picture with one fact.', form: 'picture', channels: ['facebook'], findings: findings.slice(0, 1) },
      { id: 'tour', name: 'A calm tour', what: 'A slow walk through a garden.', form: 'long', channels: ['youtube'], findings: findings.slice(1, 2) },
    ],
    perWeek: { tiktok: 3, instagram: 3, facebook: 3, youtube: 2 },
    calendar: [week, week, week, week],
  };
}

export const write = (dir, name, value) => {
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
};
