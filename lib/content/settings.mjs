// The profile blocks of this part: channels and posting. Both are the owner's, so a gap is said, not filled.
import { loadProfile, saveProfile } from '../profile.mjs';
import { isDate } from '../schema.mjs';
import { CHANNELS, channelLimits } from './limits.mjs';
import { checkZone } from './time.mjs';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const KNOWN = ['timezone', 'perWeek', 'times', 'pullHours', 'unmarkedIsOk', 'madeForKids', 'decidedOn'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function postingProblems(p) {
  if (!isObject(p)) return ['the owner has not decided when to post (the time zone, how often a week, at what times)'];
  const out = Object.keys(p).filter((k) => !KNOWN.includes(k)).map((k) => `posting.${k} is not known`);
  try {
    checkZone(p.timezone);
  } catch (err) {
    out.push(err.message);
  }
  if (!isObject(p.perWeek) || Object.keys(p.perWeek).length === 0) out.push('posting.perWeek must say how many posts a week each channel gets');
  for (const [channel, n] of Object.entries(isObject(p.perWeek) ? p.perWeek : {})) {
    if (!CHANNELS.includes(channel)) out.push(`posting.perWeek: unknown channel "${channel}"`);
    else if (!Number.isInteger(n) || n < 0 || n > 35) out.push(`posting.perWeek.${channel} must be a whole number from 0 to 35`);
    else if (n > 0) {
      const times = p.times?.[channel];
      if (!Array.isArray(times) || times.length === 0 || !times.every((t) => TIME.test(t)) || new Set(times).size !== times.length) out.push(`posting.times.${channel} must be a list of different times written HH:MM`);
      else if (times.length * 7 < n) out.push(`posting.times.${channel}: ${n} posts a week need at least ${Math.ceil(n / 7)} times a day`);
    }
  }
  for (const channel of Object.keys(isObject(p.times) ? p.times : {})) if (!CHANNELS.includes(channel)) out.push(`posting.times: unknown channel "${channel}"`);
  if (p.pullHours !== undefined && !(Number.isInteger(p.pullHours) && p.pullHours >= 1)) out.push('posting.pullHours must be a whole number of hours, at least 1');
  for (const k of ['unmarkedIsOk', 'madeForKids']) if (p[k] !== undefined && typeof p[k] !== 'boolean') out.push(`posting.${k} must be true or false`);
  return out;
}

// The checked posting block with its defaults. Throws in plain words.
export function postingOf(profile) {
  const problems = postingProblems(profile.posting);
  if (problems.length > 0) throw new Error(`posting is not ready: ${problems.join('; ')}`);
  return { ...profile.posting, pullHours: profile.posting.pullHours ?? 24, unmarkedIsOk: profile.posting.unmarkedIsOk === true };
}

const checkDay = (on, today) => {
  if (!isDate(String(on))) throw new Error('give the day it was said or done: --on YYYY-MM-DD');
  if (on > today) throw new Error(`${on} is in the future`);
};

// What the owner said about posting. The switch that lets unmarked posts out is the owner's own, by hand.
export function recordPosting(appDir, value, { on, today }) {
  checkDay(on, today);
  if (!isObject(value)) throw new Error('the posting settings must be an object');
  if ('unmarkedIsOk' in value) throw new Error('unmarkedIsOk lets posts out that nobody approved: the owner sets it in store/profile.json himself or herself');
  const profile = loadProfile(appDir);
  const posting = { ...profile.posting, ...value, decidedOn: on };
  const problems = postingProblems(posting);
  if (problems.length > 0) throw new Error(problems.join('; '));
  return saveProfile(appDir, { ...profile, posting }).posting;
}

// The handle in a channel's address, or null where the address holds none (a Page known by its number).
export function handleIn(channel, url) {
  const limits = channelLimits(channel);
  let at;
  try {
    at = new URL(url);
  } catch {
    throw new Error(`not a web address: ${url}`);
  }
  if (at.protocol !== 'https:' || !limits.hosts.includes(at.hostname) || at.username || at.port) throw new Error(`${url} is not an https address on ${limits.hosts[0]}`);
  const [first = ''] = at.pathname.split('/').filter(Boolean);
  if (first === '') throw new Error(`${url} is the front page, not a channel`);
  if (channel === 'tiktok' || channel === 'youtube') {
    if (first.startsWith('@')) return decodeURIComponent(first.slice(1));
    if (channel === 'youtube' && first === 'channel') return null;
    throw new Error(`${url} does not name a channel (expected /@handle)`);
  }
  return ['profile.php', 'people', 'pages', 'p'].includes(first) ? null : first;
}

export function recordChannel(appDir, channel, { url, on, schedulerId, standalone, today }) {
  checkDay(on, today);
  const handle = handleIn(channel, url);
  if (schedulerId !== undefined && !/^[\w-]{1,100}$/.test(schedulerId)) throw new Error('that is not a scheduler channel id');
  if (standalone && channel !== 'instagram') throw new Error('only an Instagram account can be standalone');
  const profile = loadProfile(appDir);
  const before = profile.channels?.[channel];
  const id = schedulerId ?? (before?.url === url ? before.schedulerId : undefined);
  const other = CHANNELS.find((c) => c !== channel && id !== undefined && profile.channels?.[c]?.schedulerId === id);
  if (other) throw new Error(`the scheduler id ${id} is already the one of ${other}`);
  const channels = {
    ...profile.channels, ...(profile.channels?.handle || !handle ? {} : { handle }),
    [channel]: { url, connectedOn: on, ...(id ? { schedulerId: id } : {}), ...(standalone ? { standalone: true } : {}) },
  };
  saveProfile(appDir, { ...profile, channels });
  return { channel, ...channels[channel], handle };
}

// true, false, or null where only the owner can say. YouTube asks whether children are the main audience;
// an app for both children and adults does not answer that, so it is never worked out from a mix.
export function madeForKids(profile) {
  const { appleKids, playTargetAges, decidedOn } = profile.audience;
  if (!decidedOn) return null;
  const said = profile.posting?.madeForKids;
  const young = (playTargetAges ?? []).map((band) => {
    const ages = (band.match(/\d+/g) ?? []).map(Number);
    return ages.length > 0 && (/under|younger/i.test(band) ? ages[0] <= 13 : ages[0] < 13);
  });
  const all = appleKids === true || (young.length > 0 && young.every(Boolean));
  if (all) return said === false ? null : true;
  if (typeof said === 'boolean') return said;
  if (young.length === 0) return null;
  return young.some(Boolean) ? null : false;
}
