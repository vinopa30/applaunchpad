// The research step: what the researcher needs (the work file), and what is made of its answer: how long
// similar games have kept each ad, the ideas behind them, and one verdict per market.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appPaths } from '../paths.mjs';
import { addFinding, findingId, forArea, stale } from '../research.mjs';
import { listRounds } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate, validate } from '../schema.mjs';
import {
  assertFresh, COUNTRIES, daysBetween, loadPlatforms, localDate, parseMarket, PLATFORMS, readJson, staleFacts,
} from './facts.mjs';
import { breakEven, show } from './money.mjs';
import { files, inStore, move } from './round.mjs';

export const KEPT_DAYS = 30;
export const STRONG_DAYS = 90;
const MANY_VERSIONS = 5;
const ADS_AREAS = [13, 14, 15, 16, 17, 18, 19, 20];
const ENGLISH = ['US', 'GB', 'CA', 'AU', 'NZ', 'IE'];
const VERDICTS = ['first', 'later', 'skip'];

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isWeb = (v) => isText(v) && /^https?:\/\/[^\s/]+\S*$/.test(v);
const cell = (text) => String(text).replace(/\s+/g, ' ').replaceAll('|', '/').trim();

const storesOf = (profile) => ['apple', 'play'].filter((s) => profile.devices[s].length > 0);
const englishListing = (profile) => profile.locales.length === 0 || profile.locales.some((l) => l.startsWith('en'));

// Everything the researcher is told. It goes into its prompt, so nothing private is in it.
export function makeWork(appDir, round, profile, { today = localDate() } = {}) {
  const platforms = loadPlatforms(appDir);
  const countries = englishListing(profile) ? ENGLISH : [];
  const last = listRounds(appDir, 'ads').filter((id) => id !== round.id).reverse()
    .map((id) => readJson(files(appDir, id).results, null)).find(Boolean) ?? null;
  const old = new Set(stale(appDir, { today }).map((f) => f.id));
  const work = {
    today,
    genre: profile.genre,
    description: profile.description,
    mainTarget: profile.devices.mainTarget,
    stores: storesOf(profile),
    platforms: PLATFORMS.map((id) => ({ id, name: platforms[id].name })),
    countries,
    countriesNote: countries.length > 0 ? 'where an English listing can be read' : `the listing is in ${profile.locales.join(', ')}: choose the countries where that is read`,
    similarGames: forArea(appDir, 1).map(({ id, text, source }) => ({ id, text, source })),
    breakEven: countries.map((country) => ({ country, ...breakEven(profile, country) })),
    factsToReadAgain: staleFacts(platforms, PLATFORMS, today),
    alreadyFound: ADS_AREAS.flatMap((n) => forArea(appDir, n)).map((f) => ({ ...f, readAgain: old.has(f.id) })),
    // what it taught, without what was spent
    lastRound: last && last.ads.map(({ title, market, words }) => ({ title, market, words })),
    findingsFile: inStore(appDir, files(appDir, round.id).found),
  };
  const file = files(appDir, round.id).work;
  writeJsonAtomic(file, work);
  return { file, ...work };
}

// Days an ad has run as far as the library shows, or null when it does not show a start.
export function daysRunning(ad, readOn) {
  if (!ad.startedOn) return null;
  const end = ad.lastShownOn ?? (ad.active ? readOn : null);
  return end === null ? null : daysBetween(ad.startedOn, end);
}

// The ads of similar games by idea, those kept longest and shared most first; and the games still testing.
export function groupAds(ads, readOn) {
  const timed = ads.map((ad) => ({ ...ad, days: daysRunning(ad, readOn) }));
  const ideas = new Map();
  for (const ad of timed) {
    const key = ad.idea.trim().toLowerCase();
    if (!ideas.has(key)) ideas.set(key, { idea: ad.idea.trim(), ads: [] });
    ideas.get(key).ads.push(ad);
  }
  const grouped = [...ideas.values()].map(({ idea, ads: own }) => {
    const kept = own.filter((a) => a.days !== null && a.days >= KEPT_DAYS).sort((a, b) => b.days - a.days);
    const keptGames = [...new Set(kept.map((a) => a.game))];
    const versions = Math.max(0, ...own.map((a) => a.versions ?? 0));
    const signal = keptGames.length > 1 ? 'shared-pattern' : kept.length > 0 ? 'long-running' : versions >= MANY_VERSIONS ? 'many-variants' : null;
    return {
      idea,
      kept: kept.length,
      strong: kept.filter((a) => a.days >= STRONG_DAYS).length,
      longest: kept[0]?.days ?? null,
      games: keptGames,
      versions,
      signal,
      best: kept[0] ?? own.slice().sort((a, b) => (b.versions ?? 0) - (a.versions ?? 0))[0],
      ads: own,
    };
  }).sort((a, b) => b.games.length - a.games.length || (b.longest ?? -1) - (a.longest ?? -1) || b.versions - a.versions);
  const testing = [...new Set(timed.map((a) => a.game))].filter((game) => {
    const own = timed.filter((a) => a.game === game && a.days !== null);
    return own.length > 1 && own.every((a) => a.days < KEPT_DAYS);
  });
  return { ideas: grouped, testing, undated: timed.filter((a) => a.days === null).length };
}

function checkFound(found, { today }) {
  const problems = [];
  const say = (where, text) => problems.push(`${where}: ${text}`);
  if (!isDate(String(found?.readOn)) || found.readOn > today) say('readOn', 'must be the day of the research, not in the future');
  else if (daysBetween(found.readOn, today) > 60) say('readOn', 'is more than 60 days ago: do the research again');
  for (const key of ['libraries', 'ads', 'findings', 'markets', 'outreach']) if (!Array.isArray(found?.[key])) say(key, 'must be a list (it may be empty)');
  if (problems.length > 0) return problems;
  found.libraries.forEach((l, i) => {
    if (!isText(l?.name) || !isWeb(l?.url) || !isText(l?.shows)) say(`libraries[${i}]`, 'needs name, url and what it shows today');
  });
  found.ads.forEach((ad, i) => {
    const where = `ads[${i}]`;
    for (const key of ['game', 'library', 'idea', 'format', 'opening', 'text', 'cta']) if (!isText(ad?.[key])) say(where, `${key} is missing`);
    if (!isWeb(ad?.url)) say(where, 'url must be the page where the ad was seen');
    for (const key of ['startedOn', 'lastShownOn']) {
      const date = ad?.[key];
      if (date !== null && !(isDate(String(date)) && date <= found.readOn)) say(where, `${key} must be a date up to ${found.readOn}, or null when the library does not show it`);
    }
    if (ad?.startedOn && ad.lastShownOn && ad.lastShownOn < ad.startedOn) say(where, 'was last shown before it started');
    if (typeof ad?.active !== 'boolean') say(where, 'active must be true or false');
    if (ad?.versions !== null && !(Number.isInteger(ad?.versions) && ad.versions > 0)) say(where, 'versions must be a whole number, or null when the library does not show it');
  });
  found.findings.forEach((f, i) => {
    const { ok, problems: wrong } = validate('finding', f);
    if (!ok) say(`findings[${i}]`, wrong.join('; '));
    else if (!ADS_AREAS.includes(Number(f.area)) || Number(f.area) === 19) say(`findings[${i}]`, 'area must be 13 to 18, or 20 (19 is our own results)');
  });
  const seen = new Set();
  found.markets.forEach((m, i) => {
    const where = `markets[${i}]`;
    try {
      const { id } = parseMarket(m?.market);
      if (seen.has(id)) say(where, `${id} is there twice`);
      seen.add(id);
    } catch (err) {
      say(where, err.message);
    }
    if (!VERDICTS.includes(m?.verdict)) say(where, `verdict must be ${VERDICTS.join(', ')}`);
    for (const key of ['reason', 'reaches']) if (!isText(m?.[key])) say(where, `${key} is missing`);
    const c = m?.cost;
    if (c !== null && !(Number.isInteger(c?.lowCents) && c.lowCents > 0 && Number.isInteger(c.highCents) && c.highCents >= c.lowCents
      && /^[A-Z]{3}$/.test(c.currency ?? '') && ['install', 'buyer'].includes(c.per) && isWeb(c.source) && isDate(String(c.date)) && c.date <= today)) {
      say(where, 'cost must be {lowCents, highCents, currency, per: "install" or "buyer", source, date}, or null when no source was found');
    }
  });
  if (found.markets.length === 0) say('markets', 'has no market in it');
  found.outreach.forEach((o, i) => {
    for (const key of ['who', 'rules', 'draft']) if (!isText(o?.[key])) say(`outreach[${i}]`, `${key} is missing`);
    if (!isWeb(o?.where)) say(`outreach[${i}]`, 'where must be a public page');
  });
  return problems;
}

// What was found about the cost, in words that cannot be taken for a fact.
export function costWords(cost) {
  if (!cost) return 'no source found';
  const what = cost.per === 'install' ? 'an install, mostly of free apps (a buyer of a paid app costs more)' : 'a buyer';
  return `Estimate: ${show(cost.lowCents, cost.currency)} to ${show(cost.highCents, cost.currency)} for ${what}; ${cost.source}, ${cost.date}`;
}

export function minimumWords(budget) {
  const { campaignCents, adSetCents, currency, exclusive } = budget.value;
  const over = exclusive ? 'more than ' : '';
  const parts = [campaignCents > 0 && `${over}${show(campaignCents, currency)} a day per campaign`, adSetCents > 0 && `${over}${show(adSetCents, currency)} a day per ad set`].filter(Boolean);
  return `${parts.join(', ') || 'no minimum found'}${budget.confirmed ? '' : ' (unconfirmed)'}`;
}

// A verdict with what speaks against it, worked out rather than taken on trust.
function weigh(profile, platforms, m) {
  const market = parseMarket(m.market);
  const even = breakEven(profile, market.country);
  const warnings = [...(even.flags ?? [])];
  if (even.cents === null) warnings.push(`no break-even: ${even.why}`);
  else if (m.cost && m.cost.currency === even.currency && m.cost.lowCents > even.at15) {
    warnings.push(`even the low end of the estimate is above what a sale brings (${show(even.at15, even.currency)} at best): expect to lose money on each buyer`);
  } else if (m.cost && m.cost.currency !== even.currency) warnings.push(`the estimate is in ${m.cost.currency} and is not compared`);
  if (market.store === 'play') warnings.push('Google is changing its fees country by country; the 15% and 30% here may differ from the Play Console');
  const { paidApps } = platforms[market.platform].facts;
  if (!paidApps.confirmed && profile.price.amount !== 0) warnings.push('whether a paid app may run install ads here is not stated on an official page');
  return { ...m, market: market.id, platform: market.platform, country: market.country, store: market.store, breakEven: even, minimum: minimumWords(platforms[market.platform].facts.budget), warnings };
}

function adsMarkdown({ ideas, testing, undated }, found) {
  const lines = [
    '# Ads that similar games keep running', '',
    `Read on ${found.readOn}. Kept means ${KEPT_DAYS} days or more, strong ${STRONG_DAYS} or more. These are signals, not proof.`, '',
    '## What each library shows today', '', ...(found.libraries.map((l) => `- ${l.name} (${l.url}): ${l.shows}`)), '', '## Ideas', '',
  ];
  if (ideas.length === 0) lines.push('No ad was found.');
  for (const i of ideas) {
    const kept = i.kept > 0 ? `${i.kept} kept, ${i.strong} strong, longest ${i.longest} days, by ${i.games.length} game${i.games.length === 1 ? '' : 's'}` : 'none kept long enough to count';
    lines.push(`### ${i.idea}`, '', `${kept}${i.signal ? ` (signal: ${i.signal})` : ''}`, '');
    for (const a of i.ads) {
      const length = typeof a.seconds === 'number' ? `, ${a.seconds} s` : '';
      const ran = a.days === null ? 'start not shown' : `${a.days} days`;
      lines.push(`- ${a.game}, ${a.library}, ${ran}, ${a.versions ?? 'unknown number of'} version(s), ${a.format}${length}. Opens: ${a.opening} Says: ${a.text} Button: ${a.cta}. ${a.url}`);
    }
    lines.push('');
  }
  if (testing.length > 0) lines.push(`Still testing, so it says little (every dated ad is newer than ${KEPT_DAYS} days): ${testing.join(', ')}.`, '');
  if (undated > 0) lines.push(`${undated} ad(s) have no start date in their library and are not counted as kept.`, '');
  return lines.join('\n');
}

function roundMarkdown(markets, platforms, found, profile) {
  const lines = ['# Ads research', '', `Read on ${found.readOn}. Costs are estimates by others, never facts. Nothing has been bought or set up.`, ''];
  for (const verdict of VERDICTS) {
    const own = markets.filter((m) => m.verdict === verdict);
    if (own.length === 0) continue;
    lines.push(`## ${{ first: 'Test first', later: 'Test later', skip: 'Skip' }[verdict]}`, '');
    for (const m of own) {
      const { facts, name } = platforms[m.platform];
      const e = m.breakEven;
      lines.push(
        `### ${name}, ${COUNTRIES[m.country]?.name ?? m.country}, ${m.store === 'apple' ? 'App Store' : 'Google Play'} (\`${m.market}\`)`, '',
        `- Why: ${m.reason}`,
        `- Reaches: ${m.reaches}`,
        `- Break-even per buyer: ${e.cents === null ? `cannot be worked out (${e.why})` : `${show(e.at15, e.currency)} at a 15% store cut, ${show(e.at30, e.currency)} at 30%`}`,
        ...(e.working ?? []).map((w) => `  - ${w}`),
        `- Cost found: ${costWords(m.cost)}`,
        `- Smallest budget: ${m.minimum}`,
        ...['age', 'kids', 'paidApps'].map((k) => `- Rule${facts[k].confirmed ? '' : ' (unconfirmed)'}: ${facts[k].value} ${facts[k].source}`),
        ...m.warnings.map((w) => `- Note: ${w}`),
        '',
      );
    }
  }
  if (profile.price.products.length > 0) lines.push('In-app purchases would raise what a buyer is worth; that is not counted.', '');
  return lines.join('\n');
}

// Takes the researcher's answer. Refuses all of it, with every reason, or files all of it.
export function takeResearch(appDir, round, profile, found, { today = localDate() } = {}) {
  const problems = checkFound(found, { today });
  if (problems.length > 0) throw new Error(`the research was not taken:\n- ${problems.join('\n- ')}`);
  const platforms = loadPlatforms(appDir);
  const used = [...new Set(found.markets.map((m) => parseMarket(m.market).platform))];
  assertFresh(platforms, used, today);

  const groups = groupAds(found.ads, found.readOn);
  const fromIdeas = groups.ideas.filter((i) => i.signal).map((i) => ({
    idea: i.idea,
    finding: {
      area: 13,
      date: found.readOn,
      source: i.best.url,
      sureness: 'seen',
      text: `Ad idea "${i.idea}": ${i.kept > 0 ? `kept ${i.longest} days at longest, by ${i.games.length} similar game(s) (${i.games.join(', ')})` : `up to ${i.versions} versions at once`}. Opens: ${i.best.opening} signal: ${i.signal}`,
    },
  }));
  // tried before anything is written, so that a refusal leaves nothing behind
  const all = [...found.findings, ...fromIdeas.map((i) => i.finding)];
  const refused = [];
  const dry = path.join(files(appDir, round.id).dir, '.trial');
  for (const [i, f] of all.entries()) {
    try {
      trial(f, today, dry);
    } catch (err) {
      refused.push(`${i < found.findings.length ? `findings[${i}]` : `the idea "${fromIdeas[i - found.findings.length].idea}"`}: ${err.message}`);
    }
  }
  if (refused.length > 0) throw new Error(`the research was not taken:\n- ${refused.join('\n- ')}`);
  const added = all.filter((f) => addFinding(appDir, f, { today }).added).length;

  const at = files(appDir, round.id);
  const markets = found.markets.map((m) => weigh(profile, platforms, m)).sort((a, b) => VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict));
  const ideas = groups.ideas.map((i) => {
    const own = fromIdeas.find((f) => f.idea === i.idea);
    return { idea: i.idea, kept: i.kept, strong: i.strong, longest: i.longest, games: i.games, signal: i.signal, finding: own ? findingId(own.finding) : null };
  });
  const names = [...new Set(found.ads.map((a) => a.game.trim()))];
  writeJsonAtomic(at.found, { readOn: found.readOn, markets, ideas, testing: groups.testing, otherNames: names });
  writeFileSync(at.research, roundMarkdown(markets, platforms, found, profile));
  const { research } = appPaths(appDir);
  mkdirSync(research, { recursive: true });
  writeFileSync(path.join(research, 'ads.md'), adsMarkdown(groups, found));
  if (found.outreach.length > 0) {
    writeFileSync(at.outreach, `# Unpaid routes\n\nDrafts for the owner to send; nothing here was sent.\n\n${found.outreach.map((o) => `## ${cell(o.who)}\n\n${o.where}\n\nTheir rules: ${o.rules}\n\n> ${o.draft.trim().replaceAll('\n', '\n> ')}\n`).join('\n')}`);
  }
  move(appDir, round, 'pick', { pick: null });
  return {
    round: round.id, findingsAdded: added, ideas, testing: groups.testing, undatedAds: groups.undated,
    markets: markets.map((m) => ({ market: m.market, verdict: m.verdict, warnings: m.warnings })), report: inStore(appDir, at.research),
  };
}

// addFinding's own checks, run against a folder that does not exist yet and is thrown away.
function trial(finding, today, dir) {
  try {
    addFinding(dir, finding, { today });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function readResearch(appDir, id) {
  const found = readJson(files(appDir, id).found, null);
  if (!found) throw new Error(`round ${id} has no research yet (sl-ads research)`);
  return found;
}
