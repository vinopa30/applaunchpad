import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KINDS, assertValid, validate } from '../lib/schema.mjs';
import { PHASES, createRun, loadRun, setPhase } from '../lib/run-record.mjs';
import { tmpDir } from './helpers.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/shapes/${name}.json`, import.meta.url), 'utf8'));
const profile = () => fixture('profile.good');

// The fields each bad fixture must be told about.
const BAD = {
  profile: ['ids.bundleId', 'devices.play[1]', 'devices.mainTarget', 'devices.confirmedOn', 'price.amount'],
  scenes: ['[0].interface[0]', '[0].kinds', '[1].name'],
  shotlist: ['mainTarget', 'scenes[0].sizes[0].size', 'scenes[1].use'],
  shoot: ['fps', 'made[0].kind', 'failed[0].reason'],
  edit: ['cuts[0].size', 'cuts[0].clips[0].out', 'cuts[0].music.gainDb'],
  library: ['items[0].addedOn', 'items[1].tags', 'items[1].path'],
  decisions: ['run', 'items.icon.state', 'items', 'items.price.at', 'items.price.seen', 'approvedAt'],
  forms: ['apple.privacy[0].answer', 'apple.privacy[0].from', 'steam'],
  stop: ['store', 'reason', 'answers[0].from'],
  readiness: ['store', 'level', 'text'],
  finding: ['date', 'source', 'sureness'],
  learning: ['date', 'source', 'sureness'],
  run: ['phase', 'produced', 'answers.stores[0]', 'history[0].at'],
};

test('KINDS lists every shape', () => {
  assert.deepEqual([...KINDS].sort(), Object.keys(BAD).sort());
});

for (const [kind, fields] of Object.entries(BAD)) {
  test(`${kind}: the good example passes`, () => {
    assert.deepEqual(validate(kind, fixture(`${kind}.good`)), { ok: true, problems: [] });
  });
  test(`${kind}: the bad example fails and names each field`, () => {
    const { ok, problems } = validate(kind, fixture(`${kind}.bad`));
    assert.equal(ok, false);
    for (const field of fields) {
      assert.ok(problems.some((p) => p.startsWith(`${field}: `)), `nothing about ${field} in:\n${problems.join('\n')}`);
    }
    assert.equal(problems.length, fields.length, problems.join('\n'));
  });
}

test('a profile with later-phase keys and unknown keys passes', () => {
  const value = { ...profile(), ads: { markets: [] }, channels: [], posting: {}, site: {}, alerts: {}, tests: [], release: {}, somethingNew: 1 };
  value.keychain.scheduler = 'SAMPLE_SCHEDULER_KEY';
  value.live.domain = false;
  assert.equal(validate('profile', value).ok, true);
});

test('a profile that has not decided price or audience yet passes', () => {
  const value = profile();
  value.price = { amount: null, currency: 'USD', decidedOn: null, products: [] };
  value.audience = { appleKids: null, playTargetAges: null, decidedOn: null };
  value.licences[0].note = ''; // the readiness check reports this, so the profile must still load
  delete value.ids.ascAppId;
  delete value.adapter.pc;
  delete value.sample;
  assert.deepEqual(validate('profile', value).problems, []);
});

test('a main target no store supports is reported in plain words', () => {
  const value = profile();
  value.devices = { apple: ['phone'], play: [], mainTarget: 'tablet', confirmedOn: '2027-01-01' };
  assert.deepEqual(validate('profile', value).problems, ['devices.mainTarget: "tablet" is not one of the supported devices']);
});

test('a main target supported on one store only passes', () => {
  const value = profile();
  value.devices = { apple: [], play: ['tablet'], mainTarget: 'tablet', confirmedOn: '2027-01-01' };
  assert.equal(validate('profile', value).ok, true);
});

test('a size with spaces fails and says how sizes are written', () => {
  const value = fixture('shoot.good');
  value.made[0].size = '1920 x 1080';
  assert.deepEqual(validate('shoot', value).problems, ['made[0].size: "1920 x 1080" is not a size written <width>x<height>']);
});

test('a date that does not exist fails; a leap day passes', () => {
  const value = fixture('finding.good');
  assert.equal(validate('finding', { ...value, date: '2028-02-29' }).ok, true);
  assert.deepEqual(validate('finding', { ...value, date: '2027-02-29' }).problems,
    ['date: "2027-02-29" is not a real date written YYYY-MM-DD']);
});

test('a wrong top-level value is reported, not thrown', () => {
  for (const kind of KINDS) {
    for (const value of [null, 5, 'x', undefined]) assert.equal(validate(kind, value).ok, false, `${kind} ${value}`);
  }
  assert.equal(validate('profile', { devices: { apple: 'phone', mainTarget: 'phone' } }).ok, false);
});

test('an unknown kind throws', () => {
  assert.throws(() => validate('nothing', {}), /unknown shape "nothing"/);
});

test('assertValid returns the value, or throws one error with every problem', () => {
  const good = profile();
  assert.equal(assertValid('profile', good), good);
  assert.throws(() => assertValid('profile', fixture('profile.bad')), (err) => {
    for (const field of BAD.profile) assert.ok(err.message.includes(field), field);
    assert.match(err.message, /^the profile is not valid/);
    return true;
  });
});

test('the run schema accepts what createRun and setPhase write, for every phase', () => {
  const app = tmpDir();
  const made = createRun(app, { app: 'Sample App' });
  assert.deepEqual(validate('run', made).problems, []);
  for (const phase of PHASES) setPhase(app, made.id, phase);
  assert.deepEqual(validate('run', loadRun(app, made.id)).problems, []);
});

test('profile: brand, key names and spend cap each have one fixed form', () => {
  const good = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));
  const broken = structuredClone(good);
  broken.brand.fonts = ['fonts/sample.ttf'];
  broken.brand.colours.accent = 'orange';
  broken.keychain.appleKey = { name: 'SAMPLE_APPLE_KEY' };
  broken.spendCap = 25;
  const { ok, problems } = validate('profile', broken);
  assert.equal(ok, false);
  for (const field of ['brand.fonts', 'brand.colours.accent', 'keychain.appleKey', 'spendCap']) {
    assert.ok(problems.some((p) => p.startsWith(`${field}:`)), `expected a problem naming ${field}, got: ${problems.join(' | ')}`);
  }
});
