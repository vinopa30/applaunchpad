// An app folder for the tests of the testing area: the sample app's profile with what a test needs.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { saveProfile } from '../../../lib/profile.mjs';
import { tmpDir } from '../../helpers.mjs';

export const COUNTING = {
  idKind: 'session',
  events: [
    { name: 'first_run', kind: 'session', when: 'the first start after the install', question: 'how many new players come in' },
    { name: 'session', kind: 'session', when: 'every start', question: 'how often people play' },
    { name: 'tutorial', kind: 'step', when: 'a step of the first run is done', question: 'where new players stop', props: [{ name: 'step', type: 'choice', values: ['welcome', 'plant', 'water', 'sell'] }] },
    { name: 'purchase', kind: 'purchase', when: 'the store confirmed a purchase', question: 'what sells', props: [{ name: 'cents', type: 'whole' }] },
  ],
};

export function appFolder({ live = false, sample = !live, analytics = { allowed: true, decidedOn: '2027-01-01' }, audience = { appleKids: false, playTargetAges: ['13-15', '18 and over'], decidedOn: '2027-01-01' }, tests = {}, idKind = 'session', products = [] } = {}) {
  const dir = tmpDir();
  const profile = JSON.parse(readFileSync(new URL('../../../sample/template/store/profile.phone.json', import.meta.url), 'utf8'));
  Object.assign(profile, { audience, collects: [], live: live ? { tests: true } : {}, tests: { ...(analytics ? { analytics } : {}), ...tests } });
  if (sample) profile.sample = true; else delete profile.sample;
  profile.price.products = products;
  saveProfile(dir, profile);
  mkdirSync(path.join(dir, 'store', 'tests'), { recursive: true });
  writeFileSync(path.join(dir, 'store', 'tests', 'counting-plan.json'), JSON.stringify({ ...COUNTING, idKind }));
  return dir;
}
