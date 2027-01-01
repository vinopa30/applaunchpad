import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mismatch, orderedSlots } from '../lib/devices.mjs';

const good = JSON.parse(readFileSync(new URL('./fixtures/shapes/profile.good.json', import.meta.url), 'utf8'));

function withDevices(apple, play, mainTarget, orientation = 'landscape') {
  return { ...structuredClone(good), orientation, devices: { apple, play, mainTarget, confirmedOn: '2027-01-01' } };
}

// A stand-in for lib/specs.mjs: two slots for each store and device.
const slotsFor = (store, device, orientation) => [1, 2].map((n) => ({
  id: `${store}-${device}-${orientation}-${n}`, store, device, size: '10x20', min: 1, max: 10, required: n === 1,
}));

const order = (result) => result.slots.map((s) => `${s.store}-${s.device}`);

test('a tablet-first profile lists tablet slots before phone slots on both stores', () => {
  const result = orderedSlots(withDevices(['phone', 'tablet'], ['phone', 'tablet'], 'tablet'), slotsFor);
  assert.deepEqual(order(result), [
    'apple-tablet', 'apple-tablet', 'apple-phone', 'apple-phone',
    'play-tablet', 'play-tablet', 'play-phone', 'play-phone',
  ]);
  assert.deepEqual(result.notes, []);
});

test('slots come through unchanged, asked for in the profile orientation', () => {
  const result = orderedSlots(withDevices(['phone'], [], 'phone', 'portrait'), slotsFor, ['apple']);
  assert.deepEqual(result.slots, slotsFor('apple', 'phone', 'portrait'));
});

test('a tablet-only profile yields no phone slots and two "not supported, by choice" lines', () => {
  const asked = [];
  const result = orderedSlots(withDevices(['tablet'], ['tablet'], 'tablet'), (...args) => {
    asked.push(args[1]);
    return slotsFor(...args);
  });
  assert.deepEqual(asked, ['tablet', 'tablet']);
  assert.ok(result.slots.every((s) => s.device === 'tablet'));
  assert.deepEqual(result.notes, [
    { store: 'apple', device: 'phone', text: 'not supported, by choice' },
    { store: 'play', device: 'phone', text: 'not supported, by choice' },
  ]);
});

test('a store without the main target starts with its supported device', () => {
  const result = orderedSlots(withDevices(['tablet'], ['phone'], 'tablet'), slotsFor);
  assert.deepEqual(order(result), ['apple-tablet', 'apple-tablet', 'play-phone', 'play-phone']);
  assert.deepEqual(result.notes.map((n) => `${n.store}-${n.device}`), ['apple-phone', 'play-tablet']);
});

test('only the asked stores, and an unknown store is refused', () => {
  const profile = withDevices(['tablet'], ['tablet'], 'tablet');
  const result = orderedSlots(profile, slotsFor, ['play']);
  assert.deepEqual(order(result), ['play-tablet', 'play-tablet']);
  assert.equal(result.notes.length, 1);
  assert.throws(() => orderedSlots(profile, slotsFor, ['steam']), /"steam"/);
});

const detected = (apple, play, orientation = 'landscape') => ({ apple, play, orientation });

test('a build that allows phones while the profile says tablets only is a mismatch', () => {
  const lines = mismatch(withDevices(['tablet'], ['tablet'], 'tablet'), detected(['tablet'], ['phone', 'tablet']));
  assert.deepEqual(lines, ['Play: the build installs on phones while the profile confirms tablets only']);
});

test('a build that matches has no lines, whatever order the devices are listed in', () => {
  assert.deepEqual(mismatch(good, detected(['phone', 'tablet'], ['phone', 'tablet'])), []);
});

test('a confirmed device the build leaves out, and a wrong orientation, are reported', () => {
  const lines = mismatch(
    withDevices(['phone', 'tablet'], ['tablet'], 'tablet'),
    detected(['tablet'], ['tablet'], 'portrait'),
  );
  assert.deepEqual(lines, [
    'Apple: the profile confirms phones but the build does not install on them',
    'the build is portrait while the profile says landscape',
  ]);
});

test('a store the profile leaves out is still compared', () => {
  const lines = mismatch(withDevices(['tablet'], [], 'tablet'), detected(['tablet'], ['tablet']));
  assert.deepEqual(lines, ['Play: the build installs on tablets while the profile confirms no devices']);
});

test('something that was not detected is never read as matching', () => {
  const lines = mismatch(withDevices(['tablet'], ['tablet'], 'tablet'), { apple: ['tablet'] });
  assert.deepEqual(lines, [
    'Play: what the build installs on was not detected',
    'the orientation of the build was not detected',
  ]);
});
