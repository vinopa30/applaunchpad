// Tests of the store page, through each store's own test feature. What they can test, read 2027-01-01:
//   Apple   https://developer.apple.com/app-store/product-page-optimization/
//           https://developer.apple.com/help/app-store-connect/create-product-page-optimization-tests/create-a-test/
//   Play    https://support.google.com/googleplay/android-developer/answer/12053285
// Apple has an API for making and starting a test, and none for its results. Play has no API for
// experiments at all (https://developers.google.com/android-publisher/api-ref/rest), so the owner's own
// hands do it, along briefs/tests/play-experiment.md.
import path from 'node:path';
import sharp from 'sharp';
import { fileInStore } from '../desk.mjs';
import { orderedSlots } from '../devices.mjs';
import { find } from '../library.mjs';
import { appPaths } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { entry, slotsFor } from '../specs.mjs';
import { addDays, keyForProfile } from '../stats.mjs';
import { checkImage } from '../validate-image.mjs';
import { checkField } from '../validate-text.mjs';
import { advance, experimentState, stopExperiment } from './apple.mjs';
import { assertFree, askStart, fileIn, finish, isLive, learn, learnResult, load, look, need, planFacts, save, startApproved } from './book.mjs';
import { dailyRate, measured, percent, planTest, statedRate } from './plan.mjs';
import { harmRule } from './read.mjs';

export const RULES = Object.freeze({
  apple: {
    name: 'App Store', maxVariants: 3, maxDays: 90, nameMax: 64, elements: ['screenshots', 'icon'],
    counts: 'unique impressions, and downloads that came from them',
  },
  play: {
    name: 'Google Play', maxVariants: 2, maxDays: 180, nameMax: 50,
    elements: ['screenshots', 'icon', 'feature-graphic', 'short-description', 'full-description'],
    counts: 'store listing visitors, and unique user install clicks',
  },
});
const TEXT = { 'short-description': 'shortDescription', 'full-description': 'fullDescription' };
const NAME = /^[a-z][a-z0-9-]{0,30}$/;

// A picture named by its library id, or by its place under store/.
function picture(appDir, named) {
  const kept = find(appDir).find((e) => e.id === named);
  const relative = kept ? path.join('library', kept.path) : named;
  if (!fileInStore(appDir, relative)) throw new Error(`there is no picture "${named}" in the library or under store/`);
  return relative;
}

// Which screenshot slot a picture fills, by its exact size.
async function slotOf(file, slots) {
  const { width, height } = await sharp(file).metadata();
  const size = `${width}x${height}`;
  const turned = `${height}x${width}`;
  return { size, slot: slots.find((s) => s.size === size || (entry(s.id).alsoAccepted ?? []).some((a) => a === size || a === turned)) };
}

async function checkVariant(appDir, profile, store, element, v) {
  const out = { name: v.name };
  const at = `"${v.name}"`;
  if (TEXT[element]) {
    if (typeof v.text !== 'string' || v.text.trim() === '') throw new Error(`${at} needs its text`);
    const { ok, problems } = checkField(store, TEXT[element], v.text, profile);
    if (!ok) throw new Error(`${at}: ${problems.join('; ')}`);
    return { ...out, text: v.text };
  }
  if (store === 'apple' && element === 'icon') {
    // Apple takes the icon from the app that is on sale, by its name there
    if (typeof v.iconName !== 'string' || v.iconName === '') throw new Error(`${at} needs "iconName": the name of an icon that is already inside the version on sale. Apple tests no other`);
    return { ...out, iconName: v.iconName, pictures: (v.pictures ?? []).map((f) => ({ file: picture(appDir, f) })) };
  }
  const files = (v.pictures ?? []).map((f) => picture(appDir, f));
  if (files.length === 0) throw new Error(`${at} has no pictures`);
  const inside = (f) => path.join(appPaths(appDir).store, f);
  if (element !== 'screenshots') {
    if (files.length !== 1) throw new Error(`${at} needs exactly one picture`);
    const { ok, problems } = await checkImage(inside(files[0]), entry(element === 'icon' ? 'play-icon' : 'play-feature-graphic'));
    if (!ok) throw new Error(`${at}: ${problems.join('; ')}`);
    return { ...out, pictures: [{ file: files[0] }] };
  }
  const { slots } = orderedSlots(profile, slotsFor, [store]);
  const pictures = [];
  for (const file of files) {
    const { size, slot } = await slotOf(inside(file), slots);
    if (!slot) throw new Error(`${at}: ${file} is ${size}, which fits no screenshot size of this app on ${RULES[store].name}`);
    const { ok, problems } = await checkImage(inside(file), { ...entry(slot.id), size });
    if (!ok) throw new Error(`${at}: ${file}: ${problems.join('; ')}`);
    pictures.push({ file, slot: slot.id, size });
  }
  for (const slot of slots) {
    const n = pictures.filter((p) => p.slot === slot.id).length;
    if (n > 0 && (n < slot.min || n > slot.max)) throw new Error(`${at}: ${n} pictures for ${slot.id}, it takes ${slot.min} to ${slot.max}`);
  }
  return { ...out, pictures };
}

/**
 * idea: {store, element, title, why, risk, lift, variants: [{name, pictures?|text?|iconName?}], locales?: [..],
 *        baseline?: {value}, visitorsPerWeek?, valueCents?, currency?}
 */
export async function askStore(appDir, profile, idea, { today, root } = {}) {
  const rules = RULES[idea?.store];
  if (!rules) throw new Error('store must be apple or play');
  for (const f of ['title', 'why', 'risk']) if (typeof idea[f] !== 'string' || idea[f].trim() === '') throw new Error(`the idea needs "${f}"`);
  if (!rules.elements.includes(idea.element)) {
    throw new Error(`${rules.name} cannot split visitors over "${idea.element}" here (it can for ${rules.elements.join(', ')}). Change it for everyone and compare: sl-tests before-after`);
  }
  if ([...idea.title].length > rules.nameMax) throw new Error(`the title becomes the test's name there: ${rules.nameMax} characters at most`);
  const given = idea.variants ?? [];
  if (given.length === 0 || given.length > rules.maxVariants) throw new Error(`${rules.name} takes 1 to ${rules.maxVariants} variants`);
  if (!given.every((v) => NAME.test(v.name ?? '') && v.name !== 'original')) throw new Error('every variant needs a short name, and not "original"');
  const variants = [];
  for (const v of given) variants.push(await checkVariant(appDir, profile, idea.store, idea.element, v));
  const locales = idea.locales ?? profile.locales;
  if (!locales.every((l) => profile.locales.includes(l))) throw new Error(`locales must be among ${profile.locales.join(', ')}`);

  const key = keyForProfile(profile, root ? { root } : {});
  const dims = { store: idea.store };
  let baseline = idea.baseline ? { value: idea.baseline.value, source: 'stated', assumed: true } : measured(key, { hits: 'page.buyers', of: 'page.views', dims, root, today });
  let rate = idea.visitorsPerWeek > 0 ? statedRate(idea.visitorsPerWeek) : dailyRate(key, 'page.views', { dims, root, today });
  if (idea.store === 'apple') {
    // Apple's test counts everybody who saw the app, in search too; the page numbers only hold visits to the page
    if (baseline && !baseline.assumed) baseline = { ...baseline, assumed: true, source: 'visits to the product page, though the test counts impressions' };
    if (rate && !rate.assumed) rate = { ...rate, assumed: true, source: 'visits to the product page, though the test counts impressions' };
  }
  const shown = Math.round((100 * variants.length) / (variants.length + 1)); // both stores take a whole percentage for all variants together
  const maxWeeks = Math.min(profile.tests?.maxWeeks ?? 6, Math.floor(rules.maxDays / 7));
  const planInput = {
    metric: 'conversion', baseline, lift: idea.lift, rate, maxWeeks, minDays: Math.max(7, profile.tests?.minDays ?? 7),
    groups: [{ name: 'original', share: (100 - shown) / 100 }, ...variants.map((v) => ({ name: v.name, share: shown / 100 / variants.length }))],
  };
  const plan = planTest({ ...planInput, start: today });
  if (!plan.ok) return { ok: false, refused: plan.refused, alternatives: plan.alternatives, plan };
  const harm = harmRule(plan);
  const { round } = askStart(appDir, profile, {
    type: 'store', title: idea.title, things: [`store.${idea.store}`], planInput, plan, harm, today, why: idea.why,
    spec: { store: idea.store, element: idea.element, variants, locales, shown, risk: idea.risk },
    valueCents: idea.valueCents ?? null, currency: idea.currency ?? null,
    media: [...new Set(variants.flatMap((v) => (v.pictures ?? []).map((p) => p.file)))],
    facts: [
      { label: 'Store', value: rules.name }, { label: 'What changes', value: `${idea.element} (${locales.join(', ')})` },
      ...variants.map((v) => ({ label: v.name, value: v.text ?? v.iconName ?? v.pictures.map((p) => p.file).join(', ') })),
      { label: 'Who', value: `${shown}% of visitors see a variant, the rest the page as it is` },
      { label: 'Your OK also covers', value: idea.store === 'apple' ? 'preparing the test in App Store Connect, and starting it once Apple has accepted the pictures. You send it for review there yourself' : 'nothing by itself: Play has no way in for a script, so you start it in the Play Console with the values this prepares' },
      { label: 'Risk', value: idea.risk }, ...planFacts(plan),
      { label: 'Stops itself', value: idea.store === 'apple' ? harm.say : `${harm.say} You are told, and stop it in the console` },
      { label: 'Cannot be undone', value: 'a stopped test cannot be started again' },
    ],
  });
  return { ok: true, id: round.id, mode: round.data.mode, due: plan.due, plan };
}

// Goes as far as it can: Apple has to accept the pictures first, so this is called again (the daily check does).
export async function startStore(appDir, profile, id, { today, net = {} } = {}) {
  const round = need(appDir, id, 'store', ['asked', 'sending']);
  startApproved(appDir, profile, round);
  assertFree(appDir, round.data.things, round.data.mode, id);
  const live = isLive(profile, round);
  const { spec } = round.data;
  // the plan is made for a start today; a start that waited long may not fit any more
  if (!planTest({ ...round.data.planInput, start: today }).ok) throw new Error('this test does not fit into the time limit any more; plan it again');
  save(appDir, id, { phase: 'sending' });
  if (spec.store === 'play') {
    const form = fileIn(appDir, id, 'play-form.json');
    writeJsonAtomic(form, {
      rehearsal: !live, experimentName: round.data.title, type: TEXT[spec.element] ? 'Experiment on a localized listing' : 'Graphics experiment on default listing',
      languages: spec.locales, targetMetric: 'Unique user install clicks', numberOfVariants: spec.variants.length, audiencePercent: spec.shown,
      minimumDetectableEffect: percent(round.data.plan.to / round.data.plan.baseline.value - 1, 1), confidenceLevel: '95%', asset: spec.element,
      variants: spec.variants.map((v) => ({ name: v.name, ...(v.text ? { text: v.text } : { files: v.pictures.map((p) => path.join('store', p.file)) }) })),
    });
    return { id, mode: round.data.mode, state: 'waits for the owner', form, say: 'Play has no way in for a script: follow the brief play-experiment.md, then record it with sl-tests store hand <id> started --on <date>' };
  }
  const went = await advance(appDir, profile, load(appDir, id), { live, net });
  if (went.started) begun(appDir, id, today);
  return { id, mode: round.data.mode, ...went };
}

function begun(appDir, id, on) {
  const { data } = load(appDir, id);
  // the first day is not whole, but both groups share it
  save(appDir, id, { phase: 'running', data: { startedOn: on, plan: planTest({ ...data.planInput, start: on }) } });
}

// What the owner did in a console.
export function byHand(appDir, profile, id, what, { on, today }) {
  if (on > today) throw new Error(`${on} has not been yet`);
  const phases = { started: ['sending'], stopped: ['sending', 'running'], applied: ['running'] };
  if (!Object.hasOwn(phases, what)) throw new Error('say started, stopped or applied');
  const round = need(appDir, id, 'store', phases[what]);
  if (what === 'started') {
    if (round.data.spec.store !== 'play') throw new Error('an Apple test is started by sl-tests store start');
    startApproved(appDir, profile, round);
    begun(appDir, id, on);
  } else {
    if (what === 'applied' && round.data.result?.status !== 'winner') throw new Error('only a winner is applied');
    finish(appDir, id, { why: what === 'applied' ? `"${round.data.result.winner}" was made the store page` : 'stopped in the console', on });
  }
  return { id, phase: load(appDir, id).phase };
}

export async function stopStore(appDir, profile, id, { why, today, net = {} }) {
  const round = need(appDir, id, 'store', ['sending', 'running']);
  if (round.data.spec.store === 'play') throw new Error('stop it in the Play Console, then record it: sl-tests store hand <id> stopped --on <date>');
  save(appDir, id, { data: { stopWanted: why } });
  const said = await stopExperiment(appDir, profile, round, { live: isLive(profile, round), net });
  finish(appDir, id, { why, on: today, stopWanted: null });
  return { id, ended: why, mode: round.data.mode, ...said };
}

/**
 * The numbers of the store's own results page, typed over: {through, groups: {original: {visitors, conversions}, ...}, storeSays?}.
 * They are totals since the start. Returns what follows from them.
 */
export async function storeResults(appDir, profile, id, given, { today, net = {} } = {}) {
  const round = need(appDir, id, 'store', ['running']);
  const names = round.data.plan.groups.map((g) => g.name);
  if (given?.through > today) throw new Error(`the numbers end on ${given.through}, which has not been yet`);
  if (given?.through < round.data.plan.start) throw new Error('the numbers end before the test began');
  const groups = Object.fromEntries(names.map((n) => [n, { players: given?.groups?.[n]?.visitors, converted: given?.groups?.[n]?.conversions }]));
  const seen = look(appDir, round, { through: given.through, totals: true, days: [{ date: given.through, groups }] });
  if (given.storeSays !== undefined) save(appDir, id, { data: { storeSays: given.storeSays } });
  const source = `${RULES[round.data.spec.store].name}'s results page, typed over, to ${given.through}`;
  const play = round.data.spec.store === 'play';
  const end = async (why) => {
    if (!play) return stopStore(appDir, profile, id, { why, today, net });
    save(appDir, id, { data: { handWanted: why } });
    return { byHand: 'stop it in the Play Console now, then record it: sl-tests store hand <id> stopped --on <date>' };
  };
  if (seen.harm?.stop) {
    learn(appDir, profile, round, {
      section: 'store', date: today, source, seen: round.data.title, sureness: 'split-test', numbers: { standardErrors: seen.harm.z, line: seen.harm.line, variant: seen.harm.variant },
      concluded: `${seen.harm.say}. A test stopped early makes the harm look bigger than it is`, changed: 'the page stays as it was',
    });
    return { id, level: 'late', say: seen.harm.say, ...(await end(`stopped for harm: ${seen.harm.say}`)) };
  }
  const { result } = seen;
  if (['running', 'no-data'].includes(result.status)) return { id, level: 'ok', say: result.say, due: seen.due };
  const won = result.status === 'winner';
  learnResult(appDir, profile, round, result, { section: 'store', date: today, source, changed: won ? 'nothing yet: the owner decides' : 'nothing' });
  if (won) return { id, level: 'soon', say: `${result.say}. Making it the store page is the owner's own press in the console; then record it: sl-tests store hand <id> applied --on <date>`, result };
  return { id, level: result.status === 'invalid' ? 'late' : 'ok', say: result.say, result, ...(await end(result.status)) };
}

export async function storeStatus(appDir, profile, id, { net = {} } = {}) {
  const round = need(appDir, id, 'store');
  const { data, phase } = round;
  const out = { id, phase, mode: data.mode, startedOn: data.startedOn ?? null, due: data.due ?? data.plan.due, seen: data.seen?.say ?? null };
  if (data.spec.store === 'apple' && ['sending', 'running'].includes(phase)) out.atApple = await experimentState(appDir, profile, round, { live: data.mode === 'live', net });
  return out;
}

// The daily look at a store test: moves an accepted one on, and asks for numbers when it is time.
export async function checkStore(appDir, profile, round, { today, net }) {
  const { id, data, phase } = round;
  if (data.stopWanted) return { level: 'late', ...(await stopStore(appDir, profile, id, { why: data.stopWanted, today, net })), say: `ended: ${data.stopWanted}` };
  if (data.handWanted) return { level: 'late', say: `stop it in the Play Console (${data.handWanted}), then record it` };
  if (phase === 'sending') {
    if (data.spec.store === 'play') return { level: 'soon', say: 'waits for the owner to start it in the Play Console' };
    const went = await startStore(appDir, profile, id, { today, net });
    return { level: went.state === 'REJECTED' ? 'late' : went.waitsForOwner ? 'soon' : 'ok', say: went.say };
  }
  if (data.result?.status === 'winner') return { level: 'soon', say: `${data.result.say}. It waits for the owner` };
  const last = data.looks?.at(-1)?.through ?? data.startedOn;
  const due = data.due ?? data.plan.due;
  if (today >= due || addDays(last, 7) <= today) return { level: today > addDays(due, 7) ? 'late' : 'soon', say: `type over the numbers of the ${RULES[data.spec.store].name} results page (the last ones are of ${last}; the result is due on ${due})` };
  return { level: 'ok', say: data.seen?.say ?? 'running', due };
}
