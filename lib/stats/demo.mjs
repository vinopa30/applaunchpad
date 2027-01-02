// A stats folder with made-up numbers, so that the page can be looked at with no account. It is always a
// folder of its own: made-up numbers never get near collected ones, and the page says what they are.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addEntry, saveStart } from '../learnings.mjs';
import { partDir } from '../paths.mjs';
import { saveProfile } from '../profile.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { addDays, writeApps } from '../stats.mjs';
import { UNMATCHED, putDay, tally } from './days.mjs';
import { addReviews } from './reviews.mjs';
import { days, saveState } from './state.mjs';

const TEMPLATE = fileURLToPath(new URL('../../sample/template/store/profile.phone.json', import.meta.url));

// The same numbers every time, so that two pictures of the page can be compared.
function dice(seed) {
  let n = seed;
  return (most) => {
    n = (n * 48271) % 2147483647;
    return Math.floor((n / 2147483647) * (most + 1));
  };
}

function paidApp(dir, today) {
  const profile = { ...JSON.parse(readFileSync(TEMPLATE, 'utf8')), name: 'Harbour Lights', sample: true };
  profile.price = { amount: 2.99, currency: 'USD', decidedOn: addDays(today, -90), products: [] };
  mkdirSync(path.join(dir, 'store'), { recursive: true });
  saveProfile(dir, profile);
  saveStart(dir, 'store', { date: addDays(today, -60), numbers: { 'page views a day': 41, 'share that buys': '4.1%' }, note: 'first 30 days' });
  addEntry(dir, {
    section: 'store', date: addDays(today, -20), seen: 'More people bought after the new first screenshot', numbers: { 'share that buys': '5.6%' },
    source: 'App Store page views report', concluded: 'The night scene sells better than the map', sureness: 'before-after', changed: 'The night scene is now first on both stores',
  });
  for (const [part, file, value] of [
    ['upkeep', 'calendar.json', [{ title: 'Developer membership', value: addDays(today, 24), note: 'The app leaves the store when it lapses', level: 'soon' }, { title: 'Domain', value: addDays(today, 210), note: '', level: 'ok' }]],
    ['tests', 'panel.json', [{ title: 'Icon test', value: 'day 9 of 21', note: 'Too early to tell', level: 'ok' }]],
  ]) {
    mkdirSync(partDir(dir, part), { recursive: true });
    writeJsonAtomic(path.join(partDir(dir, part), file), value);
  }
}

export function makeDemo(root, { today, now = new Date() }) {
  if (existsSync(root) && readdirSync(root).length > 0) throw new Error(`the folder is not empty: ${root}`);
  mkdirSync(root, { recursive: true });
  const folder = path.join(root, 'demo-app');
  paidApp(folder, today);
  writeApps([
    { key: 'harbour-lights', name: 'Harbour Lights', apple: { id: '1000000001', bundleId: 'com.example.harbour' }, play: { packageName: 'com.example.harbour' }, dir: folder },
    { key: 'paper-boats', name: 'Paper Boats', apple: { id: '1000000002', bundleId: 'com.example.boats' }, play: { packageName: 'com.example.boats' } },
    { key: 'new-app', name: 'An app not on sale yet', apple: { id: '1000000003', bundleId: 'com.example.new' } },
  ], { root });
  writeFileSync(path.join(root, 'config.json'), `${JSON.stringify({ sources: {
    appstore: { on: true, key: 'demo', vendor: 'demo' }, play: { on: true, key: 'demo', bucket: 'demo', cutPercent: 15 },
    appleads: { on: true, key: 'demo', accounts: ['demo'] }, meta: { on: true, key: 'demo', accounts: ['demo'] },
  } }, null, 2)}\n`);

  const asOf = now.toISOString();
  const roll = dice(20270101);
  const appleEnd = addDays(today, -1);
  const playEnd = addDays(today, -3);
  const put = (date, source, rows) => {
    const sums = tally(source, asOf);
    for (const [key, metric, dims, value, estimated] of rows) sums.add(key, metric, dims, value, estimated);
    putDay(date, source, sums.byApp(), { root });
  };
  const all = days(addDays(today, -75), appleEnd);
  for (const [i, date] of all.entries()) {
    const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) ? 2 : 0;
    const sold = roll(4) + weekend + (i > 50 ? 2 : 0);
    const abroad = roll(1);
    const open = date >= addDays(today, -32);
    const free = 20 + roll(25);
    const bought = roll(3);
    put(date, 'App Store sales report', [
      ...(sold > 0 ? [['harbour-lights', 'sales.units', { store: 'apple', country: 'US' }, sold], ['harbour-lights', 'sales.proceeds', { store: 'apple', currency: 'USD' }, sold * 2.54, open]] : []),
      ...(abroad ? [['harbour-lights', 'sales.units', { store: 'apple', country: 'DE' }, 1], ['harbour-lights', 'sales.proceeds', { store: 'apple', currency: 'EUR' }, 2.14, open]] : []),
      ...(i % 23 === 11 ? [['harbour-lights', 'sales.refunds', { store: 'apple', country: 'US', kind: 'app' }, 1], ['harbour-lights', 'sales.proceeds', { store: 'apple', currency: 'USD' }, -2.54, open]] : []),
      ['paper-boats', 'sales.downloads', { store: 'apple', country: 'US' }, free],
      ...(bought ? [['paper-boats', 'iap.units', { store: 'apple', country: 'US' }, bought], ['paper-boats', 'iap.proceeds', { store: 'apple', currency: 'USD' }, bought * 0.84, open]] : []),
    ]);
    const views = 38 + roll(30) + weekend * 6;
    if (date <= addDays(today, -3)) {
      put(date, 'App Store page views report', [['harbour-lights', 'page.views', { store: 'apple' }, views], ['paper-boats', 'page.views', { store: 'apple' }, views * 3]]);
      put(date, 'App Store downloads report', [['harbour-lights', 'page.buyers', { store: 'apple' }, Math.round(sold * 0.7)], ['paper-boats', 'page.buyers', { store: 'apple' }, Math.round(free * 0.6)]]);
    }
    if (date <= playEnd) {
      const android = roll(2);
      if (android) put(date, 'Google Play sales report', [['harbour-lights', 'sales.units', { store: 'play', country: 'US', file: date.slice(0, 7).replace('-', '') }, android], ['harbour-lights', 'sales.proceeds', { store: 'play', currency: 'USD', file: date.slice(0, 7).replace('-', '') }, android * 2.54, open]]);
      put(date, 'Google Play installs report', [['paper-boats', 'sales.downloads', { store: 'play' }, 9 + roll(14)]]);
      put(date, 'Google Play store page report', [['harbour-lights', 'page.views', { store: 'play' }, 20 + roll(15)], ['harbour-lights', 'page.buyers', { store: 'play' }, android], ['paper-boats', 'page.views', { store: 'play' }, 60 + roll(30)], ['paper-boats', 'page.buyers', { store: 'play' }, 8 + roll(9)]]);
      put(date, 'Google Play ratings report', [['harbour-lights', 'rating.average', { store: 'play' }, 4.4], ['paper-boats', 'rating.average', { store: 'play' }, 4.1]]);
    }
    if (i > 50) {
      const apple = { platform: 'appleads', account: 'demo' };
      put(date, 'Apple Ads report', [
        ['harbour-lights', 'ads.spend', { ...apple, campaign: 'Harbour Lights, search', currency: 'USD' }, 2 + roll(200) / 100], ['harbour-lights', 'ads.clicks', { ...apple, campaign: 'Harbour Lights, search' }, 3 + roll(4)], ['harbour-lights', 'ads.buyers', { ...apple, campaign: 'Harbour Lights, search' }, 1 + roll(1)],
        ['harbour-lights', 'ads.spend', { ...apple, campaign: 'Harbour Lights, rivals', currency: 'USD' }, 1.5], ['harbour-lights', 'ads.clicks', { ...apple, campaign: 'Harbour Lights, rivals' }, 2], ['harbour-lights', 'ads.buyers', { ...apple, campaign: 'Harbour Lights, rivals' }, i % 3 === 0 ? 1 : 0],
      ]);
      const meta = { platform: 'meta', account: 'demo', campaign: 'Harbour winter' };
      put(date, 'Meta ads report', [
        ['harbour-lights', 'ads.spend', { ...meta, ad: 'night-boat', currency: 'USD' }, 3], ['harbour-lights', 'ads.clicks', { ...meta, ad: 'night-boat' }, 6 + roll(5)],
        ['harbour-lights', 'ads.spend', { ...meta, ad: 'quiet-map', currency: 'USD' }, 2], ['harbour-lights', 'ads.clicks', { ...meta, ad: 'quiet-map' }, 2 + roll(3)],
        [UNMATCHED, 'ads.spend', { ...meta, campaign: 'Test campaign', ad: 'first try', currency: 'USD' }, 0.5],
      ]);
      if (date <= addDays(today, -3)) put(date, 'App Store downloads report, by campaign', [['harbour-lights', 'tagged.buyers', { store: 'apple', campaign: 'night-boat' }, roll(2)], ['harbour-lights', 'tagged.views', { store: 'apple', campaign: 'night-boat' }, 4 + roll(4)], ['harbour-lights', 'tagged.views', { store: 'apple', campaign: 'quiet-map' }, 2]]);
      put(date, 'Site counter', [['harbour-lights', 'site.visits', {}, 12 + roll(20)], ['harbour-lights', 'site.storeClicks', {}, roll(5)]]);
    }
  }
  put(appleEnd, 'Scheduler', ['tiktok', 'instagram'].flatMap((channel, c) => [1, 2, 3].flatMap((n) => [
    ['harbour-lights', 'post.views', { channel, post: `Lighthouse at dusk ${n}` }, 300 * n + 120 * c], ['harbour-lights', 'post.likes', { channel, post: `Lighthouse at dusk ${n}` }, 20 * n], ['harbour-lights', 'post.comments', { channel, post: `Lighthouse at dusk ${n}` }, n],
  ])));
  put(today, 'App Store public page', [['harbour-lights', 4.7, 38], ['paper-boats', 4.2, 412]].flatMap(([key, average, n]) => [[key, 'rating.average', { store: 'apple', country: 'US' }, average], [key, 'rating.count', { store: 'apple', country: 'US' }, n]]));
  addReviews(root, 'harbour-lights', 'apple', [
    { id: '1', at: `${addDays(today, -2)}T10:00:00Z`, stars: 5, title: 'So calm', text: 'I play this every evening before bed. The boats <3 & the lights are lovely.', from: 'USA' },
    { id: '2', at: `${addDays(today, -9)}T10:00:00Z`, stars: 3, title: 'Nice but short', text: 'Finished it in a weekend. More harbours please!', from: 'GBR' },
  ]);
  addReviews(root, 'harbour-lights', 'play', [{ id: '3', at: `${addDays(today, -5)}T10:00:00Z`, stars: 4, title: '', text: 'Runs well on my old tablet.', from: 'en' }]);

  const step = (source, label, end, more = {}) => ({ source, label, covered: days(all[0], end), firstTry: asOf, lastTry: asOf, lastOk: asOf, error: null, notes: [], ...more });
  saveState(root, { demo: true, steps: {
    'appstore/sales': step('appstore', 'Sales', appleEnd), 'appstore/pages': step('appstore', 'Page views', addDays(today, -3)), 'appstore/ratings': { ...step('appstore', 'Ratings', appleEnd), covered: [] },
    'play/sales': step('play', 'Sales', playEnd), 'play/installs': step('play', 'Installs', playEnd), 'play/pages': step('play', 'Page views', playEnd),
    'play/crash-rate': step('play', 'Crash rate', addDays(today, -8), { lastOk: `${addDays(today, -4)}T18:30:00.000Z`, error: 'the service answered 503' }),
    'appleads/account-1': step('appleads', 'Ads', appleEnd), 'meta/account-1': step('meta', 'Ads', appleEnd),
  } });
  return { root, apps: 3, from: all[0], to: appleEnd };
}
