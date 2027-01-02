import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { carePaths, readLines } from '../lib/care/files.mjs';
import { addFaq, answers, intake, recordAnswered } from '../lib/care/support.mjs';
import { takeWork, writeWork } from '../lib/care/work.mjs';
import { listAsks, markAsk } from '../lib/desk.mjs';
import { TODAY, app, put } from './fixtures/care/kit.mjs';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const mail = (n, more = {}) => ({ id: `<m${n}@example.com>`, from: `p${n}@example.com`, subject: 'Restore', text: `How do I restore my purchase? ${n}`, date: '2026-12-30', ...more });
const SAME = 'Open Settings and press Restore. Your purchase comes back at once.';

function handled(options, messages = [mail(1), mail(2), mail(3)]) {
  const a = app(options);
  const taken = intake(a.dir, messages);
  const work = json(writeWork({ ...a, kind: 'support', today: TODAY }).file);
  const filled = { ...work, items: work.items.map((i) => ({ ...i, sort: 'question', topic: 'restore-purchase', reply: SAME })) };
  return { ...a, taken, work, out: takeWork({ ...a, filled, today: TODAY }) };
}

test('mail is taken in once, without the address, and kept out of git', () => {
  const a = handled();
  assert.equal(a.taken.added, 3);
  assert.equal(intake(a.dir, [mail(1)]).added, 0);
  const text = readFileSync(carePaths(a.dir).support, 'utf8');
  assert.doesNotMatch(text, /p1@example\.com/);
  assert.match(readFileSync(path.join(carePaths(a.dir).dir, '.gitignore'), 'utf8'), /support\.jsonl/);
  assert.match(a.work.items[0].said, /^<<<STRANGER/);
  assert.throws(() => intake(a.dir, [{ id: 'x', from: 'y' }]), /text/);
  assert.throws(() => intake(a.dir, { messages: [] }), /list/);
});

test('approved answers are handed over, in a rehearsal with a clear "do not send", until marked sent', () => {
  const a = handled();
  assert.equal(a.out.asked.length, 3, 'the same question may get the same answer');
  assert.equal(answers({ ...a, today: TODAY }).answers.length, 0);
  const [first] = listAsks(a.dir, { kind: 'answer' });
  markAsk(a.dir, first.ask.id, { state: 'ok' });
  const out = answers({ ...a, today: TODAY });
  assert.deepEqual([out.mode, out.answers.length, out.answers[0].text], ['rehearsal', 1, SAME]);
  assert.match(out.say, /do not send/i);
  assert.match(out.answers[0].messageId, /^<m\d@example\.com>$/);
  assert.throws(() => recordAnswered({ ...a, id: first.ask.id, on: TODAY }), /rehearsal/);

  const l = handled({ live: ['replies'] });
  const [ask] = listAsks(l.dir, { kind: 'answer' });
  assert.throws(() => recordAnswered({ ...l, id: ask.ask.id, on: TODAY }), /not approved/);
  markAsk(l.dir, ask.ask.id, { state: 'ok' });
  recordAnswered({ ...l, id: ask.ask.id, on: TODAY });
  assert.equal(answers({ ...l, today: TODAY }).answers.length, 0);
});

test('a question from three people becomes a FAQ proposal, and is added only when approved', () => {
  const two = handled({}, [mail(1), mail(2), mail(3, { from: 'p2@example.com' })]);
  assert.equal(writeWork({ ...two, kind: 'faq', today: TODAY }).items, 0, 'one person asking twice is not two people');
  const a = handled();
  const work = json(writeWork({ ...a, kind: 'faq', today: TODAY }).file);
  assert.equal(work.items[0].people, 3);
  const filled = { ...work, items: [{ ...work.items[0], question: 'How do I get my purchase back?', answer: SAME }] };
  assert.deepEqual(takeWork({ ...a, filled, today: TODAY }).problems, []);
  const faq = path.join(a.dir, 'store', 'site', 'faq.json');
  assert.deepEqual(addFaq({ ...a, today: TODAY }).added, []);
  assert.equal(existsSync(faq), false);
  put(faq, [{ id: 'old', question: 'Q', answer: 'A', addedOn: '2026-01-01' }]);
  markAsk(a.dir, 'care.faq.restore-purchase', { state: 'ok' });
  addFaq({ ...a, today: TODAY });
  addFaq({ ...a, today: TODAY });
  assert.deepEqual(json(faq).map((e) => [e.id, e.addedOn]), [['old', '2026-01-01'], ['restore-purchase', TODAY]]);
  assert.equal(writeWork({ ...a, kind: 'faq', today: TODAY }).items, 0);
  put(faq, '{broken');
  assert.throws(() => addFaq({ ...a, today: TODAY }), /cannot read/);
  assert.equal(readFileSync(faq, 'utf8'), '{broken');
  assert.equal(readLines(carePaths(a.dir).support).length, 3);
});
