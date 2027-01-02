// Judges an answer before the owner sees it. It is a net, not the judge: the word lists are mostly
// English, so the brief holds the writer to the same rules in every language.
import { checkField } from '../validate-text.mjs';
import { LIMITS, MARKS } from './files.mjs';

const sentences = (text) => text.split(/(?<=[.!?\n])\s+/);
const REFUND = /refund|money back|reimburs|compensat|r\u00fcckerstatt|erstatt|reembols|rembours|rimbors|\u8fd4\u91d1|\u9000\u6b3e|\ud658\ubd88|\u0432\u043e\u0437\u0432\u0440\u0430\u0442/i;
// the one thing that may be said: who decides, and where to ask
const REFUND_POINTER = /^refunds? (?:are|is) (?:decided|handled) by (?:apple|google(?: play)?)\b/i;
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const WHEN = [
  /\b(?:soon|shortly|tomorrow|tonight)\b/i,
  /\b(?:this|next|coming|following|upcoming)\s+(?:\w+\s+)?(?:day|week|weekend|month|year|quarter|spring|summer|autumn|fall|winter|update|version|release|patch)s?\b/i,
  /\b(?:in|within)\s+(?:a|an|the|\d+|one|two|three|a few|a couple of|several)\s*(?:few\s+|next\s+)?(?:\w+\s+)?(?:hour|day|week|month)s?\b/i,
  new RegExp(`\\b(?:${MONTH})\\b`, 'i'),
  /\b(?:\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:may|march)|(?:may|march)\s+\d{1,2})\b|\b(?:in|by|until)\s+(?:may|march)\b/i,
  /\b(?:by|on|until)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i,
  /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/,
];
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/;
const ASKS_PRIVATE = /\b(?:password|passcode|pin code|card number|phone number|home address|date of birth|order number)\b/i;
const LINK = /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s)]*)?/gi;
const ALWAYS = ['reportaproblem.apple.com', 'play.google.com', 'support.google.com', 'support.apple.com'];

// For text that leaves for a task list: whose it is does not matter there.
export function personal(text) {
  return [
    (text.match(EMAIL) ?? []).length > 0 && 'it holds an email address',
    PHONE.test(text) && 'it holds what looks like a personal number',
    MARKS.test(text) && 'it holds a mark from the work file',
  ].filter(Boolean);
}

const segmenter = new Intl.Segmenter('en', { granularity: 'word' });
const words = (text) => new Set([...segmenter.segment(text.toLowerCase())].filter((s) => s.isWordLike).map((s) => s.segment));
export function alike(a, b) {
  const [x, y] = [words(a), words(b)];
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both || 1) >= 0.8;
}

const hostOf = (link) => {
  try {
    return new URL(/^https?:/i.test(link) ? link : `https://${link}`).hostname.toLowerCase();
  } catch {
    return null;
  }
};

// where: apple, play, mail or faq. others: texts this one must not repeat. Returns the problems, none when it is fine.
export function checkAnswer(text, { where, profile, others = [] }) {
  if (typeof text !== 'string' || text.trim() === '') return ['it is empty'];
  const out = [];
  const { max } = LIMITS.reply[where];
  // code units, the strictest way a store can count
  if (text.length > max) out.push(`it is ${text.length} characters; the limit is ${max}`);
  // the store text checker knows the banned words and the "for kids" rule; its own length limit is a longer one
  out.push(...checkField('play', 'fullDescription', text, profile).problems.filter((p) => !/the limit is/.test(p)));
  if (sentences(text).some((s) => REFUND.test(s) && !REFUND_POINTER.test(s.trim()))) {
    out.push('it talks of a refund; only "Refunds are decided by Apple (or Google Play): ask at ..." may be said');
  }
  const when = WHEN.map((p) => p.exec(text)?.[0]).find(Boolean);
  if (when) out.push(`it says when something will come ("${when}")`);
  const own = [profile.care?.supportAddress, profile.contactEmail].filter(Boolean).map((a) => a.toLowerCase());
  const mails = text.match(EMAIL) ?? [];
  if (mails.some((m) => !own.includes(m.toLowerCase().replace(/\.$/, '')))) out.push('it holds a personal address (only the support address may be named)');
  if (PHONE.test(text)) out.push('it holds what looks like a personal number');
  if (ASKS_PRIVATE.test(text)) out.push('it asks for personal data');
  const allowed = [...ALWAYS, ...Object.values(profile.links).filter(Boolean).map(hostOf), hostOf(profile.site?.domain ?? '')].filter(Boolean);
  for (const link of text.replace(EMAIL, ' ').match(LINK) ?? []) {
    if (!allowed.includes(hostOf(link))) out.push(`it has a link that is not the app's own (${link})`);
  }
  if (/<\/?[a-z][^>]*>/i.test(text)) out.push('it has HTML tags, which a store removes');
  if (MARKS.test(text)) out.push('it holds a mark from the work file');
  if (others.some((o) => alike(o, text))) out.push('it says nearly the same as another reply; write to this person');
  return out;
}
