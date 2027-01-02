// What the tests look like from outside: panel.json for the dashboard, and one page for the phone.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { askState } from '../desk.mjs';
import { list as learnings } from '../learnings.mjs';
import { partDir } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { allTests, startAskId } from './book.mjs';
import { escape, rangeChart } from './chart.mjs';
import { worthWords } from './economy.mjs';
import { amount, modelChart, readJsonOr } from './model.mjs';

const WORDS = {
  winner: 'winner', 'no-difference': 'no difference', worse: 'the original is better', invalid: 'not valid', inconclusive: 'ended without an answer',
};
const KIND = { economy: 'in the game', store: 'store page', 'before-after': 'before and after' };
const rehearsed = (t) => (t.data.mode === 'rehearsal' ? 'Rehearsal. ' : '');

// How a test stands, in one line: {value, note, level}.
function stand(appDir, t, { today, said }) {
  const { data, phase } = t;
  const due = data.due ?? data.plan?.due ?? null;
  if (said) return { value: phase === 'done' ? (WORDS[data.result?.status] ?? 'ended') : data.result ? WORDS[data.result.status] : `due ${due ?? 'not known'}`, note: said.say, level: said.level };
  if (phase === 'asked') {
    const state = askState(appDir, startAskId(t.id));
    const answer = state?.changed ? 'the question changed and must be looked at again' : { ok: 'approved, not started', no: `the owner said no${state?.note ? `: ${state.note}` : ''}`, change: `the owner wants a change: ${state?.note ?? ''}` }[state?.state] ?? 'waits for the owner\'s answer';
    return { value: answer, note: due ? `due ${due} if it starts today` : '', level: state?.state === 'no' ? 'ok' : 'soon' };
  }
  if (phase === 'done') return { value: WORDS[data.result?.status] ?? 'ended', note: data.result?.say ?? data.ended?.why ?? '', level: 'ok' };
  if (data.stopWanted) return { value: 'must end', note: data.stopWanted, level: 'late' };
  if (phase === 'sending') return { value: 'being started', note: '', level: 'soon' };
  const late = due !== null && due < today;
  return { value: due === null ? 'never done at this pace' : `due ${due}`, note: data.seen?.say ?? 'no numbers yet', level: late || due === null ? 'late' : data.late ? 'soon' : 'ok' };
}

// checked: what dailyCheck() just said, so the panel carries its warnings.
export function writePanel(appDir, { today, checked } = {}) {
  const said = new Map((checked?.tests ?? []).map((t) => [t.id, t]));
  const all = allTests(appDir);
  const shown = all.filter((t) => t.phase !== 'done' || said.has(t.id));
  const last = all.filter((t) => t.phase === 'done' && !said.has(t.id)).at(-1);
  const panel = [...shown, ...(last ? [last] : [])].map((t) => {
    const { value, note, level } = stand(appDir, t, { today, said: said.get(t.id) });
    return { title: t.data.title, value, note: `${rehearsed(t)}${note}`, level };
  });
  if (panel.length === 0) panel.push({ title: 'Tests', value: 'none yet', note: '', level: 'ok' });
  mkdirSync(partDir(appDir, 'tests'), { recursive: true });
  writeJsonAtomic(path.join(partDir(appDir, 'tests'), 'panel.json'), panel);
  return panel;
}

const VARS = { surface: 'var(--surface)', ink: 'var(--ink)', quiet: 'var(--quiet)', grid: 'var(--grid)', mark: 'var(--mark)' };
const CSS = `:root{color-scheme:light dark;--page:#f4f4f2;--surface:#ffffff;--ink:#191919;--quiet:#666666;--grid:#d9d9d9;--mark:#257de0}
@media (prefers-color-scheme:dark){:root{--page:#101010;--surface:#191919;--ink:#efefef;--quiet:#9c9c9c;--grid:#3a3a3a;--mark:#338ced}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,Helvetica,Arial,sans-serif}
main{max-width:760px;margin:0 auto;padding:20px 14px 48px}h1{font-size:24px;margin:0}h2{font-size:18px;margin:32px 0 10px}h3{font-size:17px;margin:0 0 4px}
article{background:var(--surface);border:1px solid var(--grid);border-radius:10px;padding:14px;margin:0 0 12px}p{margin:6px 0;overflow-wrap:anywhere}.quiet{color:var(--quiet);font-size:14px}
svg{display:block;width:100%;height:auto}.wide{overflow-x:auto}.wide svg{min-width:520px}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:5px 8px 5px 0;border-bottom:1px solid var(--grid)}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.bar{height:8px;border-radius:4px;background:var(--grid);overflow:hidden}.bar i{display:block;height:100%;background:var(--mark);border-radius:4px}ul{padding-left:20px;margin:6px 0}`;

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
// what the note adds to the result, which is written out below it
const added = (note, result) => (result ? note.replace(result.say, '').replace(/^\. /, '') : note);
const para = (text, cls) => (text ? `<p${cls ? ` class="${cls}"` : ''}>${escape(capital(text))}</p>` : '');
const table = (heads, rows) => `<div class="wide"><table><thead><tr>${heads.map((h, i) => `<th${i ? ' class="n"' : ''}>${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v, i) => `<td${i ? ' class="n"' : ''}>${escape(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const points = (v) => `${Number((v * 100).toFixed(2))} points`;
const whole = (n) => n.toLocaleString('en-US');

function results(t) {
  const { result, plan, currency } = t.data;
  if (!result) return '';
  if (t.data.type === 'before-after') return para(result.say);
  const money = plan.metric === 'revenue';
  const f = money ? (v) => `${(v / 100).toFixed(2)} ${currency ?? ''}`.trim() : points;
  const chart = result.variants?.length > 0 ? `<div class="wide">${rangeChart(result.variants.map((v) => ({ label: v.name, low: v.low, mid: v.difference, high: v.high, text: `${f(v.difference)} (${f(v.low)} to ${f(v.high)})` })), { title: `Difference from the original, ${money ? 'money a player' : 'share who did it'}`, format: f, colours: VARS })}</div>` : '';
  const counts = result.counts ? table(['Group', 'Players', 'Did it', 'Share'], result.counts.map((c) => [c.name, whole(c.players), whole(c.converted), c.players > 0 ? `${((100 * c.converted) / c.players).toFixed(2)}%` : 'no data'])) : '';
  const worth = (result.variants ?? []).filter((v) => v.verdict !== 'no-difference').map((v) => para(`${v.name}: ${worthWords(v.worth)}`)).join('');
  return `${para(result.say)}${chart}${worth}${counts}${t.data.storeSays ? para(`The store itself says: ${typeof t.data.storeSays === 'string' ? t.data.storeSays : JSON.stringify(t.data.storeSays)}`, 'quiet') : ''}`;
}

// While a test runs only how far it is, never which group is ahead: a good first day is no result.
function progress(t) {
  if (t.data.result || t.phase !== 'running' || !t.data.seen?.counts) return '';
  return t.data.seen.counts.map((c) => `<p class="quiet">${escape(c.name)}: ${whole(c.players)} of ${whole(c.needed)}</p><div class="bar"><i style="width:${Math.min(100, (100 * c.players) / c.needed).toFixed(1)}%"></i></div>`).join('');
}

export function writeReport(appDir, { name, today, checked }) {
  const panel = writePanel(appDir, { today, checked });
  const said = new Map((checked?.tests ?? []).map((t) => [t.id, t]));
  const all = allTests(appDir).reverse();
  const card = (t) => {
    const { value, note, level } = stand(appDir, t, { today, said: said.get(t.id) });
    return `<article><h3>${escape(t.data.title)}</h3><p class="quiet">${escape(`${t.data.mode === 'rehearsal' ? 'Rehearsal, ' : ''}${KIND[t.data.type]}, ${t.id}`)}</p><p><strong>${escape(level === 'late' ? `Look at this: ${value}` : value)}</strong></p>${para(added(note, t.data.result))}${progress(t)}${results(t)}</article>`;
  };
  const part = (title, items, none) => `<h2>${escape(title)}</h2>${items.length > 0 ? items.join('') : `<p class="quiet">${escape(none)}</p>`}`;
  const model = readJsonOr(appDir, 'model.json', null);
  const proposals = readJsonOr(appDir, 'proposals.json', null);
  const learned = ['tests', 'store'].flatMap((s) => learnings(appDir, s)).filter((e) => /-test-/.test(e.id)).slice(-10).reverse();
  const sure = { 'split-test': 'proven by a split test', 'before-after': 'seen before and after', pattern: 'only a pattern' };
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(name)}: tests</title><style>${CSS}</style></head><body><main>
<h1>${escape(name)}: tests</h1><p class="quiet">As of ${escape(today)}</p>
${part('Going on', all.filter((t) => ['sending', 'running'].includes(t.phase)).map(card), 'No test is running.')}
${part('Waiting for your answer', all.filter((t) => t.phase === 'asked').map(card), 'Nothing.')}
${part('Ended', all.filter((t) => t.phase === 'done').map(card), 'None yet.')}
${proposals ? part('What our own numbers point at', [...proposals.proposals.map((p) => `<article><h3>${escape(p.title)}</h3>${para(`${whole(p.gain.low)} to ${whole(p.gain.high)} ${p.unit}, middle ${whole(p.gain.mid)}`)}${para(p.seen)}${para(p.test.ok ? `A split test started now would be due ${p.test.due}` : `Way to find out: ${p.test.route}`, 'quiet')}</article>`), ...proposals.missing.map((m) => para(`Not known: ${m}`, 'quiet'))], 'Nothing stands out.') : ''}
${model ? `<h2>The economy model</h2><article><div class="wide">${modelChart(model, VARS)}</div>${table(['Change', 'Low', 'Middle', 'High'], model.proposals.map((p) => [p.title, ...['low', 'mid', 'high'].map((e) => amount(p.gain[e], model.currency))]))}<p class="quiet">${escape(model.order)}. Made on ${escape(model.today)}, from:</p><ul class="quiet">${model.assumptions.map((a) => `<li>${escape(a)}</li>`).join('')}</ul></article>` : ''}
${part('Learned', learned.map((e) => `<article><h3>${escape(e.seen)}</h3><p class="quiet">${escape(`${e.date}, ${sure[e.sureness]}`)}</p>${para(e.concluded)}${para(`Changed: ${e.changed}`, 'quiet')}</article>`), 'Nothing yet.')}
</main></body></html>\n`;
  const file = path.join(partDir(appDir, 'tests'), 'report.html');
  writeFileSync(file, html);
  return { file, panel };
}
