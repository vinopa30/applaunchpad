// The research core (design 6.30): the 28 areas, what counts as a finding, and the "why" line that
// each asset carries on the review page. Findings live in the app's store/research/.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appPaths, runPaths } from './paths.mjs';
import { readFindings } from './price.mjs';
import { appendJsonl, loadRun, writeJsonAtomic } from './run-record.mjs';
import { validate } from './schema.mjs';

const area = (n, name, section) => Object.freeze({ n, name, section });

export const AREAS = Object.freeze([
  area(1, 'Similar games', 'all'),
  area(2, 'Buyers and their words', 'all'),
  area(3, 'Name check', 'all'),
  area(4, 'Search words', 'store'),
  area(5, 'Screenshots and video', 'store'),
  area(6, 'Icon', 'store'),
  area(7, 'Promises and objections', 'store'),
  area(8, 'Price', 'store'),
  area(9, 'Category and age rating', 'store'),
  area(10, 'Rules and sizes', 'store'),
  area(11, 'Featuring and timing', 'store'),
  area(12, 'After launch: the listing\'s own numbers', 'store'),
  area(13, 'Ads that similar games keep running', 'ads'),
  area(14, 'Platform fit and rules', 'ads'),
  area(15, 'Cost per buyer', 'ads'),
  area(16, 'Search-ad keywords', 'ads'),
  area(17, 'Audience sizes', 'ads'),
  area(18, 'Countries', 'ads'),
  area(19, 'After the tests: the ads\' own results', 'ads'),
  area(20, 'Unpaid routes', 'ads'),
  area(21, 'What outperforms', 'content'),
  area(22, 'Short or long', 'content'),
  area(23, 'Hooks, sounds, tags, timing', 'content'),
  area(24, 'Channel rules', 'content'),
  area(25, 'After posting: the posts\' own numbers and comments', 'content'),
  area(26, 'Communities', 'content'),
  area(27, 'The owner\'s review notes', 'all'),
  area(28, 'Tool freshness', 'all'),
]);

export const STORE_AREAS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 28]);

const STALE_DAYS = 60;

// Design 6.30: "it works" needs one of these, never a single example. In the design's words: an ad
// that has kept running for a long time, many versions of one ad idea, a post that beat its own
// account's usual numbers several times over, a pattern shared by several similar games.
export const SIGNALS = Object.freeze(['long-running', 'many-variants', 'beats-own-average', 'shared-pattern']);
const MARKER = new RegExp(`\\bsignal: (${SIGNALS.join('|')})\\.?\\s*$`);

// The wording that makes a text an "it works" claim. "words" is what the researcher brief lists.
const claim = (words, pattern) => Object.freeze({ words, pattern });
export const CLAIM_PATTERNS = Object.freeze([
  // "works offline", "works on iPad" and the like say what a game runs on, not that something succeeds
  claim('works', /(?<![\w-])works(?![\w-])(?!\s+(offline|without|on (an? )?(iphone|ipad|android|phones?|tablets?|mac|chromebooks?)|with (an? )?(controllers?|gamepads?|apple pencil|voiceover))\b)/i),
  claim('worked', /(?<![\w-])worked(?![\w-])/i),
  claim('is working, are working, was working, were working', /\b(is|are|was|were|been|keeps) working\b/i),
  claim('work well, work best, work better', /\bwork (well|best|better)\b/i),
  claim('perform, performs, performed, performing', /\bperform(s|ed|ing)?\b/i),
  claim('outperform, outperforms, outperformed, outperforming', /\boutperform(s|ed|ing)?\b/i),
  claim('convert, converts, converted, converting', /\bconvert(s|ed|ing)?\b/i),
  // not "award-winning"
  claim('winning, winner, winners', /(?<![\w-])(winning|winners?)(?![\w-])/i),
  claim('proven, effective, successful', /\b(proven|effective|successful)\b/i),
  claim('boosts, drives, increases or lifts installs, downloads, sales or conversion',
    /\b(boost|drive|increase|lift)(s|d)? (more )?(installs|downloads|sales|conversions?)\b/i),
]);

const FIELDS = ['area', 'date', 'source', 'sureness', 'text']; // sorted: this is the canonical order

function localDate(now = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

const ageInDays = (date, today) => (Date.parse(today) - Date.parse(date)) / 86_400_000;

// The area as a number from 1 to 28, or null.
function areaNumber(value) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isInteger(n) && n >= 1 && n <= AREAS.length ? n : null;
}

const pad = (n) => String(n).padStart(2, '0');
const canonical = (finding) => JSON.stringify(Object.fromEntries(
  FIELDS.map((key) => [key, key === 'area' ? areaNumber(finding.area) : finding[key]]),
));

// The finding shape is frozen, so the id is worked out from what the finding says, never stored.
export function findingId(finding) {
  const hash = createHash('sha256').update(canonical(finding)).digest('hex').slice(0, 8);
  return `a${pad(areaNumber(finding.area))}-${hash}`;
}

// Every finding in the folder with its id, each one once, and how many entries could not be used.
function readAll(appDir) {
  const { findings, skipped } = readFindings(appDir);
  const byId = new Map();
  let unreadable = skipped;
  for (const found of findings) {
    const n = areaNumber(found.area);
    if (n === null) unreadable += 1;
    else byId.set(findingId(found), { id: findingId(found), ...found, area: n });
  }
  return { findings: [...byId.values()], unreadable };
}

// Returns { id, added }; added is false when the same finding is already there. Throws if refused.
export function addFinding(appDir, finding, { today = localDate() } = {}) {
  const { ok, problems } = validate('finding', finding);
  if (!ok) throw new Error(problems.join('; '));
  const n = areaNumber(finding.area);
  if (n === null) throw new Error(`area: must be a whole number from 1 to ${AREAS.length}, got ${JSON.stringify(finding.area)}`);
  for (const key of ['source', 'text']) {
    if (finding[key].trim() === '') throw new Error(`${key}: must not be empty`);
  }
  if (finding.date > today) throw new Error(`date: ${finding.date} is in the future (today is ${today})`);
  const claimed = CLAIM_PATTERNS.find(({ pattern }) => pattern.test(finding.text));
  if (claimed && !MARKER.test(finding.text)) {
    throw new Error(`text: says "${finding.text.match(claimed.pattern)[0]}", an "it works" claim, so it must end with `
      + `"signal: <one of ${SIGNALS.join(', ')}>"`);
  }

  const id = findingId(finding);
  if (readAll(appDir).findings.some((f) => f.id === id)) return { id, added: false };
  appendJsonl(path.join(appPaths(appDir).research, `area-${pad(n)}.jsonl`), JSON.parse(canonical(finding)));
  return { id, added: true };
}

export function forArea(appDir, n) {
  const wanted = areaNumber(n);
  if (wanted === null) throw new Error(`not an area: "${n}" (use 1 to ${AREAS.length})`);
  return readAll(appDir).findings.filter((f) => f.area === wanted);
}

// The findings that must be read again before they are used.
export function stale(appDir, { today = localDate(), days = STALE_DAYS } = {}) {
  return readAll(appDir).findings.filter((f) => ageInDays(f.date, today) > days);
}

// How many entries under store/research cannot be used as findings.
export function unreadable(appDir) {
  return readAll(appDir).unreadable;
}

// One row for every area, so an area nobody has researched shows as empty.
export function index(appDir, { today = localDate() } = {}) {
  const { findings } = readAll(appDir);
  return AREAS.map(({ n, name }) => {
    const here = findings.filter((f) => f.area === n);
    return {
      n,
      name,
      count: here.length,
      newest: here.map((f) => f.date).sort().at(-1) ?? null,
      stale: here.filter((f) => ageInDays(f.date, today) > STALE_DAYS).map((f) => f.id),
      empty: here.length === 0,
    };
  });
}

export function why(appDir, wanted) {
  return readAll(appDir).findings.find((f) => f.id === wanted) ?? null;
}

// The item ids the review page knows (the same pattern as decisions.schema.json).
const ITEM_ID = /^(icon|price|shots\/[^/]+\/[0-9]+|video\/[^/]+|(copy|form)\/(apple|play)\/[^/]+)$/;

// why.json of a run: { <itemId>: "short reason" }.
function readWhy(appDir, runId) {
  const file = path.join(runPaths(appDir, runId).dir, 'why.json');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { file, lines: {} };
    throw err;
  }
  let lines;
  try {
    lines = JSON.parse(text);
  } catch {
    lines = null;
  }
  if (lines === null || typeof lines !== 'object' || Array.isArray(lines)) {
    throw new Error(`why.json is not a JSON object, so it is left as it is: ${file}`);
  }
  return { file, lines };
}

export function setWhy(appDir, runId, itemId, id, reason, { today = localDate() } = {}) {
  loadRun(appDir, runId);
  if (!ITEM_ID.test(itemId)) throw new Error(`not a review item id: "${itemId}"`);
  const short = String(reason ?? '').replace(/\s+/g, ' ').trim();
  if (short === '') throw new Error('a why line needs a reason');
  const finding = why(appDir, id);
  if (finding === null) throw new Error(`no finding ${id}`);
  if (ageInDays(finding.date, today) > STALE_DAYS) {
    throw new Error(`finding ${id} is older than ${STALE_DAYS} days (${finding.date}): re-read it first`);
  }
  const { file, lines } = readWhy(appDir, runId);
  const text = `${short} (research ${id}: ${finding.source})`;
  writeJsonAtomic(file, { ...lines, [itemId]: text });
  return { text, finding };
}

// The line an item has, and the finding it points to (null for a line written by hand). Null if none.
export function whyFor(appDir, runId, itemId) {
  const { lines } = readWhy(appDir, runId);
  if (!Object.hasOwn(lines, itemId)) return null;
  const text = lines[itemId];
  const pointed = /\(research (a\d{2}-[0-9a-f]{8}): /.exec(text);
  return { text, finding: pointed ? why(appDir, pointed[1]) : null };
}
