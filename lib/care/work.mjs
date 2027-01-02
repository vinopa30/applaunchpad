// The session's part of the work goes through files: writeWork gives what is to be judged, takeWork
// checks what came back and puts it on the desk. Nothing is sent from here.
import path from 'node:path';
import { askState, putAsk } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { setRound } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { checkAnswer } from './check.mjs';
import { groupWork, takeGroups } from './feedback.mjs';
import { LIMITS, READ_FIRST, carePaths, clean, newMark, quote, readLines, roundFor, short, writeLines } from './files.mjs';
import { STORE_NAMES } from './open.mjs';
import { needsReply, replyAskId } from './reviews.mjs';
import { answerAskId, faqWork } from './support.mjs';

export const KINDS = Object.freeze(['replies', 'support', 'faq', 'feedback']);
const SORTS = { replies: ['bug', 'request', 'praise', 'complaint'], support: ['bug', 'request', 'praise', 'complaint', 'question'] };
const MOST = 60; // in one work file, so that it can be read with care
const TOPIC = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isText = (v) => typeof v === 'string' && v.trim() !== '';

// The owner must know what an OK does; an ask made for a rehearsal is no go-ahead for the real thing.
export const effect = (profile, what, real) => ({ label: 'If you press OK', value: modeFor(profile, what) === 'live' ? real : 'Rehearsal: nothing is sent' });

// Puts an ask unless the owner has already spoken about it. Returns null, or why it was left alone.
export function offer(appDir, ask) {
  const now = askState(appDir, ask.id);
  const value = { ...ask, data: { ...ask.data, draft: short(ask.text) } };
  if (now) {
    const reworded = short(now.ask.text) !== now.ask.data?.draft;
    if (now.state === 'no') return 'the owner said no';
    if (now.state === 'change' && now.ask.text === ask.text && now.ask.title === ask.title) return `the owner asked for a change${now.note ? ` (${now.note})` : ''} and nothing in it is different`;
    if (now.ask.data?.mode === ask.data.mode) {
      if (now.state === 'ok') return 'the owner has approved it';
      if (now.state !== 'change' && reworded) return 'the owner has changed the wording';
    } else if (now.state === 'ok' || (now.state !== 'change' && reworded)) {
      // a rehearsal goes live, or back: it is asked again, in the words the owner settled on
      value.text = now.ask.text;
    }
  }
  putAsk(appDir, value);
  return null;
}

// What is before the owner, or settled. Marked "change", or made for the other mode, it is work again.
const openState = (appDir, id, profile) => {
  const s = askState(appDir, id);
  return s && (s.state === 'no' || (s.state !== 'change' && s.ask.data.mode === modeFor(profile, 'replies'))) ? s : null;
};
const again = (appDir, id) => {
  const s = askState(appDir, id);
  return { ownerNote: s?.note || null, lastDraft: s?.ask.text ?? null };
};

function replyItems(appDir, mark, { profile }) {
  const rows = readLines(carePaths(appDir).reviews).filter(needsReply).filter((r) => !openState(appDir, replyAskId(r), profile) && !r.noReply?.includes(r.version));
  return rows.sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : -1)).map((r) => ({
    key: r.key, version: r.version, store: r.store, reviewId: r.reviewId, rating: r.rating, date: r.at?.slice(0, 10) ?? null,
    language: r.language, appVersion: r.appVersion, limit: LIMITS.reply[r.store].max,
    said: quote([r.title, r.text].filter(Boolean).join('\n'), mark),
    ...(r.reply ? { ourEarlierReply: r.reply.text } : {}),
    ...again(appDir, replyAskId(r)),
    sort: null, meaning: null, reply: null, skip: null,
  }));
}

function supportItems(appDir, mark, { profile }) {
  return readLines(carePaths(appDir).support).filter((m) => !m.answeredOn && !m.noReply && !openState(appDir, answerAskId(m), profile)).map((m) => ({
    key: m.key, date: m.date, limit: LIMITS.reply.mail.max, said: quote([m.subject, m.text].filter(Boolean).join('\n'), mark),
    ...again(appDir, answerAskId(m)),
    sort: null, topic: null, meaning: null, reply: null, skip: null,
  }));
}

const ITEMS = { replies: replyItems, support: supportItems, faq: faqWork, feedback: groupWork };

// {file, items, left}: the work file, how much is in it and how much did not fit. No file when there is nothing to do.
export function writeWork({ dir, profile, kind, today }) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind of work "${kind}" (use one of ${KINDS.join(', ')})`);
  const mark = newMark();
  const made = ITEMS[kind](dir, mark, { profile });
  const { items, ...rest } = Array.isArray(made) ? { items: made } : made;
  if (items.length === 0) return { file: null, items: 0, left: 0 };
  const round = roundFor(dir, kind, today);
  const file = path.join(round.dir, 'work.json');
  writeJsonAtomic(file, {
    kind, readFirst: READ_FIRST, brief: kind === 'feedback' ? 'FEEDBACK.md' : 'REPLIES.md', round: round.id,
    app: profile.name, bannedWords: profile.bannedWords, support: profile.care?.supportAddress ?? null, links: profile.links,
    ...rest, items: items.slice(0, MOST),
  });
  setRound(dir, 'care', round.id, { phase: 'open' });
  return { file, filled: path.join(round.dir, 'filled.json'), items: Math.min(items.length, MOST), left: Math.max(0, items.length - MOST) };
}

// What is put beside a draft on the desk.
const meaningFact = (item) => (isText(item.meaning) ? [{ label: 'In your language (by the session)', value: clean(item.meaning) }] : []);

function replyAsk(r, item, profile) {
  return {
    id: replyAskId(r), part: 'care', kind: 'reply', title: `Reply to a ${r.rating ?? '?'}-star review on ${STORE_NAMES[r.store]}`,
    facts: [
      { label: 'The review', value: [r.title, r.text].filter(Boolean).join('\n') || '(no text)' },
      ...meaningFact(item),
      { label: 'Written', value: [r.at?.slice(0, 10) ?? 'date not known', r.appVersion && `version ${r.appVersion}`, r.territory ?? r.language].filter(Boolean).join(', ') },
      { label: 'Sorted as', value: item.sort },
      effect(profile, 'replies', `This text is posted in public on ${STORE_NAMES[r.store]}`),
    ],
    text: item.reply.trim(), textLimit: LIMITS.reply[r.store].max,
    ...(r.reply ? { warning: `It replaces the reply that is there now: ${r.reply.text}` } : {}),
    data: { store: r.store, reviewId: r.reviewId, key: r.key, version: r.version, replyThere: r.reply?.text ?? null, mode: modeFor(profile, 'replies') },
  };
}

function answerAsk(m, item, profile) {
  return {
    id: answerAskId(m), part: 'care', kind: 'answer', title: `Answer a support message of ${m.date ?? 'an unknown date'}`,
    facts: [{ label: 'The message', value: [m.subject, m.text].filter(Boolean).join('\n') }, ...meaningFact(item), { label: 'Sorted as', value: item.sort },
      effect(profile, 'replies', 'It is ready to be sent by mail, by you or the session')],
    text: item.reply.trim(), textLimit: LIMITS.reply.mail.max,
    data: { key: m.key, mode: modeFor(profile, 'replies') },
  };
}

// Replies and mail answers: each item is judged on its own, so one bad draft does not hold up the rest.
function takeAnswers({ dir, profile, kind, items }) {
  const file = carePaths(dir)[kind === 'replies' ? 'reviews' : 'support'];
  const rows = readLines(file);
  const out = { asked: [], skipped: [], kept: [], problems: [] };
  const earlier = kind === 'replies' ? readLines(carePaths(dir).replies).map((r) => ({ key: r.key, text: r.text })) : [];
  const drafts = [...earlier, ...items.filter((i) => isText(i?.reply)).map((i) => ({ key: i.key, text: i.reply, topic: i.topic }))];
  const seen = new Set();
  for (const item of items) {
    const row = rows.find((r) => r.key === item?.key);
    const problems = [];
    if (!row) problems.push('there is no such item');
    else if (seen.has(row.key)) problems.push('it is in the file twice');
    else {
      seen.add(row.key);
      if (kind === 'replies' && item.version !== row.version) problems.push('the review has changed since this work file was made; make a new one');
      if (!SORTS[kind].includes(item.sort)) problems.push(`sort must be one of ${SORTS[kind].join(', ')}`);
      if (kind === 'support' && item.topic && !TOPIC.test(item.topic)) problems.push('topic must be small letters, digits and dashes');
      if (isText(item.reply) === isText(item.skip)) problems.push('give either a reply, or in "skip" why there is none');
      else if (isText(item.reply)) {
        // people who asked the same by mail may get the same answer; public replies may not read alike
        const others = drafts.filter((d) => d.key !== row.key && kind === 'replies').map((d) => d.text);
        problems.push(...checkAnswer(item.reply.trim(), { where: kind === 'replies' ? row.store : 'mail', profile, others }));
      }
    }
    if (problems.length > 0) {
      out.problems.push({ key: item?.key ?? null, problems });
      continue;
    }
    row.sort = item.sort;
    if (item.topic) row.topic = item.topic;
    if (isText(item.skip)) {
      row.noReply = kind === 'replies' ? [...row.noReply ?? [], row.version] : clean(item.skip);
      out.skipped.push(row.key);
      continue;
    }
    const ask = kind === 'replies' ? replyAsk(row, item, profile) : answerAsk(row, item, profile);
    const left = offer(dir, ask);
    if (left) out.kept.push({ id: ask.id, why: left });
    else out.asked.push(ask.id);
  }
  writeLines(file, rows);
  return out;
}

function takeFaq({ dir, profile, items }) {
  const out = { asked: [], skipped: [], kept: [], problems: [] };
  const waiting = new Map(faqWork(dir, newMark()).map((i) => [i.topic, i.people]));
  for (const item of items) {
    if (isText(item?.skip)) {
      out.skipped.push(item.topic);
      continue;
    }
    const problems = !waiting.has(item?.topic) ? ['this topic is not waiting for an entry']
      : [...checkAnswer(item.question, { where: 'faq', profile }).map((p) => `question: ${p}`), ...checkAnswer(item.answer, { where: 'faq', profile }).map((p) => `answer: ${p}`)];
    if (problems.length > 0) {
      out.problems.push({ key: item?.topic ?? null, problems });
      continue;
    }
    const id = `care.faq.${item.topic}`;
    const left = offer(dir, {
      id, part: 'care', kind: 'faq', title: `FAQ: ${item.question.trim()}`, text: item.answer.trim(), textLimit: LIMITS.reply.faq.max,
      facts: [{ label: 'People who asked', value: waiting.get(item.topic) }, { label: 'If you press OK', value: 'It is added to the FAQ for the app\'s site. The site shows it at its next version.' }],
      data: { topic: item.topic, question: item.question.trim(), mode: 'file' },
    });
    if (left) out.kept.push({ id, why: left });
    else out.asked.push(id);
  }
  return out;
}

export function takeWork({ dir, profile, filled, today }) {
  const { kind, items, round } = filled ?? {};
  if (!KINDS.includes(kind) || !Array.isArray(items)) throw new Error('this is not a filled work file (it needs "kind" and "items")');
  const out = kind === 'feedback' ? takeGroups({ dir, filled, today }) : kind === 'faq' ? takeFaq({ dir, profile, items }) : takeAnswers({ dir, profile, kind, items });
  if (round && out.problems.length === 0) setRound(dir, 'care', round, { phase: 'done' });
  return out;
}
