// What each platform takes, from limits.json, and the checks of a post's words and file against it.
import { readFileSync, statSync } from 'node:fs';
import sharp from 'sharp';
import { addDays } from '../stats.mjs';
import { captionProblems } from '../shotlist.mjs';
import { entry } from '../specs.mjs';
import { checkField } from '../validate-text.mjs';
import { checkVideo } from '../validate-video.mjs';

const DATA = JSON.parse(readFileSync(new URL('./limits.json', import.meta.url), 'utf8'));
const STALE_DAYS = 60;

export const CHANNELS = Object.freeze(Object.keys(DATA.channels));
export const FORMS = Object.freeze(['short', 'long', 'picture', 'text']);

export function channelLimits(channel) {
  if (!CHANNELS.includes(channel)) throw new Error(`unknown channel "${channel}" (use one of ${CHANNELS.join(', ')})`);
  return structuredClone(DATA.channels[channel]);
}

// The one surface a form has on a channel, or null: a long video goes to YouTube only.
export function surfaceOf(form, channel) {
  const found = Object.entries(DATA.surfaces).find(([, s]) => s.form === form && s.channel === channel);
  return found ? { id: found[0], ...structuredClone(found[1]) } : null;
}

export const surfaceById = (id) => ({ id, ...structuredClone(DATA.surfaces[id]) });

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
export const lengthOf = (text, unit = 'characters') => (unit === 'utf16' ? text.length : [...segmenter.segment(text)].length);

// Banned words and "for kids" wording by the rules of the store text, as both stores' audience answers
// must allow it; and no price the owner has not decided.
export function wordingProblems(text, profile) {
  const found = ['apple', 'play'].flatMap((store) => checkField(store, store === 'apple' ? 'description' : 'fullDescription', text, profile).problems)
    .filter((p) => /^it (uses the banned word|says) "/.test(p));
  if (!profile.price.decidedOn && captionProblems(text).some((p) => p.includes('states a price'))) {
    found.push('it states a price, and the owner has not decided one');
  }
  return [...new Set(found)];
}

export const hashtag = (tag) => `#${tag}`;
const TAG = /^[\p{L}\p{N}_]+$/u;
const hashtagsIn = (text) => text.match(/(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu) ?? [];

// YouTube's own way of counting a tag list: commas between, quotes round a tag with a space in it.
const tagListLength = (tags) => tags.reduce((sum, t) => sum + t.length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, tags.length - 1);

// The words as they go out: where a surface has no tag list of its own, tags are hashtags under the text.
export function finalText(surface, { text = '', tags = [] }) {
  return surface.tagList || tags.length === 0 ? text : [text, tags.map(hashtag).join(' ')].filter(Boolean).join('\n\n');
}

// What is wrong with the final words of a post for one surface. Platform limits only.
export function limitProblems(surface, { text = '', title, tags = [] }) {
  const out = [];
  const count = lengthOf(text, surface.text.unit);
  if (count > surface.text.max) out.push(`the text is ${count} long, ${surface.id} takes ${surface.text.max}`);
  // YouTube refuses these, and the scheduler reads text as HTML
  if (/[<>]/.test(`${text}${title ?? ''}`)) out.push('the text or title has a "<" or ">" in it');
  const hashtags = hashtagsIn(text).length;
  if (surface.hashtags && hashtags > surface.hashtags.max) out.push(`it has ${hashtags} hashtags, ${surface.id} takes ${surface.hashtags.max}`);
  const mentions = (text.match(/(?<![\p{L}\p{N}_])@[\p{L}\p{N}_.]+/gu) ?? []).length;
  if (surface.mentions && mentions > surface.mentions.max) out.push(`it mentions ${mentions} accounts, ${surface.id} takes ${surface.mentions.max}`);
  if (surface.title) {
    const n = lengthOf((title ?? '').trim());
    if (n < surface.title.min || n > surface.title.max) out.push(`the title is ${n} long, ${surface.id} takes ${surface.title.min} to ${surface.title.max}`);
  } else if (title !== undefined) out.push(`${surface.id} has no title`);
  if (surface.tagList) {
    if (tagListLength(tags) > surface.tagList.max) out.push(`the tags are ${tagListLength(tags)} long together, ${surface.id} takes ${surface.tagList.max}`);
    for (const t of tags) if (t.length < 2 || t.length > surface.tagList.each || /[<>,"]/.test(t)) out.push(`the tag "${t}" would be dropped`);
  } else for (const t of tags) if (!TAG.test(t)) out.push(`the tag "${t}" cannot be a hashtag (letters, digits and _ only, no #)`);
  if (new Set(tags.map((t) => t.toLowerCase())).size !== tags.length) out.push('a tag is there twice');
  if (surface.form === 'text' && text.trim() === '') out.push('a text post needs its text');
  return out;
}

// Our own cuts use the encoding of the house; the size, length and weight are the platform's.
const presetFor = (surface) => {
  const { maxMB, maxFps, seconds, size } = surface;
  const { minVideoMbps, maxVideoMbps, maxLevel, ...house } = entry('house-encoding');
  return { ours: true, size, minSeconds: seconds.min, maxSeconds: seconds.max, encoding: { ...house, maxFps: Math.min(maxFps, house.maxFps), maxMB } };
};

// {ok, problems, measured} of a finished file for one surface.
export async function checkFile(surface, file) {
  if (surface.form === 'text') return { ok: true, problems: [], measured: null };
  if (surface.form !== 'picture') {
    const { ok, problems, measured } = checkVideo(file, presetFor(surface));
    if (measured && surface.minFps && measured.fps < surface.minFps) problems.push(`it runs at ${measured.fps} frames a second, at least ${surface.minFps} are asked for`);
    return { ok: ok && problems.length === 0, problems, measured };
  }
  try {
    const { width, height, format } = await sharp(file).metadata();
    const fileMB = statSync(file).size / 1e6;
    const { maxSide, minSide, maxMB } = surface.picture;
    const problems = [];
    if (Math.max(width, height) > maxSide) problems.push(`the picture is ${width}x${height}, at most ${maxSide} on a side`);
    if (Math.min(width, height) < minSide) problems.push(`the picture is ${width}x${height}, at least ${minSide} on a side`);
    if (fileMB > maxMB) problems.push(`the picture is ${fileMB.toFixed(1)} MB, the limit is ${maxMB}`);
    return { ok: problems.length === 0, problems, measured: { size: `${width}x${height}`, format, fileMB } };
  } catch (err) {
    return { ok: false, problems: [`the picture cannot be read (${err.message})`], measured: null };
  }
}

// What has to be read again: {stale: [...], unconfirmed: [...]}.
export function limitsAge(today) {
  const all = [...Object.entries(DATA.surfaces), ...Object.entries(DATA.channels)];
  return {
    stale: all.filter(([, e]) => addDays(e.checkedOn, STALE_DAYS) < today).map(([id]) => id),
    unconfirmed: all.flatMap(([id, e]) => Object.entries(e)
      .filter(([k, v]) => v?.confirmed === false || v?.maxConfirmed === false || (k === 'maxMBConfirmed' && v === false)).map(([k]) => `${id}.${k.replace('Confirmed', '')}`)),
  };
}
