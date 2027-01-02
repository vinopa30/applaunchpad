// The hand-off: the approved files in one folder per platform, the plan worked out from the owner's budget,
// and what to press where. It creates no campaign and spends nothing; the owner does that.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../desk.mjs';
import { appPaths } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import {
  assertFresh, COUNTRIES, loadPlatforms, localDate, parseMarket, slug,
} from './facts.mjs';
import { breakEven, FEWEST_BUYERS, LAG_DAYS, show } from './money.mjs';
import { picked, proofWords, splitBudget, TEST_DAYS } from './plan.mjs';
import { approvedAds } from './review.mjs';
import { files, inStore, move, needPhase } from './round.mjs';

const storeName = (store) => (store === 'apple' ? 'App Store' : 'Google Play');

// What the owner does on each platform. The button names change; what to choose does not.
export const STEPS = {
  'apple-ads': (c) => [
    'In Apple Ads (Advanced), make a campaign for the app in the country above, placement "Search results".',
    `Daily budget ${c.daily}. There is no total budget to set: switch the campaign off yourself after ${c.days} days.`,
    'One ad group. Turn Search Match off, so that only the words in SEARCH-WORDS.txt are paid for.',
    'Add the search words with their match type. Set the highest bid per tap no higher than you are ready to lose on one tap; it must be under the daily budget.',
    'Leave the audience open, or set 18 and over (19 in Canada). An age setting also leaves out people who switched personalised ads off.',
    `Name the campaign exactly \`${c.tags[0]}\`, so that the results can be matched.`,
  ],
  meta: (c) => [
    `Make a campaign with the objective "App promotion" for this app, in the ${c.storeName}. Name it after the market.`,
    `One ad set per idea, named with the idea's tag. ${c.money} Age 18 and over. Devices: ${c.devices}.`,
    'In each ad set one ad, also named with the tag: the 9:16 video for Reels and Stories, the 4:5 video and picture for the feed, and the text variants.',
    'Give the tagged store link of LINKS.txt as the store address. If the form does not take it, use the objective "Traffic" with that link, or the store will not count the ad on its own.',
    'Turn off automatic changes to pictures, text and music: what was approved is what should run.',
  ],
  google: (c) => [
    'Put the videos on the app\'s YouTube channel first, unlisted, and not marked as made for kids.',
    `Make an App campaign for installs and pick the app, ${c.storeName}, and the country above.`,
    `One ad group per idea, named with its tag. Each takes up to 5 headlines and 5 descriptions, which Google mixes. An ad group has no budget of its own: give the campaign ${c.daily} a day for ${c.days} days. A day can cost twice that, so look at the total before the last days.`,
    'Google counts its own installs here; the tagged link is not used. An iPhone or iPad app may need an analytics kit before installs are counted. If it asks for one, stop: that changes the app and its privacy answers.',
  ],
  reddit: (c) => [
    `Make a campaign for app promotion with the tagged store link of LINKS.txt, ${c.storeName}. If it insists on a measurement partner, use the traffic objective with the same link.`,
    `One ad group per idea, named with its tag. ${c.money} Devices: ${c.devices}. Age 18 and over.`,
    'Choose communities about the subject, and read the rules of each. Switch comments on only if somebody will answer them.',
  ],
  tiktok: (c) => [
    `Make a campaign for app promotion in TikTok Ads Manager with the tagged store link of LINKS.txt, ${c.storeName}. If it refuses, use the traffic objective with the same link.`,
    `One ad group per idea, named with its tag. ${c.money} Placement TikTok only. Devices: ${c.devices}.`,
    'Set the age to 18 and over. This is required for anything that may appeal to under-13s.',
    'Turn off automatic changes to the creative.',
  ],
  snapchat: (c) => [
    `An app install ad takes no link, so the store cannot count it on its own. To have it counted, make a website ad with the tagged store link of LINKS.txt (${c.storeName}); whether Snapchat takes a store page there is not confirmed.`,
    `One ad set per idea, named with its tag. ${c.money} Age 18 and over. Devices: ${c.devices}.`,
    'The brand name is the app\'s name, 25 characters at most.',
  ],
};

// The rule in numbers, for a market and for one idea of it, fixed before anything runs.
function ruleLines(row, currency) {
  const { platform, store } = parseMarket(row.market);
  const hidden = platform !== 'apple-ads' && store === 'apple';
  const { can, spend, breakEven: even } = row;
  return [
    hidden
      ? `- Stop early: the tag shows visits but no buyers, and ${show(can.stopWithHidden, currency)} was already spent ${LAG_DAYS} days ago. (Apple shows buyers of a tag only from 5. No visits either means that the tag did not arrive: that says nothing about the ad.)`
      : `- Stop early: not one buyer, and ${show(can.stopWithNone, currency)} was already spent ${LAG_DAYS} days ago.`,
    '- No other look before the end counts: checking daily until it looks good or bad finds something by luck.',
    `- At the end, with ${show(spend, currency)} spent:`,
    ...(can.stopAt === null ? [] : [`  - ${can.stopAt} buyer${can.stopAt === 1 ? '' : 's'} or fewer: stop. Even the kindest reading costs more than ${show(even.cents, currency)} a buyer.`]),
    `  - ${can.moreFrom} buyers or more: more budget is justified. Even the harshest reading is within break-even.`,
    `  - in between: undecided. Under ${FEWEST_BUYERS} buyers it says nothing; from ${FEWEST_BUYERS} on, go on at the same budget or end it.`,
  ];
}

function planText({ round, budget, rows, left, platforms, ads }) {
  const { currency } = budget;
  const lines = [
    `# Ads test plan, round ${round.id}`, '',
    `Budget set by the owner on ${round.data.pick.decidedOn}: ${show(budget.cents, currency)} ${budget.per === 'total' ? 'in total' : 'a day'}. No campaign exists yet and nothing is spent until the owner switches one on.`, '',
    budget.per === 'total' ? 'The markets are tested one after another, in this order:' : `The markets run side by side for ${TEST_DAYS} days:`, '',
    '| Order | Market | Share | Days | A day | Buyers at break-even |', '|---|---|---|---|---|---|',
    ...rows.map((r, i) => `| ${i + 1} | ${r.market} | ${show(r.cents, currency)}${budget.per === 'day' ? ' a day' : ''} | ${r.days} | ${show(r.daily, currency)} | about ${r.can.expected} |`),
    `| | Together | ${show(rows.reduce((s, r) => s + r.cents, 0), currency)}${budget.per === 'day' ? ' a day' : ''} | | | |`, '',
    budget.per === 'day' ? `Over ${TEST_DAYS} days that is ${show(rows.reduce((s, r) => s + r.spend, 0), currency)}.\n` : '',
  ];
  rows.forEach((r, i) => {
    const { country, platform, store } = parseMarket(r.market);
    const own = ads.filter((a) => a.market === r.market);
    lines.push(
      `## ${i + 1}. ${platforms[platform].name}, ${COUNTRIES[country]?.name ?? country}, ${storeName(store)}`, '',
      `Ads: ${own.map((a) => `${a.title} (\`${a.tag}\`)`).join('; ')}.`, '',
      `Break-even: ${show(r.breakEven.cents, currency)} a buyer, at a ${r.breakEven.cut}% store cut. Working:`,
      ...r.breakEven.working.map((w) => `- ${w}`), ...r.breakEven.flags.map((f) => `- Note: ${f}`), '',
      `What it can show: ${proofWords(r, currency)}.`, ...r.notes.map((n) => `- ${n}`), '', 'The rule:', ...ruleLines(r, currency),
      `- The same rule holds for one idea alone, with its own spend and buyers; \`sl-ads results\` works it out.`, '',
      `Overspending: ${platforms[platform].facts.overspend.value}${platforms[platform].facts.overspend.confirmed ? '' : ' (unconfirmed)'}`, '',
    );
  });
  if (left.length > 0) lines.push('## Left out', '', ...left.map((l) => `- ${l.id}: ${l.why}`), '');
  lines.push(
    '## Open', '',
    '- No platform\'s own pages say whether a paid app may run install ads. The first test on each settles it; if one is refused, write down the words it used.',
    '- Whether a tagged store link survives inside an app install ad is not stated either. Check after two days that the tag shows in the store\'s own analytics.',
    '- An ad may only run on the platform its folder is for: the free areas differ.', '',
  );
  return lines.join('\n');
}

export function makeHandoff(appDir, round, profile, { today = localDate() } = {}) {
  needPhase(round, 'review');
  const pick = picked(round);
  const platforms = loadPlatforms(appDir);
  const { ready, left } = approvedAds(appDir, round, profile);
  if (ready.length === 0) throw new Error(`the owner has approved no ad yet:\n- ${left.map((l) => `${l.id}: ${l.why}`).join('\n- ')}`);
  assertFresh(platforms, [...new Set(ready.map((a) => a.platform))], today);
  const ofMarket = (id) => ready.filter((a) => a.market === id);
  const markets = pick.markets.filter((id) => ofMarket(id).length > 0);
  for (const id of pick.markets) {
    if (!markets.includes(id)) left.push({ id, why: 'no ad of this market was approved, so its share went to the others' });
    const even = breakEven(profile, parseMarket(id).country);
    if (even.cents === null) throw new Error(`${id} has no break-even any more: ${even.why}`);
    if (even.currency !== pick.budget.currency) throw new Error('the price is now in another currency than the budget; the owner has to decide the budget again');
  }
  const rows = splitBudget(pick.budget, markets, { profile, platforms, ideasOf: (id) => ofMarket(id).length });
  const broken = rows.filter((r) => r.problem);
  if (broken.length > 0) throw new Error(`the budget does not reach for what was approved:\n- ${broken.map((r) => `${r.market}: ${r.problem}`).join('\n- ')}`);
  if (rows.reduce((sum, r) => sum + r.cents, 0) !== pick.budget.cents) throw new Error('the shares do not add up to the budget'); // a guard: money must be exact

  const { dir, handoff } = files(appDir, round.id);
  const making = mkdtempSync(path.join(dir, '.handoff-'));
  try {
    for (const row of rows) {
      const { platform, country, store } = parseMarket(row.market);
      const own = ofMarket(row.market);
      const folder = path.join(making, platform, slug(row.market).slice(platform.length + 1));
      mkdirSync(folder, { recursive: true });
      for (const ad of own) {
        if (ad.keywords) {
          writeFileSync(path.join(folder, 'SEARCH-WORDS.txt'), `${ad.keywords.map((k) => `${k.term}\t${k.match}`).join('\n')}\n`);
          continue;
        }
        const at = path.join(folder, ad.idea);
        mkdirSync(at);
        for (const f of ad.files) {
          const to = path.join(at, path.basename(f.file));
          copyFileSync(path.join(appPaths(appDir).store, f.file), to);
          if (sha256(readFileSync(to)) !== f.sha) throw new Error(`${f.file} changed while it was copied; nothing was handed over`);
        }
        writeFileSync(path.join(at, 'TEXTS.txt'), `${ad.texts.map((t, i) => `Text ${i + 1}\n${Object.entries(t).map(([k, v]) => `${k}: ${v}`).join('\n')}`).join('\n\n')}\n`);
      }
      writeFileSync(path.join(folder, 'LINKS.txt'), `${own.map((a) => `${a.idea}\t${a.tag}\t${a.link.url ?? `no link: ${a.link.why}`}`).join('\n')}\n`);
      const { currency } = pick.budget;
      const each = Math.floor((pick.budget.per === 'total' ? row.cents : row.daily) / own.length);
      const devices = profile.devices[store].includes(profile.devices.mainTarget)
        ? [profile.devices.mainTarget, ...profile.devices[store].filter((d) => d !== profile.devices.mainTarget)] : profile.devices[store];
      const steps = STEPS[platform]({
        days: row.days,
        daily: show(row.daily, currency),
        money: pick.budget.per === 'total'
          ? `Give each a lifetime budget of ${show(each, currency)} over ${row.days} days where one is offered, so that no day can overrun it; otherwise ${show(Math.floor(each / row.days), currency)} a day.`
          : `Give each ${show(each, currency)} a day, and an end date after ${row.days} days.`,
        storeName: storeName(store),
        devices: devices.map((d) => `${d}s`).join(', then '),
        tags: own.map((a) => a.tag),
      });
      const { facts, name } = platforms[platform];
      writeFileSync(path.join(folder, 'SETUP.md'), [
        `# ${name}: ${COUNTRIES[country]?.name ?? country}, ${storeName(store)}`, '',
        'The owner does this. Nothing here has been set up.', '',
        ...steps.map((s, i) => `${i + 1}. ${s}`), '', 'Before switching on, compare the total the platform shows with the share in `plan.md`. '
        + 'Then write down the day: `sl-ads started --on <date>`.', '', '## Its rules', '',
        ...Object.entries(facts).filter(([, f]) => typeof f.value === 'string').map(([k, f]) => `- ${k}: ${f.value}${f.confirmed ? '' : ' (unconfirmed)'} ${f.source}, ${f.checkedOn}`), '',
      ].join('\n'));
    }
    const plan = {
      round: round.id,
      budget: pick.budget,
      ads: ready.map(({ id, idea, title, market, tag, link }) => ({ id, idea, title, market, tag, link: link.url })),
      markets: rows.map(({ market, cents, spend, days, daily, breakEven: e, can }) => ({ market, cents, spend, days, daily, breakEvenCents: e.cents, cut: e.cut, ...can })),
      left,
    };
    writeJsonAtomic(path.join(making, 'plan.json'), plan);
    writeFileSync(path.join(making, 'plan.md'), planText({ round, budget: pick.budget, rows, left, platforms, ads: ready }));
    rmSync(handoff, { recursive: true, force: true });
    renameSync(making, handoff);
  } finally {
    rmSync(making, { recursive: true, force: true });
  }
  move(appDir, round, 'handoff');
  return { folder: inStore(appDir, handoff), ads: ready.map((a) => a.id), left, split: rows.map((r) => ({ market: r.market, share: show(r.cents, pick.budget.currency), days: r.days, notes: r.notes })) };
}
