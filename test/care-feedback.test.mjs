import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { collectCrashes } from '../lib/care/crashes.mjs';
import { markFixed, ranked } from '../lib/care/feedback.mjs';
import { carePaths, writeLines } from '../lib/care/files.mjs';
import { measure, start } from '../lib/care/learnings.mjs';
import { readByPost } from '../lib/care/open.mjs';
import { collectReviews } from '../lib/care/reviews.mjs';
import { intake } from '../lib/care/support.mjs';
import { fileTasks, putTasks } from '../lib/care/tasks.mjs';
import { takeWork, writeWork } from '../lib/care/work.mjs';
import { listAsks, markAsk } from '../lib/desk.mjs';
import { readNumbers } from '../lib/stats.mjs';
import { addEntry } from '../lib/learnings.mjs';
import { ANSWERS, TODAY, app, network, put } from './fixtures/care/kit.mjs';
import { tmpDir } from './helpers.mjs';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('crashes: rates into the stats, no rate is left out, the newest Apple report wins', async () => {
  const a = app();
  const root = tmpDir();
  const out = await collectCrashes({ ...a, today: TODAY, root });
  const rates = readNumbers('sample-app', { root });
  assert.deepEqual(rates.map((r) => [r.date, r.metric, r.dims.store, r.dims.version, r.value]),
    [['2026-12-29', 'crash.rate', 'play', '11', 0.004], ['2026-12-29', 'crash.rate', 'play', '12', 0.031]]);
  assert.ok(rates.every((r) => r.source === 'recorded'), 'made-up numbers never look real');
  assert.match(out.apple.notGiven, /rate/);
  const kept = json(carePaths(a.dir).crashes);
  assert.deepEqual(kept.apple.days.map((d) => [d.date, d.version, d.crashes]), [['2026-12-28', '1.2', 5], ['2026-12-29', '1.2', 6]]);
  assert.match(kept.play.issues[0].trace, /MapScreen\.open/);
  // a store that fails later keeps what was known, and says so
  put(path.join(a.dir, 'store', 'fixture-care.json'), json(ANSWERS).filter((x) => !x.url.includes('reporting')));
  const later = await collectCrashes({ ...a, today: TODAY, root });
  assert.match(later.play.failed, /no recorded/);
  assert.equal(json(carePaths(a.dir).crashes).play.issues.length, 1);
});

test('the one read that is a POST goes to one address only, and its errors show nothing', async () => {
  const good = 'https://playdeveloperreporting.googleapis.com/v1beta1/apps/com.x.y/crashRateMetricSet:query';
  const calls = [];
  const fetchImpl = async (u, o) => { calls.push(o); return Response.json({ rows: [] }); };
  assert.deepEqual(await readByPost(good, { a: 1 }, 'Bearer secret', { fetchImpl }), { rows: [] });
  assert.equal(calls[0].redirect, 'error');
  for (const bad of [good.replace('https', 'http'), good.replace('googleapis.com', 'googleapis.com.evil.test'), good.replace('crashRateMetricSet:query', 'x:delete'), `${good}/../../y`]) {
    await assert.rejects(readByPost(bad, {}, 'Bearer secret', { fetchImpl }), /may not/);
  }
  await assert.rejects(readByPost(good, {}, 'Bearer secret', { fetchImpl: async () => { throw new Error('Bearer secret'); } }), (e) => !/secret/.test(e.message));
  assert.equal(calls.length, 1);
});

async function grouped(options) {
  const a = app(options);
  const source = options?.live ? app() : a;
  await collectReviews({ ...source, today: TODAY });
  await collectCrashes({ ...source, today: TODAY, root: tmpDir() });
  if (source !== a) cpSync(carePaths(source.dir).dir, carePaths(a.dir).dir, { recursive: true });
  intake(a.dir, [{ id: '1', from: 'x@example.com', text: 'The map crashes', date: '2026-12-30' }, { id: '2', from: 'X@example.com', text: 'Map again!', date: '2026-12-31' }]);
  put(path.join(a.dir, 'store/content/comments.jsonl'), '{"id":"c1","channel":"tiktok","post":"p","text":"dark mode pls","date":"2026-10-01"}\nnot json\n{"id":"c2"}\n');
  put(path.join(a.dir, 'store/release/feedback.jsonl'), '{"source":"testflight","text":"map crash","date":"2026-12-29","version":"1.2"}\n');
  const work = json(writeWork({ ...a, kind: 'feedback', today: TODAY }).file);
  const filled = {
    ...work,
    newGroups: [{ id: 'map-crash', title: 'The app closes when the map opens', kind: 'bug', severity: 3, details: 'Opening the map closes the app.' },
      { id: 'dark-theme', title: 'A dark theme', kind: 'request', severity: 1, details: 'People want a dark theme.' }],
    items: work.items.map((i) => ({ ...i, group: /map|NullPointer/i.test(i.said) ? 'map-crash' : /dark/.test(i.said) ? 'dark-theme' : 'none' })),
  };
  return { ...a, work, filled, out: takeWork({ ...a, filled, today: TODAY }) };
}

test('one list from every source: grouped, people counted once, the working shown', async () => {
  const a = await grouped();
  assert.deepEqual(a.out.problems, []);
  assert.ok(a.work.items.every((i) => i.said.startsWith('<<<STRANGER')));
  const { groups, notes } = ranked(a.dir, { today: TODAY });
  const [map, dark] = groups;
  // one review, one person who wrote twice, one tester, 25 users in Play's crash report
  assert.deepEqual([map.id, map.people, map.score], ['map-crash', 28, 84]);
  assert.match(map.working, /28 people × 3 .*× 1 .*= 84/);
  assert.deepEqual([dark.people, dark.score], [2, 2]);
  assert.match(notes.join(), /2 line/);
  assert.equal(writeWork({ ...a, kind: 'feedback', today: TODAY }).items, 0, 'nothing is left to group');
  const bare = writeWork({ ...a, kind: 'feedback', today: TODAY });
  assert.equal(bare.file, null);
  const bad = structuredClone(a.filled);
  bad.newGroups[1].details = 'Ask someone.else@example.com';
  bad.items[0].group = 'nowhere';
  assert.equal(takeWork({ ...a, filled: bad, today: TODAY }).problems.length, 2);
});

const DONE = { status: 200, body: { id: 't1', url: 'https://app.clickup.com/t/t1' } };
const LIVE = { live: ['tasks'], care: { taskList: '901' } };

test('tasks: asked, filed once, and later reports only raise the count here', async () => {
  const a = await grouped(LIVE);
  const net = network(() => DONE);
  const go = () => fileTasks({ ...a, today: TODAY, open: net.open });
  putTasks({ ...a, today: TODAY });
  assert.equal((await go()).filed.length, 0);
  markAsk(a.dir, 'care.task.map-crash', { state: 'ok' });
  const ask = listAsks(a.dir, { kind: 'task' }).find((s) => s.state === 'ok').ask;
  assert.doesNotMatch(ask.text, /Closes when I open/, 'a stranger\'s words do not go into the task list');
  assert.equal((await go()).filed[0].url, DONE.body.url);
  assert.deepEqual(net.calls, [{ method: 'POST', url: 'https://api.clickup.com/api/v2/list/901/task', body: { name: ask.title, description: ask.text, priority: 2 } }]);
  intake(a.dir, [{ id: '9', from: 'new@example.com', text: 'map crash here too', date: '2026-12-31' }]);
  const work = json(writeWork({ ...a, kind: 'feedback', today: TODAY }).file);
  takeWork({ ...a, filled: { ...work, newGroups: [], items: work.items.map((i) => ({ ...i, group: 'map-crash' })) }, today: TODAY });
  markAsk(a.dir, 'care.task.dark-theme', { state: 'change', note: 'shorter' });
  const again = putTasks({ ...a, today: TODAY });
  assert.match(again.kept.find((k) => k.id === 'care.task.dark-theme').why, /shorter/, 'the owner\'s note is not wiped by asking the same again');
  assert.equal(again.asked.includes('care.task.map-crash'), false);
  await go();
  assert.equal(net.calls.length, 1);
  const map = ranked(a.dir, { today: TODAY }).groups[0];
  assert.deepEqual([map.people, map.task.peopleWhenFiled], [29, 28]);
});

test('tasks: a rehearsal sends nothing, and its approval is no go-ahead later; a lost answer is not retried', async () => {
  const r = await grouped();
  putTasks({ ...r, today: TODAY });
  markAsk(r.dir, 'care.task.map-crash', { state: 'ok' });
  const net = network(() => ({ status: 502 }));
  const out = await fileTasks({ ...r, today: TODAY, open: net.open });
  assert.equal(json(out.wouldSend).length, 1);
  const { profile } = app(LIVE);
  const live = (more = {}) => fileTasks({ dir: r.dir, profile: { ...profile, ...more }, today: TODAY, open: net.open });
  assert.match((await live()).held[0].why, /rehearsal/);
  assert.equal(net.calls.length, 0);
  putTasks({ dir: r.dir, profile, today: TODAY });
  markAsk(r.dir, 'care.task.map-crash', { state: 'ok' });
  assert.match((await live({ care: { taskList: '777' } })).held[0].why, /another list/);
  await live();
  assert.match((await live()).held[0].why, /not known/);
  assert.equal(net.calls.length, 1);
  assert.throws(() => putTasks({ dir: r.dir, profile: { ...profile, care: {} }, today: TODAY }), /taskList/);
});

test('learnings: the start is saved with what is known, and a fix is judged only with enough reviews after it', async () => {
  const empty = app();
  assert.throws(() => start({ ...empty, today: TODAY, root: tmpDir() }), /no numbers yet/);
  const a = await grouped();
  const saved = start({ ...a, today: TODAY, root: tmpDir() });
  assert.equal(saved.numbers.rating, undefined, 'a rating nobody collected is left out, not 0');
  markFixed({ dir: a.dir, id: 'map-crash', version: '1.3', on: '2026-11-15' });
  assert.match(measure({ ...a, today: TODAY }).notes.join(), /at least 10/);
  const rows = Array.from({ length: 24 }, (_, i) => ({
    key: `play:x${i}`, store: 'play', reviewId: `x${i}`, version: 'v', rating: i < 12 ? 2 : 4, title: '', text: 't',
    at: i < 12 ? '2026-11-01T00:00:00Z' : '2026-11-20T00:00:00Z', reply: null, history: [],
  }));
  // two people changed their stars after our reply
  for (const i of [0, 1]) Object.assign(rows[i], { rating: 5, version: 'w', at: '2026-12-20T00:00:00Z', history: [{ version: 'v', rating: 2, at: '2026-11-01T00:00:00Z', replacedOn: '2026-12-21' }] });
  writeLines(carePaths(a.dir).reviews, rows);
  writeLines(carePaths(a.dir).replies, [0, 1, 2].map((i) => ({ key: `play:x${i}`, version: 'v', rating: 2, text: 'hi', sentOn: '2026-12-10' })));
  const { proposals } = measure({ ...a, today: TODAY });
  const fix = json(proposals.find((p) => p.id === 'care-fix-map-crash').file);
  assert.deepEqual([fix.numbers.before.average, fix.numbers.after.average, fix.sureness], [2, 4, 'before-after']);
  assert.match(fix.concluded, /other changes/);
  const reply = json(proposals.find((p) => p.id.startsWith('care-replies')).file);
  assert.deepEqual([reply.numbers.answered, reply.numbers.changedStars, reply.numbers.averageBefore, reply.numbers.averageAfter], [3, 2, 2, 5]);
  assert.equal(reply.sureness, 'pattern');
  addEntry(a.dir, fix);
  assert.equal(measure({ ...a, today: TODAY }).proposals.some((p) => p.id === fix.id), false);
});

test('the command: a sample goes from reading to a rehearsed answer', () => {
  const bin = fileURLToPath(new URL('../bin/sl-care.mjs', import.meta.url));
  const a = app();
  const stats = tmpDir();
  const care = (...args) => JSON.parse(execFileSync(process.execPath, [bin, ...args, '--dir', a.dir], { encoding: 'utf8' }));
  assert.equal(care('reviews').apple.added, 2);
  assert.equal(care('crashes', '--stats', stats).play.versions, 2);
  const work = care('work', 'replies');
  const filled = json(work.file);
  filled.items.forEach((i) => Object.assign(i, { sort: 'praise', reply: `Thank you for writing about ${i.reviewId.replace(/\W/g, ' ')}.` }));
  put(work.filled, filled);
  assert.equal(care('take', work.filled).asked.length, 3);
  assert.equal(care('send').mode, 'rehearsal');
  assert.equal(care('alerts', '--stats', stats, '--today', TODAY).tripped[0].rule, 'crash');
  assert.equal(care('status').onTheDesk.reply.waiting, 3);
  const bad = spawnSync(process.execPath, [bin, 'nope', '--dir', a.dir], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  filled.items[0].reply = 'We will refund you.';
  put(work.filled, filled);
  assert.equal(spawnSync(process.execPath, [bin, 'take', work.filled, '--dir', a.dir]).status, 1);
});
