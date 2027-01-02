// The owner's pick, and what the budget can do: how it is split, how long each test runs, what it can show.
import { approvedAsk, askState, putAsk } from '../desk.mjs';
import { loadProfile, saveProfile } from '../profile.mjs';
import { isDate } from '../schema.mjs';
import { loadPlatforms, localDate, parseMarket, PLATFORMS } from './facts.mjs';
import {
  breakEven, costPerBuyer, evenSplit, FEWEST_BUYERS, parseBudget, proves, show,
} from './money.mjs';
import { costWords, readResearch } from './research.mjs';
import { move, needPhase } from './round.mjs';

export const TEST_DAYS = 14; // two whole weeks, so that every weekday counts twice
const SHORTEST_DAYS = 3; // under this a platform has barely started showing an ad
const PLANNED_IDEAS = 3; // until the kit says how many

export const pickId = (round) => `ads.${round.id}.pick`;

// The least a day must have: the campaign's own minimum, or that of its ad sets together (one per idea).
function dailyMinimum({ value }, ideas) {
  const { campaignCents, adSetCents, exclusive } = value;
  const over = exclusive ? 1 : 0;
  return Math.max(campaignCents > 0 ? campaignCents + over : 0, adSetCents > 0 ? (adSetCents + over) * ideas : 0);
}

// One row per market, in test order; the cents add up to exactly the budget. A "total" budget is spent one
// market after another, a "day" budget on all of them side by side.
export function splitBudget(budget, markets, { profile, platforms, ideasOf = () => PLANNED_IDEAS }) {
  const shares = evenSplit(budget.cents, markets.length);
  return markets.map((id, i) => {
    const { platform, country } = parseMarket(id);
    const { facts, name } = platforms[platform];
    const ideas = ideasOf(id);
    const even = breakEven(profile, country);
    const minimum = dailyMinimum(facts.budget, ideas);
    const comparable = facts.budget.value.currency === budget.currency;
    const notes = [];
    let problem = null;
    let days = TEST_DAYS;
    if (budget.per === 'total') {
      if (comparable && minimum > 0) days = Math.min(days, Math.floor(shares[i] / minimum));
      days = Math.min(days, shares[i]); // at least a cent a day
      if (days < SHORTEST_DAYS) problem = `${name} needs at least ${show(minimum, budget.currency)} a day for ${ideas} idea${ideas === 1 ? '' : 's'}; ${show(shares[i], budget.currency)} does not last ${SHORTEST_DAYS} days`;
    } else if (comparable && shares[i] < minimum) {
      problem = `${name} needs at least ${show(minimum, budget.currency)} a day for ${ideas} idea${ideas === 1 ? '' : 's'}; its share is ${show(shares[i], budget.currency)}`;
    }
    if (!comparable && minimum > 0) notes.push(`the platform states its minimum in ${facts.budget.value.currency}; check it against the ad manager before paying`);
    const spend = budget.per === 'total' ? shares[i] : shares[i] * TEST_DAYS;
    const daily = budget.per === 'total' ? Math.floor(shares[i] / Math.max(1, days)) : shares[i];
    if (facts.advisedDailyTimesTarget && daily < even.cents * facts.advisedDailyTimesTarget.value) {
      notes.push(`${name} advises ${show(even.cents * facts.advisedDailyTimesTarget.value, budget.currency)} a day at this break-even; with less it may hardly run`);
    }
    const can = proves(spend, even.cents);
    if (!can.enough) {
      notes.push(`too small to tell anything about cost: even at break-even it buys about ${can.expected} buyer${can.expected === 1 ? '' : 's'}, and ${FEWEST_BUYERS} are needed. It shows only that the ads run.`);
    } else if (ideas > 1 && can.expected / ideas < FEWEST_BUYERS) {
      notes.push(`enough to judge the market (about ${can.expected} buyers at break-even), not to choose between ${ideas} ideas`);
    }
    return { market: id, cents: shares[i], spend, days, daily, ideas, breakEven: even, can, notes, problem };
  });
}

// What the numbers would look like if buyers cost exactly break-even.
export function proofWords(row, currency) {
  const { can, spend, breakEven: even } = row;
  if (can.expected < 1) return `${show(spend, currency)} does not pay for one buyer at break-even (${show(even.cents, currency)})`;
  const { low, high } = costPerBuyer(spend, can.expected);
  return `${show(spend, currency)} buys about ${can.expected} buyers at break-even (${show(even.cents, currency)}); the cost per buyer would then be known only as between ${show(low, currency)} and ${high === null ? 'any amount' : show(high, currency)}`;
}

// The question on the desk. It names no budget: that is the owner's to write.
export function askPick(appDir, round, profile) {
  needPhase(round, 'pick');
  const { markets } = readResearch(appDir, round.id);
  const facts = markets.map((m) => {
    const e = m.breakEven;
    const even = e.cents === null ? `no break-even (${e.why})` : `a buyer may cost ${show(e.at15, e.currency)} at a 15% store cut, ${show(e.at30, e.currency)} at 30%`;
    const need = e.cents === null ? '' : ` To tell anything: ${show(e.cents * FEWEST_BUYERS, e.currency)} or more.`;
    return { label: `${m.market}: ${{ first: 'test first', later: 'test later', skip: 'skip' }[m.verdict]}`, value: `${m.reason} ${even}. ${costWords(m.cost)}. Smallest budget: ${m.minimum}.${need}${m.warnings.length > 0 ? ` Note: ${m.warnings.join('; ')}.` : ''}` };
  });
  const first = markets.filter((m) => m.verdict === 'first').map((m) => m.market);
  return putAsk(appDir, {
    id: pickId(round),
    part: 'ads',
    kind: 'markets',
    title: 'Where to test ads, and with how much',
    facts,
    text: `Markets: ${first.join(', ') || '(none suggested)'}\nBudget: (write it as 300 USD total, or 20 USD day)`,
    why: 'Nothing is bought here. The budget is only what the plan is worked out for; you create and switch on the campaigns yourself.',
    warning: `Under ${FEWEST_BUYERS} buyers a test cannot say whether an ad pays.`,
  });
}

// What the owner wrote on the desk, when they approved it there.
function saidOnDesk(appDir, round) {
  const id = pickId(round);
  const state = askState(appDir, id);
  if (!state || state.state === null) return null;
  const { text } = approvedAsk(appDir, id); // throws on "no" and "change"
  const line = (name) => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(text)?.[1].trim();
  return { markets: (line('Markets') ?? '').split(',').map((m) => m.trim()).filter(Boolean), budget: line('Budget') ?? '' };
}

// Records the owner's decision. on is the day they said it.
export function decide(appDir, round, { markets, budget: said, on }, { today = localDate() } = {}) {
  needPhase(round, 'pick');
  if (!isDate(String(on)) || on > today) throw new Error('--on must be the day the owner decided, YYYY-MM-DD, not in the future');
  const ids = [...new Set(markets.map((m) => parseMarket(m).id))];
  if (ids.length === 0) throw new Error('name at least one market');
  const budget = parseBudget(said);
  const profile = loadProfile(appDir);
  const known = readResearch(appDir, round.id).markets;
  const unknown = ids.filter((id) => !known.some((m) => m.market === id));
  if (unknown.length > 0) throw new Error(`not researched in this round: ${unknown.join(', ')}`);
  const desk = saidOnDesk(appDir, round);
  if (desk) {
    let same = false;
    try {
      same = [...desk.markets].sort().join() === [...ids].sort().join() && JSON.stringify(parseBudget(desk.budget)) === JSON.stringify(budget);
    } catch { /* what is on the desk cannot be read as an answer, so it is not the same */ }
    if (!same) throw new Error(`the owner approved something else on the desk (markets ${desk.markets.join(', ') || 'none'}; budget ${desk.budget || 'none'}); settle which one holds and put the question again`);
  }
  for (const id of ids) {
    const even = breakEven(profile, parseMarket(id).country);
    if (even.cents === null) throw new Error(`a test needs a break-even to be judged by: ${even.why}`);
  }
  if (budget.currency !== profile.price.currency) throw new Error(`the budget has to be in ${profile.price.currency}, the currency of the price, so that the two can be compared`);

  // test order: the research verdict, then the order the platforms are worth trying in
  const rank = (id) => known.findIndex((m) => m.market === id);
  const verdictOf = (id) => ['first', 'later', 'skip'].indexOf(known[rank(id)].verdict);
  const ordered = ids.sort((a, b) => verdictOf(a) - verdictOf(b)
    || PLATFORMS.indexOf(parseMarket(a).platform) - PLATFORMS.indexOf(parseMarket(b).platform) || rank(a) - rank(b));
  const rows = splitBudget(budget, ordered, { profile, platforms: loadPlatforms(appDir) });
  const broken = rows.filter((r) => r.problem);
  if (broken.length > 0) throw new Error(`the budget does not reach for these markets, so nothing was recorded; fewer markets or more budget:\n- ${broken.map((r) => `${r.market}: ${r.problem}`).join('\n- ')}`);

  saveProfile(appDir, { ...profile, ads: { ...profile.ads, markets: ordered, budget, decidedOn: on } });
  const pick = { markets: ordered, budget, decidedOn: on };
  move(appDir, round, 'kit', { pick });
  return {
    ...pick,
    split: rows.map((r) => ({ market: r.market, share: show(r.cents, budget.currency), days: r.days, whatItCanShow: proofWords(r, budget.currency), enough: r.can.enough, notes: r.notes })),
  };
}

// The decision of this round; one from an earlier round does not count.
export function picked(round) {
  if (!round.data.pick) throw new Error('the owner has not picked the markets and the test budget for this round (sl-ads decide)');
  return round.data.pick;
}

// The two numbers Apple needs in a campaign link. They are on App Store Connect's campaign link page.
export function appleLink(appDir, { appId, providerToken, on }) {
  if (!/^\d{5,15}$/.test(appId ?? '') || !/^\d{3,15}$/.test(providerToken ?? '')) throw new Error('the Apple ID and the provider token are plain numbers, from App Store Connect');
  if (!isDate(String(on))) throw new Error('--on must be a date, YYYY-MM-DD');
  const profile = loadProfile(appDir);
  if (profile.ids.ascAppId && profile.ids.ascAppId !== appId) throw new Error(`the profile already has another Apple ID (${profile.ids.ascAppId})`);
  saveProfile(appDir, {
    ...profile,
    ids: { ...profile.ids, ascAppId: appId },
    ads: { ...profile.ads, appleProviderToken: providerToken },
    recordedOn: { ...profile.recordedOn, 'apple-campaign-link': on },
  });
  return { ascAppId: appId, appleProviderToken: providerToken };
}
