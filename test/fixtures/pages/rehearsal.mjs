// A sample run whose form answers are approved the way the owner does it, for the tests and for the agent
// rehearsal. By hand: node test/fixtures/pages/rehearsal.mjs <empty folder>
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINK_OF_UPLOAD } from '../../../lib/browser.mjs';
import { dataSafetyCsv } from '../../../lib/forms.mjs';
import { runPaths } from '../../../lib/paths.mjs';
import { reviewState, startReview } from '../../../review/server.mjs';

export const RUN = '2027-01-01-a';

const from = (source, answers) => Object.entries(answers).map(([field, answer]) => ({ field, answer, from: source }));
export const ANSWERS = {
  apple: {
    privacy: from('collects', { dataCollected: false, privacyPolicyUrl: 'https://example.com/privacy' }),
    'age-rating': from('audience.appleKids', { madeForKids: false }),
    category: from('genre', { primaryCategory: 'Games', secondaryCategory: 'Entertainment' }),
  },
  play: {
    'create-app': from('storeNames.play', {
      appName: 'Sample App', packageName: 'com.example.sampleapp', defaultLanguage: 'en-US', appOrGame: 'game', paid: true,
      contactEmail: 'help@example.com',
    }),
    price: from('price.amount', { paid: true, currency: 'USD', price: 4.99 }),
    'content-rating': from('genre', {
      email: 'help@example.com', category: 'game', violence: false, fear: false, sexuality: false, gambling: false,
      language: false, controlledSubstances: false, usersInteract: false, sharesLocation: false, digitalPurchases: false,
    }),
    'data-safety': from('collects', { PSL_DATA_COLLECTION_COLLECTS_PERSONAL_DATA: false }),
    audience: from('audience.playTargetAges', { targetAges: ['Ages 13-15', 'Ages 16-17', 'Ages 18 and over'] }),
    // no phone number on purpose: a field with no approved answer stays empty
    'category-contact': from('genre', {
      appOrGame: 'game', category: 'Simulation', email: 'help@example.com', website: 'https://example.com/',
      privacyPolicy: 'https://example.com/privacy',
    }),
    'promo-video': from('name', {
      video: 'promo-wide', title: 'Sample App: grow a small garden', description: 'Plant, water and sell.\nA calm garden game.',
      madeForKids: false, visibility: 'unlisted', videoLink: LINK_OF_UPLOAD,
    }),
  },
};

export function makeRun(dir, { answers = ANSWERS, profile = {} } = {}) {
  cpSync(fileURLToPath(new URL('../run', import.meta.url)), dir, { recursive: true });
  const run = runPaths(dir, RUN);
  const put = (file, text = 'x') => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const edit = (file, change) => {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    put(file, JSON.stringify({ ...value, ...change(value) }));
  };
  const listing = path.join(dir, 'store', 'listing');
  for (const { file } of JSON.parse(readFileSync(path.join(listing, 'assets.json'), 'utf8')).pictures) put(path.join(listing, file));
  for (const name of ['current', 'a', 'b']) put(path.join(run.iconDir, `${name}.png`));
  put(path.join(run.cutsDir, 'preview-tablet.mp4'));
  put(path.join(run.cutsDir, 'promo-wide.mp4'), 'a stand-in for the promo');
  edit(run.cuts, ({ cuts }) => ({ cuts: [...cuts, { ...cuts[0], id: 'promo-wide', preset: 'promo-wide', file: 'promo-wide.mp4', ok: true, problems: [] }] }));
  edit(path.join(dir, 'store', 'profile.json'), () => profile);
  put(run.answers, JSON.stringify(answers));
  const csv = dataSafetyCsv(answers);
  if (csv) put(path.join(run.forms, 'data_safety.csv'), csv);
  return dir;
}

// Everything marked ok and approved through the review page's own addresses. except: ids marked blocked.
export async function approve(dir, { blocked = [] } = {}) {
  const review = await startReview(dir, RUN, { port: 0 });
  const post = async (route, body) => {
    const res = await fetch(`${review.url}api/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await res.text());
  };
  try {
    await post('icon-choice', { id: 'a' });
    for (const { id } of reviewState(dir, RUN).sections.flatMap((s) => s.groups.flatMap((g) => g.items))) {
      await post('decision', { itemId: id, state: blocked.includes(id) ? 'blocked' : 'ok' });
    }
    await post('approve', {});
  } finally {
    await review.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = makeRun(path.resolve(process.argv[2]));
  await approve(dir);
  console.log(JSON.stringify({ dir, run: RUN }));
}
