// The two looks at every ad: an agent's "made for adults" verdict, then the owner's mark on the desk. Each
// holds for the ad exactly as it was seen.
import { approvedAsk, askState, listAsks, putAsk, removeAsk } from '../desk.mjs';
import { why as findingOf } from '../research.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { loadPlatforms, readJson } from './facts.mjs';
import { adNow, readAds, wordsNow } from './kit.mjs';
import { picked } from './plan.mjs';
import { files, move, needPhase } from './round.mjs';

const VERDICTS = ['pass', 'fail'];
const askId = (round, ad) => `ads.${round.id}.${ad.id}`;
const readVerdicts = (appDir, round) => readJson(files(appDir, round.id).adults, {});

// What the reviewer is given: pictures to open and words to read, and nothing of why we like the ad.
export function adultBatch(appDir, round) {
  const { ads } = readAds(appDir, round.id);
  const verdicts = readVerdicts(appDir, round);
  return ads.map((ad) => ({
    id: ad.id,
    print: ad.print,
    sheets: ad.files.filter((f) => f.sheet).map((f) => f.sheet),
    pictures: ad.files.filter((f) => f.kind === 'still').map((f) => f.file),
    texts: ad.texts ?? ad.keywords,
    verdict: verdicts[ad.id]?.print === ad.print ? verdicts[ad.id].verdict : null,
  }));
}

// list: [{id, print, verdict: 'pass'|'fail', reasons: []}], the reviewer's own answer.
export function recordAdults(appDir, round, list) {
  const { ads } = readAds(appDir, round.id);
  if (!Array.isArray(list) || list.length === 0) throw new Error('give a list of verdicts: [{id, print, verdict, reasons}]');
  const problems = [];
  const fresh = {};
  for (const v of list) {
    const ad = ads.find((a) => a.id === v?.id);
    const say = (text) => problems.push(`${v?.id}: ${text}`);
    if (!ad) say('there is no such ad in the kit');
    else if (v.print !== ad.print) say('the verdict is for another version of this ad (its print differs); it has to be looked at again');
    if (!VERDICTS.includes(v?.verdict)) say('verdict must be pass or fail');
    if (!Array.isArray(v?.reasons) || !v.reasons.every((r) => typeof r === 'string' && r.trim() !== '')) say('reasons must be a list of texts');
    else if (v.verdict === 'fail' && v.reasons.length === 0) say('a fail needs its reasons');
    if (ad) fresh[ad.id] = { print: v.print, verdict: v.verdict, reasons: v.reasons, at: new Date().toISOString() };
  }
  if (problems.length > 0) throw new Error(`no verdict was recorded:\n- ${problems.join('\n- ')}`);
  writeJsonAtomic(files(appDir, round.id).adults, { ...readVerdicts(appDir, round), ...fresh });
  const failed = list.filter((v) => v.verdict === 'fail');
  return { recorded: list.length, passed: list.length - failed.length, failed: failed.map(({ id, reasons }) => ({ id, reasons })) };
}

// Why an ad may not go on, or null.
export function heldBack(appDir, round, ad, verdicts = readVerdicts(appDir, round)) {
  if (!picked(round).markets.includes(ad.market)) return 'its market is no longer one the owner picked';
  const changed = adNow(appDir, ad);
  if (changed) return changed;
  const verdict = verdicts[ad.id];
  if (!verdict || verdict.print !== ad.print) return 'the "made for adults" reviewer has not seen it as it is now';
  return verdict.verdict === 'pass' ? null : `the "made for adults" reviewer failed it: ${verdict.reasons.join('; ')}`;
}

const label = { primary: 'primary text', headline: 'headline', description: 'description', text: 'text' };

// One ask per ad. An ad that may not go on is not asked about, and an earlier ask for it is taken back.
export function askReview(appDir, round) {
  needPhase(round, 'kit');
  const { ads, missing } = readAds(appDir, round.id);
  const platforms = loadPlatforms(appDir);
  const verdicts = readVerdicts(appDir, round);
  const held = [];
  const asked = [];
  for (const ad of ads) {
    const reason = heldBack(appDir, round, ad, verdicts);
    if (reason) {
      held.push({ id: ad.id, why: reason });
      continue;
    }
    const lacking = missing.filter((m) => m.idea === ad.idea && m.platforms.includes(ad.platform)).map((m) => `${m.kind === 'cuts' ? 'video' : 'picture'} ${m.shape}`);
    const facts = [
      { label: 'Where', value: `${platforms[ad.platform].name}, ${ad.market.split('/')[1]}, ${ad.market.endsWith('apple') ? 'App Store' : 'Google Play'}` },
      ...(ad.texts ?? []).flatMap((t, i) => Object.entries(t).map(([k, v]) => ({ label: `Text ${i + 1}, ${label[k] ?? k}`, value: v }))),
      ...(ad.keywords ? [{ label: 'Search words', value: ad.keywords.map((k) => `${k.term} (${k.match})`).join(', ') }] : []),
      { label: 'Store link', value: ad.link.url ?? ad.link.why },
      { label: 'Made for adults', value: `passed${verdicts[ad.id].reasons.length > 0 ? `: ${verdicts[ad.id].reasons.join('; ')}` : ''}` },
    ];
    const finding = findingOf(appDir, ad.finding);
    putAsk(appDir, {
      id: askId(round, ad),
      part: 'ads',
      kind: 'ad',
      title: `Ad: ${ad.title} (${ad.market})`,
      facts,
      media: ad.files.map((f) => f.file),
      why: `${ad.why} (research ${ad.finding}${finding ? `: ${finding.source}` : ''})`,
      ...(lacking.length > 0 ? { warning: `Not made for want of footage: ${lacking.join(', ')}.` } : {}),
      data: { ad, print: ad.print },
    });
    asked.push(askId(round, ad));
  }
  for (const { ask } of listAsks(appDir, { part: 'ads', kind: 'ad' })) {
    if (ask.id.startsWith(`ads.${round.id}.`) && !asked.includes(ask.id)) removeAsk(appDir, ask.id);
  }
  if (asked.length > 0) move(appDir, round, 'review');
  return { asked, held };
}

// The ads the owner approved as they are now, and why each of the others is not among them.
export function approvedAds(appDir, round, profile) {
  const verdicts = readVerdicts(appDir, round);
  const ready = [];
  const left = [];
  for (const ad of readAds(appDir, round.id).ads) {
    try {
      const { ask } = approvedAsk(appDir, askId(round, ad));
      if (ask.data.print !== ad.print) throw new Error('the kit was made again after it was approved; put it on the desk again');
      const reason = heldBack(appDir, round, ask.data.ad, verdicts) ?? wordsNow(appDir, round, profile, ask.data.ad);
      if (reason) throw new Error(reason);
      ready.push(ask.data.ad); // what was approved, never a later copy
    } catch (err) {
      left.push({ id: ad.id, why: err.message });
    }
  }
  return { ready, left };
}

export const waiting = (appDir, round) => listAsks(appDir, { part: 'ads' })
  .filter((s) => s.ask.id.startsWith(`ads.${round.id}.`)).map(({ ask }) => ({ id: ask.id, ...pickState(askState(appDir, ask.id)) }));
const pickState = ({ state, changed, note }) => ({ state, changed, note });
