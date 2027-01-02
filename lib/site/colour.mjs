// The site's colours, worked out from the three brand colours so that every pair of text and ground reaches
// WCAG AA (4.5 to 1 for text, 3 to 1 for the edge of a button). A brand colour that fails is moved towards
// black or white until it passes, never further.
const WHITE = '#ffffff';
const BLACK = '#000000';
export const AA = 4.5;
const EDGE = 3;

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

// t of b in a
export const mix = (a, b, t) => toHex(channels(a).map((v, i) => v + (channels(b)[i] - v) * t));

// https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
export function luminance(hex) {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const strongest = (ground) => (contrast(WHITE, ground) >= contrast(BLACK, ground) ? WHITE : BLACK);

// The colour, moved as little as needed to reach `least` on every ground given.
export function reach(colour, grounds, least = AA) {
  const list = [grounds].flat();
  const goal = strongest(list[0]);
  for (let t = 0; t < 1; t += 0.02) {
    const tried = mix(colour, goal, t);
    if (list.every((g) => contrast(tried, g) >= least)) return tried;
  }
  return goal;
}

// A bright accent darkened until it can be read turns to mud; then the brand's own ground is the better link.
function linkOn(grounds, accent, other) {
  const passes = (c) => grounds.every((g) => contrast(c, g) >= AA);
  return !passes(accent) && passes(other) ? other : reach(accent, grounds);
}

function scheme(ground, surface, text, accent, other) {
  const grounds = [ground, surface];
  const ink = reach(text, grounds, 7);
  return {
    ground, surface, ink,
    soft: reach(mix(ink, ground, 0.3), grounds),
    line: mix(ink, ground, 0.84),
    link: linkOn(grounds, accent, other),
  };
}

// {hero, light, dark, adjusted}: the hero wears the brand in both modes, the rest of the page follows the
// reader's. adjusted names the brand colours that could not be used as they are.
export function palette({ background, text, accent }) {
  const brandIsDark = luminance(background) < 0.18;
  const button = reach(accent, background, EDGE);
  const hero = { ground: background, ink: reach(text, background), button, onButton: reach(mix(background, strongest(button), 0.5), button) };
  hero.soft = reach(mix(hero.ink, background, 0.2), background);

  // a little of the accent keeps the light ground from looking grey
  const light = brandIsDark ? mix(mix(background, accent, 0.5), WHITE, 0.93) : mix(background, WHITE, luminance(background) > 0.75 ? 0 : 0.85);
  const dark = mix(background, BLACK, brandIsDark ? 0.45 : 0.88);
  const adjusted = [];
  if (hero.ink !== text.toLowerCase()) adjusted.push(`text ${text} became ${hero.ink} on ${background}`);
  if (button !== accent.toLowerCase()) adjusted.push(`accent ${accent} became ${button} for buttons on ${background}`);
  return {
    hero,
    light: scheme(light, mix(light, WHITE, 0.65), brandIsDark ? mix(background, BLACK, 0.4) : text, accent, background),
    dark: scheme(dark, mix(dark, WHITE, 0.06), brandIsDark ? text : WHITE, accent, background),
    adjusted,
  };
}
