// The content plan: which series go to which channels, how often, on what evidence, and four weeks laid out.
import { writeFileSync } from 'node:fs';
import { approvedAsk, canonical, putAsk, sha256 } from '../desk.mjs';
import { forArea, why } from '../research.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { addDays } from '../stats.mjs';
import { CHANNELS, FORMS, surfaceOf, wordingProblems } from './limits.mjs';
import { contentPaths, isObject, isText, PART, prepare, readJson } from './store.mjs';

export const PLAN_AREAS = Object.freeze([21, 22, 23, 24]);
const STALE_DAYS = 60;
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ASK = 'content.plan';

export const planHash = (plan) => sha256(canonical(plan));

// plan: {series: [{id, name, what, form, channels, findings}], perWeek: {<channel>: n}, calendar: [4 x [{day, channel, series}]], notes?}
export function planProblems(appDir, profile, plan, today) {
  if (!isObject(plan) || !Array.isArray(plan.series) || plan.series.length === 0) return ['the plan needs its series'];
  const out = [];
  const ids = new Set();
  const areas = new Set();
  for (const s of plan.series) {
    const say = (text) => out.push(`series "${s?.id}": ${text}`);
    if (!ID.test(s?.id ?? '')) { say('its id must be small letters, digits and dashes'); continue; }
    if (ids.has(s.id)) say('this id is used twice');
    ids.add(s.id);
    if (!isText(s.name) || !isText(s.what)) say('it needs a name and what it shows');
    else wordingProblems(`${s.name}\n${s.what}`, profile).forEach(say);
    if (!FORMS.includes(s.form)) say(`its form must be one of ${FORMS.join(', ')}`);
    if (!Array.isArray(s.channels) || s.channels.length === 0) say('it goes to no channel');
    else for (const c of s.channels) {
      if (!CHANNELS.includes(c)) say(`unknown channel "${c}"`);
      else if (FORMS.includes(s.form) && !surfaceOf(s.form, c)) say(`${c} takes no ${s.form} post here`);
    }
    if (!Array.isArray(s.findings) || s.findings.length === 0) { say('no finding is behind it (areas 21 to 24)'); continue; }
    for (const id of s.findings) {
      const found = why(appDir, id);
      if (!found) say(`there is no finding ${id}`);
      else if (!PLAN_AREAS.includes(found.area)) say(`finding ${id} is of area ${found.area}, not 21 to 24`);
      else if (addDays(found.date, STALE_DAYS) < today) say(`finding ${id} is older than ${STALE_DAYS} days: read it again first`);
      else areas.add(found.area);
    }
  }
  for (const n of PLAN_AREAS) if (!areas.has(n)) out.push(`no series rests on area ${n}${forArea(appDir, n).length === 0 ? ' (nothing was researched there)' : ''}`);

  const perWeek = isObject(plan.perWeek) ? plan.perWeek : {};
  if (Object.keys(perWeek).length === 0) out.push('say how many posts a week each channel gets (perWeek)');
  for (const [c, n] of Object.entries(perWeek)) {
    if (!CHANNELS.includes(c) || !Number.isInteger(n) || n < 1) out.push(`perWeek.${c} must be a channel with a whole number from 1`);
    const most = profile.posting?.perWeek?.[c];
    if (profile.posting?.perWeek && n > (most ?? 0)) out.push(`perWeek.${c} is ${n}, the owner allows ${most ?? 0}`);
  }
  if (!Array.isArray(plan.calendar) || plan.calendar.length !== 4 || !plan.calendar.every(Array.isArray)) return [...out, 'the calendar must hold four weeks, each a list of {day, channel, series}'];
  plan.calendar.forEach((week, i) => {
    for (const p of week) {
      const s = plan.series.find((x) => x?.id === p?.series);
      if (!DAYS.includes(p?.day)) out.push(`week ${i + 1}: "${p?.day}" is not a day (use ${DAYS.join(', ')})`);
      if (!s) out.push(`week ${i + 1}: there is no series "${p?.series}"`);
      else if (!s.channels?.includes(p.channel)) out.push(`week ${i + 1}: series "${s.id}" does not go to ${p.channel}`);
    }
    for (const c of new Set([...Object.keys(perWeek), ...week.map((p) => p?.channel)])) {
      const n = week.filter((p) => p?.channel === c).length;
      if (n !== (perWeek[c] ?? 0)) out.push(`week ${i + 1} has ${n} posts on ${c}, perWeek says ${perWeek[c] ?? 0}`);
    }
  });
  return out;
}

const cell = (text) => String(text).replace(/\s+/g, ' ').replaceAll('|', '\\|');

function planText(appDir, plan, today) {
  const line = (s) => [
    `### ${s.name}`, '', s.what, '', `- Form: ${s.form}`, `- Channels: ${s.channels.join(', ')}`, '- Why:',
    ...s.findings.map((id) => { const f = why(appDir, id); return `  - ${cell(f.text)} (${id}, ${f.sureness}, ${f.date}: ${f.source})`; }), '',
  ];
  return [
    '# Content plan', '', `Written ${today}.`, '', '## How often', '',
    ...Object.entries(plan.perWeek).map(([c, n]) => `- ${c}: ${n} a week`), '', '## Series', '', ...plan.series.flatMap(line), '## Four weeks', '',
    ...plan.calendar.flatMap((week, i) => [`### Week ${i + 1}`, '', '| Day | Channel | Series |', '|---|---|---|',
      ...[...week].sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day)).map((p) => `| ${p.day} | ${p.channel} | ${cell(plan.series.find((s) => s.id === p.series).name)} |`), '']),
    ...(isText(plan.notes) ? ['## Notes', '', plan.notes, ''] : []),
  ].join('\n');
}

export function storePlan(appDir, profile, plan, { today }) {
  const problems = planProblems(appDir, profile, plan, today);
  if (problems.length > 0) throw new Error(`the plan is not ready:\n- ${problems.join('\n- ')}`);
  prepare(appDir);
  const paths = contentPaths(appDir);
  writeJsonAtomic(paths.plan, plan);
  writeFileSync(paths.planText, planText(appDir, plan, today));
  const ask = putAsk(appDir, {
    id: ASK, part: PART, kind: 'plan', title: 'Content plan',
    facts: [
      ...Object.entries(plan.perWeek).map(([c, n]) => ({ label: `Posts a week on ${c}`, value: n })),
      ...plan.series.map((s) => ({ label: s.name, value: `${s.what} (${s.form}; ${s.channels.join(', ')})` })),
      ...plan.calendar.map((week, i) => ({ label: `Week ${i + 1}`, value: week.map((p) => `${p.day} ${p.channel}: ${p.series}`).join('; ') })),
    ],
    why: 'The findings behind each series, with their links, are in store/content/plan.md.',
    data: { hash: planHash(plan) },
  });
  return { ask: ask.id, plan: paths.plan, text: paths.planText };
}

// The plan the owner approved, as it is now.
export function approvedPlan(appDir) {
  const plan = readJson(contentPaths(appDir).plan, null);
  if (!plan) throw new Error('there is no content plan yet (sl-content plan <file>)');
  const { ask } = approvedAsk(appDir, ASK);
  if (ask.data.hash !== planHash(plan)) throw new Error('store/content/plan.json changed after it went on the desk; store it again with sl-content plan');
  return plan;
}
