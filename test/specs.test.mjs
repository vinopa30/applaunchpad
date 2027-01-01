import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { entries, entry, slotsFor, limit, preset, stale, questions } from '../lib/specs.mjs';

const raw = JSON.parse(readFileSync(new URL('../specs.json', import.meta.url), 'utf8')).entries;

// the date `days` after `from`, as YYYY-MM-DD
function after(from, days) {
  return new Date(Date.parse(`${from}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

test('every entry has an id, store, kind and source, and a date unless it carries a question', () => {
  assert.ok(raw.length > 0);
  assert.equal(new Set(raw.map((e) => e.id)).size, raw.length, 'ids are unique');
  for (const e of raw) {
    assert.ok(e.id && e.kind, JSON.stringify(e));
    assert.ok(['apple', 'play', 'ours'].includes(e.store), `${e.id}: store`);
    assert.equal(e.store === 'ours', e.ours === true, `${e.id}: house values are marked ours`);
    assert.ok(typeof e.source === 'string' && e.source.length > 0, `${e.id}: source`);
    assert.ok('checkedOn' in e, `${e.id}: checkedOn`);
    if (e.checkedOn === null) assert.ok(e.question, `${e.id}: no date, so it needs a question`);
    else assert.match(e.checkedOn, /^\d{4}-\d{2}-\d{2}$/, e.id);
    if (e.store !== 'ours' && e.checkedOn !== null) assert.match(e.source, /^https:\/\//, `${e.id}: a link`);
  }
});

test('the four unconfirmed facts are listed as questions', () => {
  assert.deepEqual(questions().map((e) => e.id).sort(), [
    'apple-device-support-removal',
    'apple-foldable-iphone-sizes',
    'apple-ipad-only-bought-on-iphone',
    'play-tablet-only-listing',
  ]);
  for (const e of questions()) assert.equal(e.checkedOn, null);
});

test('slotsFor turns the sizes for the orientation', () => {
  for (const store of ['apple', 'play']) {
    for (const device of ['phone', 'tablet']) {
      const wide = slotsFor(store, device, 'landscape');
      const tall = slotsFor(store, device, 'portrait');
      assert.ok(wide.length > 0, `${store} ${device}`);
      assert.equal(wide.length, tall.length);
      wide.forEach((slot, i) => {
        assert.deepEqual(Object.keys(slot).sort(), ['device', 'id', 'max', 'min', 'required', 'size', 'store']);
        assert.equal(slot.store, store);
        assert.equal(slot.device, device);
        const [w, h] = slot.size.split('x').map(Number);
        assert.ok(w > h, `${slot.id} landscape ${slot.size}`);
        assert.equal(tall[i].size, `${h}x${w}`);
        assert.ok(slot.min >= 1 && slot.max >= slot.min);
        assert.equal(typeof slot.required, 'boolean');
      });
    }
  }
});

test('slotsFor returns the landscape sizes for a landscape app, in order', () => {
  const sizes = (store, device) => slotsFor(store, device, 'landscape').map((s) => s.size);
  assert.deepEqual(sizes('apple', 'phone'), ['2868x1320', '2622x1206']);
  assert.deepEqual(sizes('apple', 'tablet'), ['2752x2064']);
  assert.deepEqual(sizes('play', 'phone'), ['1920x1080']);
  assert.deepEqual(sizes('play', 'tablet'), ['2560x1440', '2560x1440']);
  assert.equal(slotsFor('play', 'phone', 'landscape')[0].min, 2);
  assert.equal(slotsFor('play', 'phone', 'landscape')[0].max, 8);
  assert.equal(slotsFor('apple', 'tablet', 'landscape')[0].max, 10);
});

test('a scaled Apple class names the slot it is scaled from and is not a slot to fill', () => {
  const scaled = entries('screenshot-scaled');
  assert.ok(scaled.length > 0);
  const filled = new Set(entries('screenshot-slot').map((e) => e.id));
  for (const e of scaled) assert.ok(filled.has(e.from) || scaled.some((s) => s.id === e.from), e.id);
});

test('slotsFor refuses an unknown store, device or orientation by name', () => {
  assert.throws(() => slotsFor('steam', 'phone', 'landscape'), /steam/);
  assert.throws(() => slotsFor('apple', 'watch', 'landscape'), /watch/);
  assert.throws(() => slotsFor('apple', 'phone', 'sideways'), /sideways/);
});

test('limit says the unit, and Apple keywords are bytes', () => {
  assert.deepEqual(limit('apple', 'keywords'), { max: 100, unit: 'bytes' });
  assert.deepEqual(limit('apple', 'name'), { max: 30, unit: 'characters', min: 2 });
  assert.deepEqual(limit('apple', 'subtitle'), { max: 30, unit: 'characters' });
  for (const field of ['subtitle', 'promotionalText', 'description', 'whatsNew']) {
    assert.equal(limit('apple', field).unit, 'characters', field);
  }
  for (const field of ['title', 'shortDescription', 'fullDescription']) {
    assert.equal(limit('play', field).unit, 'characters', field);
    assert.ok(limit('play', field).max > 0);
  }
  assert.throws(() => limit('play', 'keywords'), /keywords/);
  assert.throws(() => limit('apple', 'slogan'), /slogan/);
});

test('preset gives the size for an orientation and resolves the encoding', () => {
  assert.equal(preset('preview-phone', 'landscape').size, '1920x886');
  assert.equal(preset('preview-phone', 'portrait').size, '886x1920');
  assert.equal(preset('preview-tablet', 'landscape').size, '1600x1200');
  const p = preset('preview-tablet');
  assert.equal(p.minSeconds, 15);
  assert.equal(p.maxSeconds, 30);
  assert.equal(p.fps, 30);
  assert.equal(p.encoding.videoCodec, 'h264');
  assert.equal(p.encoding.maxLevel, '4.0');
  assert.equal(preset('promo-wide').size, '1920x1080');
  assert.equal(preset('master-9x16').size, '1080x1920');
  assert.equal(preset('master-1x1').size, '1080x1080');
  assert.equal(preset('master-16x9').size, '1920x1080');
  assert.equal(preset('master-4x5').size, '1080x1350');
  for (const e of entries('preset')) {
    const got = preset(e.name);
    assert.ok(got.minSeconds < got.maxSeconds, e.name);
    assert.equal(got.fps, 30, e.name);
    assert.ok(got.encoding.videoCodec, e.name);
  }
  assert.throws(() => preset('preview-watch'), /preview-watch/);
  // a master is rendered in its own shape, never turned
  assert.throws(() => preset('master-9x16', 'landscape'), /master-9x16/);
  assert.throws(() => preset('preview-phone', 'sideways'), /sideways/);
});

test('the other store files are there to read by id', () => {
  assert.equal(entry('play-icon').size, '512x512');
  assert.equal(entry('play-feature-graphic').size, '1024x500');
  assert.ok(entry('play-bundle-size').baseModuleMaxMB > 0);
  assert.equal(entry('house-loudness').ours, true);
  assert.throws(() => entry('no-such-entry'), /no-such-entry/);
});

test('an entry 61 days old is stale and one 60 days old is not', () => {
  const { checkedOn, id } = entry('play-icon');
  assert.ok(!stale(after(checkedOn, 60)).includes(id));
  assert.ok(stale(after(checkedOn, 61)).includes(id));
  assert.ok(stale(after(checkedOn, 11), 10).includes(id));
  // a fact with no date is a question, not a stale value
  assert.ok(!stale(after(checkedOn, 1000)).includes('play-tablet-only-listing'));
  assert.throws(() => stale('soon'), /soon/);
});

test('a caller cannot change the facts for the next caller', () => {
  entry('play-icon').size = 'changed';
  assert.equal(entry('play-icon').size, '512x512');
});
