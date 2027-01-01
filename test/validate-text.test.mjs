import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkField, checkListing } from '../lib/validate-text.mjs';

const GOOD = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));

function profile(changes = {}) {
  return {
    ...structuredClone(GOOD),
    storeNames: { apple: 'Sample App', play: 'Sample App' },
    bannedWords: ['Blockcraft', 'best ever'],
    audience: { appleKids: null, playTargetAges: null, decidedOn: null },
    ...changes,
  };
}

const decided = (appleKids, playTargetAges) => profile({
  audience: { appleKids, playTargetAges, decidedOn: '2027-01-01' },
});

const listing = () => ({
  apple: { name: 'Sample App', subtitle: 'Shapes that move', keywords: 'shapes,toy,calm', description: 'A calm toy.' },
  play: { title: 'Sample App', shortDescription: 'Shapes that move', fullDescription: 'A calm toy.' },
});

test('a 31-character name fails, with the count and the limit', () => {
  const name = 'a'.repeat(31);
  const result = checkField('apple', 'name', name, profile({ storeNames: { apple: name, play: name } }));
  assert.equal(result.ok, false);
  assert.deepEqual([result.count, result.max, result.unit], [31, 30, 'characters']);
  assert.match(result.problems.join('\n'), /31 characters.*30/);
  const short = 'a'.repeat(30);
  assert.equal(checkField('apple', 'name', short, profile({ storeNames: { apple: short, play: short } })).ok, true);
});

test('keywords of 100 characters that are 104 bytes fail', () => {
  const words = `${'abcdefg,'.repeat(12)}${'é'.repeat(4)}`;
  assert.equal([...words].length, 100);
  assert.equal(Buffer.byteLength(words), 104);
  const result = checkField('apple', 'keywords', words, profile());
  assert.equal(result.ok, false);
  assert.deepEqual([result.count, result.max, result.unit], [104, 100, 'bytes']);
  assert.match(result.problems.join('\n'), /104 bytes.*100/);
});

test('review notes are counted in bytes too', () => {
  const result = checkField('apple', 'reviewNotes', 'é'.repeat(2001), profile());
  assert.deepEqual([result.ok, result.count, result.unit], [false, 4002, 'bytes']);
});

test('an emoji or an accented character counts as one character', () => {
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  const decomposed = 'e\u0301';
  for (const one of [family, decomposed, 'é', '\u{1F600}']) {
    const result = checkField('apple', 'subtitle', one.repeat(30), profile());
    assert.deepEqual([result.ok, result.count], [true, 30], one);
    assert.equal(checkField('apple', 'subtitle', one.repeat(31), profile()).ok, false);
  }
});

test('a name under the minimum in specs.json fails', () => {
  const result = checkField('apple', 'name', 'A', profile({ storeNames: { apple: 'A', play: 'A' } }));
  assert.equal(result.ok, false);
  assert.match(result.problems.join('\n'), /at least 2/);
});

test('a banned word fails and each one is named', () => {
  const result = checkField('play', 'fullDescription', 'Like BLOCKCRAFT, the Best  Ever toy.', profile());
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 2);
  assert.match(result.problems[0], /"Blockcraft"/);
  assert.match(result.problems[1], /"best ever"/);
});

test('a banned word matches whole words only', () => {
  const p = profile({ bannedWords: ['art', 'c++'] });
  assert.equal(checkField('play', 'fullDescription', 'Start the cart. Arté.', p).ok, true);
  assert.equal(checkField('play', 'fullDescription', 'Pixel-art toy.', p).ok, false);
  assert.equal(checkField('play', 'fullDescription', 'Made with C++.', p).ok, false);
});

const KIDS = [
  'A game for kids.', 'Made for Children', 'for your little kids', 'A kid-friendly toy', 'child friendly',
  'Toddlers love it', 'preschool shapes', 'for pre-schoolers', 'kindergarten fun', 'a kids’ game',
  "children's games", 'kid-safe fun', 'safe for kids',
];

test('"for kids" wording fails when the profile has no such decision', () => {
  for (const text of KIDS) {
    for (const [store, field] of [['apple', 'description'], ['play', 'fullDescription']]) {
      const result = checkField(store, field, text, profile());
      assert.equal(result.ok, false, `${store}: ${text}`);
      assert.match(result.problems.join('\n'), /audience/);
    }
  }
  assert.equal(checkField('apple', 'keywords', 'shapes,kids,toy', profile()).ok, false);
});

test('"for kids" wording passes when the decision allows it, store by store', () => {
  const both = decided(true, ['6-8', '13-15']);
  for (const text of KIDS) {
    assert.equal(checkField('apple', 'description', text, both).ok, true, text);
    assert.equal(checkField('play', 'fullDescription', text, both).ok, true, text);
  }
  const playOnly = decided(false, ['5 and under']);
  assert.equal(checkField('apple', 'description', 'For kids', playOnly).ok, false);
  assert.equal(checkField('play', 'fullDescription', 'For kids', playOnly).ok, true);
  const older = decided(true, ['13-15', '16-17', '18 and over']);
  assert.equal(checkField('play', 'fullDescription', 'For kids', older).ok, false);
  // a value with no decision date is not a decision
  const undated = profile({ audience: { appleKids: true, playTargetAges: ['6-8'], decidedOn: null } });
  assert.equal(checkField('apple', 'description', 'For kids', undated).ok, false);
});

test('ordinary words are not taken for "for kids" wording', () => {
  const text = 'A kidney-shaped pond. For kidding around. Childhood memories.';
  assert.equal(checkField('apple', 'description', text, profile()).ok, true);
});

test('wasted spaces and words from the name are reported, not failed', () => {
  const result = checkField('apple', 'keywords', 'shapes, sample,calm', profile());
  assert.equal(result.ok, true);
  assert.match(result.notes.join('\n'), /space/);
  assert.match(result.notes.join('\n'), /"sample"/);
  assert.match(checkField('apple', 'keywords', 'shapes calm', profile()).notes.join('\n'), /comma/);
  assert.deepEqual(checkField('apple', 'keywords', 'shapes,calm', profile()).notes, []);
});

test('review notes are private: no "for kids" or banned-word rule, but the limit holds', () => {
  const note = 'Made for kids? No. It is not like Blockcraft.';
  assert.deepEqual(checkField('apple', 'reviewNotes', note, profile()).problems, []);
  assert.equal(checkField('apple', 'description', note, profile()).ok, false);
  assert.equal(checkField('apple', 'reviewNotes', 'for kids '.repeat(500), profile()).problems.length, 1);
});

test('no price rule applies to store text', () => {
  assert.equal(checkField('apple', 'description', 'Only $2.99 today.', profile()).ok, true);
});

test("a name or title that is not the profile's store name fails", () => {
  const p = profile({ storeNames: { apple: 'Sample App', play: 'Sample App Play' } });
  assert.equal(checkField('apple', 'name', 'Sample App', p).ok, true);
  assert.match(checkField('play', 'title', 'Sample App', p).problems.join('\n'), /Sample App Play/);
});

test('a good listing passes', () => {
  const result = checkListing(listing(), profile());
  assert.equal(result.ok, true);
  assert.deepEqual(result.problems, []);
  assert.equal(result.fields.length, 7);
});

test('every required field that is empty or missing is a problem', () => {
  const result = checkListing({ apple: { description: '  \n ' }, play: {} }, profile());
  assert.equal(result.ok, false);
  const named = result.fields.filter((f) => !f.ok).map((f) => `${f.store}/${f.field}`);
  assert.deepEqual(named, [
    'apple/name', 'apple/subtitle', 'apple/keywords', 'apple/description',
    'play/title', 'play/shortDescription', 'play/fullDescription',
  ]);
  assert.ok(result.problems.every((p) => /^(apple|play)\/\w+: .*empty/.test(p)));
});

test('only the stores asked for are checked, and unknown ones are refused', () => {
  const result = checkListing({ apple: listing().apple }, profile(), { stores: ['apple'] });
  assert.equal(result.ok, true);
  assert.throws(() => checkListing(listing(), profile(), { stores: ['web'] }), /unknown store "web"/);
  assert.throws(() => checkListing({ apple: { tagline: 'x' } }, profile()), /tagline/);
});
