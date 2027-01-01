// The store form answers: checking them against the profile, a first draft of the ones that follow
// directly from it, and Play's data safety import file.
//
// The file's format, read 2027-01-01 from Google's public help page
//   https://support.google.com/googleplay/android-developer/answer/10787469
// and the sample CSV that page links to
//   https://storage.googleapis.com/support-kms-prod/b5v9It2EgwrgyY1gPFVB3jPUypc5lL3oNg2G
// Columns (as the sample spells them), one row per response, TRUE / FALSE / blank, CRLF line ends.
// UNCONFIRMED: neither says whether Play imports a file that holds only the answered rows, as this one
// does. The first real import must be checked; if Play refuses it, fill in the console's exported file.
import { validate } from './schema.mjs';

export const FORMS = Object.freeze({
  apple: Object.freeze(['privacy', 'age-rating', 'category']),
  play: Object.freeze(['data-safety', 'content-rating', 'audience', 'category-contact', 'price']),
});

const COLUMNS = [
  'Question ID (machine readable)', 'Response ID (machine readable)', 'Response value',
  'Answer requirement', 'Human-friendly question label',
];
const COLLECTS = 'PSL_DATA_COLLECTION_COLLECTS_PERSONAL_DATA';
// [question id pattern, answer requirement, label], as the sample file gives them
const QUESTIONS = [
  [new RegExp(`^${COLLECTS}$`), 'REQUIRED', 'Does your app collect or share any of the required user data types?'],
  [/^PSL_DATA_COLLECTION_ENCRYPTED_IN_TRANSIT$/, 'MAYBE_REQUIRED', 'Is all of the user data collected by your app encrypted in transit?'],
  [/^PSL_DATA_COLLECTION_USER_REQUEST_DELETE$/, 'MAYBE_REQUIRED', 'Do you provide a way for users to request that their data is deleted?'],
  [/^PSL_DATA_TYPES_[A-Z_]+$/, 'MULTIPLE_CHOICE', ''],
  [/^PSL_DATA_USAGE_RESPONSES:PSL_[A-Z_]+:PSL_DATA_USAGE_COLLECTION_AND_SHARING$/, 'MULTIPLE_CHOICE', ''],
  [/^PSL_DATA_USAGE_RESPONSES:PSL_[A-Z_]+:PSL_DATA_USAGE_EPHEMERAL$/, 'MAYBE_REQUIRED', ''],
  [/^PSL_DATA_USAGE_RESPONSES:PSL_[A-Z_]+:DATA_USAGE_USER_CONTROL$/, 'SINGLE_CHOICE', ''],
  [/^PSL_DATA_USAGE_RESPONSES:PSL_[A-Z_]+:DATA_USAGE_(COLLECTION|SHARING)_PURPOSE$/, 'MULTIPLE_CHOICE', ''],
];

// The value a dotted path names in the profile, or undefined. Own fields only, so that nothing inherited
// ("constructor") counts as a fact.
function fact(profile, dotted) {
  let value = profile;
  for (const part of dotted.split('.')) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

export function checkAnswers(answers, profile) {
  const shape = validate('forms', answers);
  if (!shape.ok) return shape;
  const problems = [];
  for (const [store, forms] of Object.entries(answers)) {
    for (const [form, list] of Object.entries(forms)) {
      for (const { field, from } of list) {
        if (fact(profile, from) === undefined) {
          problems.push(`${store} ${form} ${field}: "${from}" names no fact in the profile`);
        }
      }
    }
  }
  return { ok: problems.length === 0, problems };
}

// Only what needs no judgment. Everything else is left for the session to draft.
export function draftAnswers(profile) {
  const out = { apple: {}, play: {} };
  const put = (store, form, field, answer, from) => (out[store][form] ??= []).push({ field, answer, from });
  const { price, audience, links } = profile;

  if (profile.collects.length === 0) {
    put('apple', 'privacy', 'dataCollected', false, 'collects');
    put('play', 'data-safety', COLLECTS, false, 'collects');
  }
  if (links.privacy) put('apple', 'privacy', 'privacyPolicyUrl', links.privacy, 'links.privacy');
  if (links.privacy) put('play', 'category-contact', 'privacyPolicy', links.privacy, 'links.privacy');
  if (links.marketing) put('play', 'category-contact', 'website', links.marketing, 'links.marketing');
  // an amount with no decision date is a proposal, not a price
  if (price.decidedOn && price.amount !== null) {
    put('play', 'price', 'paid', price.amount > 0, 'price.amount');
    put('play', 'price', 'price', price.amount, 'price.amount');
    put('play', 'price', 'currency', price.currency, 'price.currency');
  }
  if (audience.decidedOn && audience.appleKids !== null) {
    put('apple', 'age-rating', 'madeForKids', audience.appleKids, 'audience.appleKids');
  }
  if (audience.decidedOn && audience.playTargetAges !== null) {
    put('play', 'audience', 'targetAges', audience.playTargetAges, 'audience.playTargetAges');
  }
  return out;
}

const cell = (text) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

// The import file for the play data-safety answers, or null when there are none. Each answer's field is a
// question id; true/false answers the question, a response id (or a list of them) is marked TRUE.
export function dataSafetyCsv(answers) {
  const list = answers.play?.['data-safety'];
  if (!list?.length) return null;
  const rows = [COLUMNS];
  for (const { field, answer } of list) {
    const known = QUESTIONS.find(([pattern]) => pattern.test(field));
    if (!known) throw new Error(`"${field}" is not a data safety question id`);
    const [, requirement, label] = known;
    if (typeof answer === 'boolean') {
      rows.push([field, '', answer ? 'TRUE' : 'FALSE', requirement, label]);
      continue;
    }
    for (const response of [answer].flat()) {
      if (typeof response !== 'string' || !/^PSL_[A-Z_]+$/.test(response)) {
        throw new Error(`the answer to "${field}" must be true, false or response ids, got ${JSON.stringify(response)}`);
      }
      rows.push([field, response, 'TRUE', requirement, label]);
    }
  }
  return rows.map((row) => `${row.map(cell).join(',')}\r\n`).join('');
}
