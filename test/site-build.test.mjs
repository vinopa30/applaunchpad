import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { mergeAssets } from '../lib/assets.mjs';
import { buildSite, CSP } from '../lib/site/build.mjs';
import { checkFiles, checkSite, priceProblems } from '../lib/site/check.mjs';
import { escape, html } from '../lib/site/pages.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { patch, siteApp, writeFaq } from './fixtures/site/app.mjs';
import { makePng, tmpDir } from './helpers.mjs';

const today = '2027-01-01';
const read = (built, name) => readFileSync(path.join(built.dir, 'public', name), 'utf8');

for (const [kind, other, shape] of [['phone', 'tablet', 'tall'], ['tablet', 'phone', 'wide']]) {
  test(`the ${kind} sample: builds, passes its check in a browser, main target first`, async () => {
    const dir = await siteApp(kind);
    const built = await buildSite(dir, { today });
    const home = read(built, 'index.html');
    assert.ok(home.indexOf(`/img/${kind}-1-`) < home.indexOf(`/img/${other}-1-`));
    assert.match(home, new RegExp(`hero-${shape}`));
    assert.match(home, /Coming to the App Store and Google Play/);
    assert.doesNotMatch(home, /class="button"/);
    assert.match(home, /<video[^>]+poster="/);
    const checked = await checkSite(dir);
    assert.deepEqual(checked.problems, []);
    assert.equal(checked.pictures.length, 10);
    for (const p of checked.pictures) assert.ok(existsSync(path.join(dir, 'store', p)));
    const press = await sharp(path.join(built.dir, 'public', 'press', `${kind}-1.png`)).metadata();
    assert.ok(press.width > 1000, 'the press gets the original size');
    const share = await sharp(path.join(built.dir, 'public', 'img', 'share.jpg')).metadata();
    assert.deepEqual([share.width, share.height], [1200, 630]);
  });
}

test('the same facts give the same files, and a rebuild stays in the unfinished round', async () => {
  const dir = await siteApp('phone', { video: false, stills: 1 });
  const first = await buildSite(dir, { today });
  const second = await buildSite(dir, { today });
  assert.deepEqual([first.round, first.hash], [second.round, second.hash]);
  patch(dir, (p) => { p.site.tagline = 'Another line'; });
  assert.notEqual((await buildSite(dir, { today })).hash, first.hash);
  assert.notEqual((await buildSite(dir, { today, fresh: true })).round, first.round);
});

test('text from files is escaped everywhere', async () => {
  const evil = '"><script>alert(1)</script>';
  assert.equal(html`<p title="${evil}">${evil}${null}${false}</p>`.text, `<p title="${escape(evil)}">${escape(evil)}</p>`);
  const dir = await siteApp('phone', { video: false, stills: 1 });
  patch(dir, (p) => { p.name = `Evil ${evil}`; p.site.project = 'evil'; p.site.tagline = evil; p.genre = evil; });
  writeFaq(dir, [{ id: evil, question: evil, answer: evil }]);
  const built = await buildSite(dir, { today });
  for (const name of ['index.html', 'support.html', 'press.html', 'privacy.html']) assert.doesNotMatch(read(built, name), /<script>/);
});

test('FAQ entries and store buttons show; the security rules allow nothing from outside', async () => {
  const dir = await siteApp('phone', { video: false, stills: 1 });
  writeFaq(dir, [{ id: 'save', question: 'Is my garden saved?', answer: 'Yes, on the device.', addedOn: today }]);
  patch(dir, (p) => { p.links.play = `https://play.google.com/store/apps/details?id=${p.ids.packageName}`; });
  const built = await buildSite(dir, { today });
  assert.match(read(built, 'support.html'), /Is my garden saved\?/);
  const home = read(built, 'index.html');
  assert.match(home, /data-store="play" href="https:\/\/play\.google\.com[^"]+utm_campaign=site-top/);
  assert.match(home, /Also coming to the App Store/);
  assert.match(home, /<html lang="en-US" data-stores="play">/);
  const config = JSON.parse(readFileSync(path.join(built.dir, 'vercel.json'), 'utf8'));
  assert.equal(config.headers[0].headers[0].value, CSP);
  assert.doesNotMatch(CSP, /unsafe|https?:|\*/);
  assert.deepEqual(await checkFiles(built.dir, loadProfile(dir)), []);
});

test('the check finds what is wrong', async () => {
  const dir = await siteApp('phone', { video: false, stills: 1 });
  const built = await buildSite(dir, { today });
  const file = path.join(built.dir, 'public', 'index.html');
  const good = readFileSync(file, 'utf8');
  for (const [add, why] of [
    ['<img src="https://cdn.example.com/a.png" width="1" height="1" alt="">', /from outside the site/],
    ['<a href="/nowhere">x</a>', /leads to nothing/],
    ['<a href="/support#gone">x</a>', /not on that page/],
    ['<a href="https://example.com/">x</a>', /neither a page of the site/],
    ['<img src="/img/share.jpg" alt="">', /has no size/],
    ['<p>Like Zorbling, but calm</p>', /banned word "Zorbling"/],
    ['<p>A game for kids</p>', /does not allow "for kids"/],
    ['<p>Only $2.99</p>', /has not decided one/],
    ['<p>Free to play</p>', /says the app is free/],
    ['<p style="color:red">x</p>', /inline style/],
  ]) {
    writeFileSync(file, good.replace('</main>', `${add}</main>`));
    assert.match((await checkFiles(built.dir, loadProfile(dir))).join('\n'), why);
  }
  writeFileSync(file, good);
  patch(dir, (p) => { p.site.domain = 'sample.example'; });
  assert.match((await checkFiles(built.dir, loadProfile(dir))).join('\n'), /was built for another address/);
  rmSync(path.join(built.dir, 'public', 'privacy.html'));
  assert.match((await checkFiles(built.dir, loadProfile(dir))).join('\n'), /the page \/privacy is missing/);
});

test('a decided price may be named, no other', () => {
  const price = { amount: 2.99, currency: 'USD', decidedOn: today, products: [] };
  assert.deepEqual(priceProblems('USD 2.99', { price }), []);
  assert.equal(priceProblems('Was $5.99', { price }).length, 1);
  assert.deepEqual(priceProblems('Feel free to write. No ads.', { price }), []);
  assert.deepEqual(priceProblems('Free', { price: { ...price, amount: 0 } }), []);
});

test('no picture of the main target, no icon or a font outside the app: refused in plain words', async () => {
  const dir = await siteApp('phone', { video: false, stills: 0 });
  await assert.rejects(buildSite(dir, { today }), /no picture of the app on its main target, a phone/);
  // the store screenshots stand in where the library has nothing
  await makePng(path.join(dir, 'store', 'listing', 'apple', '01.png'), { w: 660, h: 1434 });
  mergeAssets(dir, { pictures: [{ file: 'apple/01.png', slot: 'apple-shot-iphone-large' }] });
  const built = await buildSite(dir, { today });
  assert.match(built.notes.join('\n'), /phone pictures are the store screenshots/);
  assert.match(built.notes.join('\n'), /no promo video/);
  assert.doesNotMatch(read(built, 'index.html'), /<video/);
  const outside = path.join(tmpDir(), 'f.ttf');
  writeFileSync(outside, 'x');
  patch(dir, (p) => { p.site.webFont = outside; });
  await assert.rejects(buildSite(dir, { today }), /not a file in the app's folder/);
  assert.equal(existsSync(path.join(built.dir, 'public', 'index.html')), true, 'the last good build is kept');
  mkdirSync(path.join(dir, 'fonts'));
  writeFileSync(path.join(dir, 'fonts', 'f.woff2'), 'x');
  patch(dir, (p) => { p.site.webFont = 'fonts/f.woff2'; });
  const withFont = await buildSite(dir, { today });
  assert.match(read(withFont, 'site.css'), /url\("\/brand\.woff2"\)/);
  rmSync(path.join(dir, 'art', 'icon.png'));
  await assert.rejects(buildSite(dir, { today }), /icon named in the profile/);
});
