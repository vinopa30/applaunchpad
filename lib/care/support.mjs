// Support mail. The session hands in messages from a mail connector and gets back the approved answers;
// nothing here reads a mailbox or sends mail. The sender's address is not kept, only a fingerprint that
// tells two people apart.
import path from 'node:path';
import { approvedAsk, askState, listAsks } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { partDir } from '../paths.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { carePaths, clean, keepPrivate, quote, readJson, readLines, roundFor, short, writeLines } from './files.mjs';

const ENOUGH = 3; // people with the same question make a FAQ entry
export const answerAskId = (m) => `care.answer.${m.key.slice('mail:'.length)}`;
const isText = (v) => typeof v === 'string' && v.trim() !== '';

// messages: [{id, from, subject?, text, date?}]
export function intake(appDir, messages) {
  if (!Array.isArray(messages)) throw new Error('the messages must be a list of {id, from, subject, text, date}');
  messages.forEach((m, n) => {
    for (const f of ['id', 'from', 'text']) if (!isText(m?.[f])) throw new Error(`message ${n + 1} has no ${f}`);
    if (m.date !== undefined && !isDate(String(m.date).slice(0, 10))) throw new Error(`message ${n + 1}: the date must start YYYY-MM-DD`);
  });
  keepPrivate(appDir);
  const { support: file } = carePaths(appDir);
  const rows = readLines(file);
  const known = new Set(rows.map((r) => r.key));
  let added = 0;
  for (const m of messages) {
    const key = `mail:${short(m.id)}`;
    if (known.has(key)) continue;
    known.add(key);
    added += 1;
    rows.push({ key, id: m.id, person: short(m.from.trim().toLowerCase()), subject: clean(m.subject, 300), text: clean(m.text), date: m.date ? String(m.date).slice(0, 10) : null });
  }
  if (added > 0) writeLines(file, rows);
  return { added, known: messages.length - added };
}

// The approved answers not yet marked as sent.
export function answers({ dir, profile, today }) {
  const rows = new Map(readLines(carePaths(dir).support).map((r) => [r.key, r]));
  const mode = modeFor(profile, 'replies');
  const ready = [];
  const held = [];
  for (const { ask, state } of listAsks(dir, { part: 'care', kind: 'answer' })) {
    const row = rows.get(ask.data.key);
    if (state !== 'ok' || !row || row.answeredOn) continue;
    if (mode === 'live' && ask.data.mode !== 'live') {
      held.push({ id: ask.id, why: 'it was approved as a rehearsal; take the draft in again so the owner can approve the real one' });
      continue;
    }
    ready.push({ id: ask.id, messageId: row.id, text: approvedAsk(dir, ask.id).text });
  }
  const out = { mode, answers: ready, held };
  if (mode === 'live') return { ...out, say: 'Send each text exactly as it is, as a reply to that message, and mark it at once with sl-care answered.' };
  if (ready.length > 0) {
    out.wouldSend = path.join(roundFor(dir, 'answers', today).dir, 'would-send.json');
    writeJsonAtomic(out.wouldSend, ready);
  }
  return { ...out, say: 'This is a rehearsal: do not send these.' };
}

export function recordAnswered({ dir, profile, id, on }) {
  if (!isDate(on ?? '')) throw new Error('say the day it was sent, YYYY-MM-DD');
  const found = askState(dir, id);
  if (found?.ask.kind !== 'answer') throw new Error(`"${id}" is not an answer to a message`);
  if (modeFor(profile, 'replies') !== 'live' || found.ask.data.mode !== 'live') throw new Error('answers are a rehearsal, so none of them was sent');
  const { ask, text } = approvedAsk(dir, id);
  const { support: file } = carePaths(dir);
  const rows = readLines(file);
  const row = rows.find((r) => r.key === ask.data.key);
  if (!row) throw new Error('the message is no longer kept here');
  if (row.answeredOn) throw new Error(`it was already marked as sent on ${row.answeredOn}`);
  Object.assign(row, { answeredOn: on, answer: text });
  writeLines(file, rows);
  return { id, answeredOn: on };
}

const faqFile = (appDir) => path.join(partDir(appDir, 'site'), 'faq.json');
function readFaq(appDir) {
  const list = readJson(faqFile(appDir), []);
  if (!Array.isArray(list)) throw new Error(`${faqFile(appDir)} is not a list`);
  return list;
}

// Topics asked by enough people that have no entry yet and are not before the owner.
export function faqWork(appDir, mark) {
  const have = new Set(readFaq(appDir).map((e) => e.id));
  const topics = Map.groupBy(readLines(carePaths(appDir).support).filter((r) => r.topic), (r) => r.topic);
  return [...topics].map(([topic, rows]) => ({ topic, rows, people: new Set(rows.map((r) => r.person)).size }))
    .filter((t) => {
      const s = askState(appDir, `care.faq.${t.topic}`);
      return t.people >= ENOUGH && !have.has(t.topic) && (!s || s.state === 'change');
    })
    .map(({ topic, rows, people }) => ({
      topic, people, asked: rows.slice(-5).map((r) => quote([r.subject, r.text].filter(Boolean).join('\n'), mark)),
      weAnswered: rows.filter((r) => r.answer).slice(-2).map((r) => r.answer),
      ownerNote: askState(appDir, `care.faq.${topic}`)?.note || null, question: null, answer: null, skip: null,
    }));
}

// Approved entries go into the site's FAQ file, each once.
export function addFaq({ dir, today }) {
  const list = readFaq(dir);
  const added = [];
  for (const { ask, state } of listAsks(dir, { part: 'care', kind: 'faq' })) {
    if (state !== 'ok' || list.some((e) => e.id === ask.data.topic)) continue;
    const { text } = approvedAsk(dir, ask.id);
    list.push({ id: ask.data.topic, question: ask.data.question, answer: text, addedOn: today });
    added.push(ask.data.topic);
  }
  if (added.length > 0) writeJsonAtomic(faqFile(dir), list);
  return { added, file: faqFile(dir) };
}
