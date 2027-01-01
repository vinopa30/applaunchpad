// The shot list: the session says which scenes to shoot, this fills in the sizes and holds it to the rules.
import { FPS } from './adapter.mjs';
import { orderedSlots } from './devices.mjs';
import { STORES } from './run-record.mjs';
import { validate } from './schema.mjs';
import { entries, preset, slotsFor } from './specs.mjs';

export const MAX_SCREENSHOTS = 10;
export const MIN_VIDEO_SECONDS = 30;
// the icon master handed to both stores; specs.json only has Play's derived 512 one
export const ICON_SIZE = '1024x1024';

const MASTERS = ['master-9x16', 'master-1x1', 'master-16x9', 'master-4x5'];
const PREVIEWS = { phone: 'preview-phone', tablet: 'preview-tablet' };
const NEEDS_INTERFACE = { screenshot: 'on', video: 'on', master: 'off', icon: 'off' };
const STILL_USES = ['screenshot', 'icon'];
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const mainFirst = (main) => (main === 'tablet' ? ['tablet', 'phone'] : ['phone', 'tablet']);

// Every {size, slot} each use can take for this app and these stores, main target first.
function offered(profile, stores) {
  const main = profile.devices.mainTarget;
  const deviceOf = new Map(entries('screenshot-slot').map((e) => [e.id, e.device]));
  const { slots } = orderedSlots(profile, slotsFor, stores);
  // orderedSlots goes store by store; the main target leads across both stores
  const screenshot = slots
    .sort((a, b) => Number(deviceOf.get(a.id) !== main) - Number(deviceOf.get(b.id) !== main))
    .map(({ size, id }) => ({ size, slot: id }));
  const apple = stores.includes('apple') ? profile.devices.apple : [];
  const video = mainFirst(main)
    .filter((device) => apple.includes(device))
    .map((device) => ({ size: preset(PREVIEWS[device], profile.orientation).size, slot: PREVIEWS[device] }));
  // the promo and the masters have one fixed shape: they are never turned
  const fixed = (name) => ({ size: preset(name).size, slot: name });
  video.push(fixed('promo-wide'));
  return { screenshot, video, master: MASTERS.map(fixed), icon: [{ size: ICON_SIZE, slot: 'icon' }] };
}

// settings.presets narrows a video or master entry to the presets it names.
const narrows = (entry) => entry.use === 'video' || entry.use === 'master';

// The draft with every entry's sizes filled in. It checks nothing: that is check().
export function expand(draft, { profile, stores = STORES }) {
  const all = offered(profile, stores);
  const list = structuredClone(draft);
  list.mainTarget = profile.devices.mainTarget;
  for (const entry of Array.isArray(list.scenes) ? list.scenes : []) {
    const wanted = narrows(entry) ? entry.settings?.presets : undefined;
    const sizes = all[entry.use] ?? [];
    entry.sizes = structuredClone(Array.isArray(wanted) ? sizes.filter((s) => wanted.includes(s.slot)) : sizes);
  }
  return list;
}

const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december'
  + '|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\b\\.?';
const DAY = '(?<![\\d.,])(?:3[01]|[12]\\d|0?[1-9])(?:st|nd|rd|th)?(?![\\w%]|[.,]\\d)';
const YEAR = '(?:19|20)\\d\\d';
const CODE = '(?<![a-z])(?:USD|EUR|GBP|CAD|AUD|NZD|CHF|JPY|CNY|HKD|SGD|SEK|NOK|DKK|PLN|CZK|HUF|INR|BRL|MXN|KRW|ZAR)(?![a-z])';
const MONEY = `(?:\\p{Sc}|${CODE})`;

const PRICE = new RegExp(`${MONEY}\\s*\\d|\\d\\s*${MONEY}`, 'iu');
const DATES = [
  `\\b${MONTH}\\s*(?:${DAY}|${YEAR}\\b)`,
  `${DAY}\\s+(?:of\\s+)?\\b${MONTH}`,
  `\\b${YEAR}-\\d{1,2}-\\d{1,2}\\b`,
  // dots and dashes need a year, or every version number and range would be a date
  `\\b\\d{1,2}([./-])\\d{1,2}\\1(?:${YEAR}|\\d\\d)\\b`,
  // with slashes a day and a month are enough; "24/7" is not a date
  '(?<![\\d/])(?!24/7(?!\\d))(?:(?:0?[1-9]|1[0-2])/(?:3[01]|[12]\\d|0?[1-9])|(?:3[01]|[12]\\d|0?[1-9])/(?:0?[1-9]|1[0-2]))(?![\\d/])',
  '\\btoday\\b',
  '\\bnow only\\b',
].map((source) => new RegExp(source, 'i'));

export function captionProblems(caption) {
  const found = [];
  if (PRICE.test(caption)) found.push(`its caption states a price: "${caption}"`);
  if (DATES.some((date) => date.test(caption))) found.push(`its caption states a date: "${caption}"`);
  return found;
}

function sizeProblems(entry, allowed) {
  if (entry.sizes.length === 0) return ['has no sizes for this app and run'];
  return entry.sizes.flatMap(({ size, slot }) => {
    const own = allowed.find((s) => s.slot === slot);
    if (!own) {
      return [`the slot "${slot}" is not one a ${entry.use} entry takes for the devices and stores of this app and run`];
    }
    return own.size === size ? [] : [`is ${size} in slot "${slot}", which takes ${own.size}`];
  });
}

// What is wrong with one entry on its own.
function entryProblems(entry, scenes, all) {
  const { use, seconds } = entry;
  const found = [];
  if (!FILE_NAME.test(entry.id)) {
    found.push('its id cannot be a file name (use letters, digits, ".", "_" and "-", starting with a letter or digit)');
  }
  const needed = NEEDS_INTERFACE[use];
  if (entry.interface !== needed) found.push(`a ${use} entry needs the interface ${needed}`);
  const kind = STILL_USES.includes(use) ? 'still' : 'frames';
  const scene = scenes.find((s) => s.name === entry.scene);
  if (!scene) {
    found.push(`scene "${entry.scene}" is not in scenes.json`);
  } else {
    if (!scene.interface.includes(entry.interface)) {
      found.push(`scene "${entry.scene}" cannot be shot with the interface ${entry.interface}`);
    }
    if (!scene.kinds.includes(kind)) found.push(`scene "${entry.scene}" gives no ${kind}`);
  }
  if (kind === 'frames' && !(Math.round(seconds * FPS) >= 1)) found.push(`a ${use} entry needs seconds`);
  if (entry.caption !== undefined) found.push(...captionProblems(entry.caption));
  const wanted = narrows(entry) ? entry.settings?.presets : undefined;
  if (wanted !== undefined) {
    const known = use === 'master' ? MASTERS : [...Object.values(PREVIEWS), 'promo-wide'];
    if (!Array.isArray(wanted)) found.push('settings.presets must be a list of preset names');
    else found.push(...wanted.filter((n) => !known.includes(n)).map((n) => `"${n}" is not a ${use} preset (${known.join(', ')})`));
  }
  return [...found, ...sizeProblems(entry, all[use])];
}

// Shape errors name a position, "scenes[3].use"; the session knows its entries by id.
function byId(problem, list) {
  return problem.replace(/^scenes\[(\d+)\]/, (whole, at) => {
    const id = list?.scenes?.[at]?.id;
    return typeof id === 'string' ? `entry "${id}"` : whole;
  });
}

// { ok, problems }: every problem at once, in plain words.
// requireVideo false is for a run that is not a full Store run: it may have stills only.
export function check(list, { profile, scenes, stores = STORES, requireVideo = true }) {
  const shape = validate('shotlist', list);
  if (!shape.ok) return { ok: false, problems: shape.problems.map((p) => byId(p, list)) };
  const all = offered(profile, stores);
  const problems = [];
  if (list.mainTarget !== profile.devices.mainTarget) {
    problems.push(`mainTarget is "${list.mainTarget}" but the profile says "${profile.devices.mainTarget}"`);
  }
  const ids = new Set();
  for (const entry of list.scenes) {
    const say = (text) => problems.push(`entry "${entry.id}": ${text}`);
    // the Mac's disk does not tell "Bed" from "bed"
    const name = entry.id.toLowerCase();
    if (ids.has(name)) say('this id is used twice (capitals do not count)');
    ids.add(name);
    entryProblems(entry, scenes, all).forEach(say);
  }

  const shots = list.scenes.filter((e) => e.use === 'screenshot').sort((a, b) => a.order - b.order);
  for (const extra of shots.slice(MAX_SCREENSHOTS)) {
    problems.push(`entry "${extra.id}": ${shots.length} screenshot entries, at most ${MAX_SCREENSHOTS} are allowed`);
  }
  const videos = list.scenes.filter((e) => e.use === 'video');
  // counted in frames, so that tenths of a second add up exactly
  const seconds = videos.reduce((sum, e) => sum + Math.round((e.seconds ?? 0) * FPS), 0) / FPS;
  if ((requireVideo || videos.length > 0) && seconds < MIN_VIDEO_SECONDS) {
    const named = videos.map((e) => `"${e.id}"`).join(', ') || 'there are none';
    problems.push(`the video entries add up to ${seconds} seconds, at least ${MIN_VIDEO_SECONDS} are needed (${named})`);
  }
  return { ok: problems.length === 0, problems };
}
