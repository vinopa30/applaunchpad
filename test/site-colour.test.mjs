import assert from 'node:assert/strict';
import test from 'node:test';
import { AA, contrast, palette, reach } from '../lib/site/colour.mjs';

const pairs = (p) => [
  ['hero ink', p.hero.ink, p.hero.ground], ['hero soft', p.hero.soft, p.hero.ground], ['button text', p.hero.onButton, p.hero.button],
  ...['light', 'dark'].flatMap((m) => ['ink', 'soft', 'link'].flatMap((c) => ['ground', 'surface'].map((g) => [`${m} ${c} on ${g}`, p[m][c], p[m][g]]))),
];

test('contrast is the WCAG ratio', () => {
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
  assert.equal(contrast('#777777', '#ffffff').toFixed(2), '4.48');
});

test('every text and ground pair reaches AA, whatever the brand colours are', () => {
  let seed = 7;
  const next = () => { seed = (seed * 48271) % 2147483647; return `#${(seed % 0xffffff).toString(16).padStart(6, '0')}`; };
  const brands = [['#14382c', '#ffffff', '#ffd54a'], ['#ffffff', '#ffffff', '#ffffff'], ['#000000', '#000000', '#000000'], ['#808080', '#7f7f7f', '#818181'], ['#fff3d6', '#331a00', '#ff7a00']];
  for (let i = 0; i < 300; i++) brands.push([next(), next(), next()]);
  for (const [background, text, accent] of brands) {
    const p = palette({ background, text, accent });
    for (const [name, a, b] of pairs(p)) assert.ok(contrast(a, b) >= AA, `${name} ${a} on ${b} is ${contrast(a, b).toFixed(2)} for ${background} ${text} ${accent}`);
    assert.ok(contrast(p.hero.button, p.hero.ground) >= 3);
  }
});

test('a brand that already passes is used as it is, one that fails is changed and named', () => {
  const good = palette({ background: '#14382c', text: '#ffffff', accent: '#ffd54a' });
  assert.deepEqual([good.hero.ground, good.hero.ink, good.hero.button, good.adjusted], ['#14382c', '#ffffff', '#ffd54a', []]);
  assert.equal(palette({ background: '#14382c', text: '#1f4a3b', accent: '#14402c' }).adjusted.length, 2);
  assert.equal(reach('#ffffff', '#14382c'), '#ffffff');
});
