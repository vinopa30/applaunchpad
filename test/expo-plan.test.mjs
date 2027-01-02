import test from 'node:test';
import assert from 'node:assert/strict';
import { itemsOf, planShoot } from '../adapters/expo/plan.mjs';
import { expand } from '../lib/shotlist.mjs';

const SIMULATORS = [
  { type: 'phone-big', family: 'iPhone', w: 1320, h: 2868, scale: 3 },
  { type: 'phone-mid', family: 'iPhone', w: 1206, h: 2622, scale: 3 },
  { type: 'pad-small', family: 'iPad', w: 1668, h: 2420, scale: 2 },
  { type: 'pad-big', family: 'iPad', w: 2064, h: 2752, scale: 2 },
];
const profileOf = (orientation, devices = ['phone', 'tablet']) => ({
  devices: { apple: devices, play: devices, mainTarget: 'phone' }, orientation,
});
const DRAFT = {
  run: '2027-01-01-a',
  scenes: [
    { id: 'shot', scene: 'orbit', use: 'screenshot', interface: 'on', order: 1 },
    { id: 'clip', scene: 'orbit', use: 'video', interface: 'on', order: 2, seconds: 2 },
    { id: 'clean', scene: 'orbit', use: 'master', interface: 'off', order: 3, seconds: 1 },
    { id: 'icon', scene: 'orbit', use: 'icon', interface: 'off', order: 4 },
  ],
};
function plan(orientation, { devices, ...more } = {}) {
  const profile = profileOf(orientation, devices);
  const list = expand(DRAFT, { profile });
  return { list, ...planShoot(list, { devices: profile.devices.apple, orientation, simulators: SIMULATORS, ios: true, android: true, ...more }) };
}
const find = ({ sessions }, size, id) => {
  const session = sessions.find((s) => s.items.some((i) => i.size === size && i.id === id));
  return { session, item: session?.items.find((i) => i.size === size && i.id === id) };
};

for (const orientation of ['portrait', 'landscape']) {
  test(`every store size has a place, for a ${orientation} app`, () => {
    const made = plan(orientation);
    assert.deepEqual(made.failed, []);
    assert.equal(made.sessions.flatMap((s) => s.items).length, itemsOf(made.list).length);
    for (const { canvas, items } of made.sessions) {
      for (const { w, h, stage } of items) {
        if (!stage) {
          assert.deepEqual(canvas, { w, h });
          continue;
        }
        assert.deepEqual([stage.w, stage.h], [w, h]);
        // the marker needs its band above the box
        assert.ok(stage.x >= 0 && stage.x + w <= canvas.w && stage.y >= 32 && stage.y + h <= canvas.h, `${w}x${h}`);
      }
    }
  });
}

test('Apple\'s screenshots are whole simulator screens and Play\'s whole emulator screens', () => {
  const made = plan('portrait');
  assert.equal(find(made, '1320x2868', 'shot').session.device.type, 'phone-big');
  assert.equal(find(made, '2064x2752', 'shot').session.device.type, 'pad-big');
  const play = find(made, '1080x1920', 'shot').session;
  assert.equal(play.platform, 'android');
  assert.equal(play.density, 420);
  assert.equal(find(made, '1440x2560', 'shot').session.density, 288);
});

test('a phone-only app is never put on an iPad', () => {
  const made = plan('portrait', { devices: ['phone'] });
  assert.ok(made.sessions.every((s) => s.device?.family !== 'iPad'));
  // a phone screen is too narrow for a wide picture of a portrait app, and that is said
  assert.ok(made.failed.every((f) => f.size === '1920x1080' && /no iPhone simulator has room/.test(f.reason)));
  assert.equal(made.failed.length, 2);
});

test('with one platform set up the other\'s screenshots fail with the reason; an iPhone picture never stands in for Play', () => {
  const made = plan('portrait', { android: false });
  assert.deepEqual([...new Set(made.failed.map((f) => f.size))].sort(), ['1080x1920', '1440x2560']);
  assert.ok(made.failed.every((f) => f.id === 'shot' && /Android emulator.*no adapter\.expo\.android/.test(f.reason)));
  const other = plan('portrait', { ios: false, simulators: [] });
  assert.ok(other.sessions.every((s) => s.platform === 'android'));
  assert.ok(other.failed.some((f) => f.size === '886x1920' && /iOS simulator/.test(f.reason)));
  assert.ok(find(other, '1080x1350', 'clean').item);
});

test('a size no simulator has is a failure, not a nearby one', () => {
  const made = plan('portrait', { simulators: SIMULATORS.slice(1) });
  assert.deepEqual(made.failed.map((f) => [f.id, f.size]), [['shot', '1320x2868']]);
  assert.match(made.failed[0].reason, /exactly 1320x2868/);
});
