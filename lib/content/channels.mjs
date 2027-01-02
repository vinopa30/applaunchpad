// The social channels: a proposal put on the desk, one ask per platform, and after the owner's OK the exact
// values for the browser step. Nothing here signs up, signs in or saves anything on a platform.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { approvedAsk, askState, putAsk } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { CHANNELS, channelLimits, lengthOf, wordingProblems } from './limits.mjs';
import { footage, makePicture } from './media.mjs';
import { contentPaths, fileHash, inStore, isObject, isText, PART, prepare } from './store.mjs';

const SEEN = ['not-found', 'taken', 'ours', 'unclear'];
const SAY = { 'not-found': 'no page found under it (that is not proof that it is free)', ours: 'already the owner\'s', unclear: 'could not be told' };
const askId = (channel) => `content.channel-${channel}`;

function channelProblems(channel, c, profile) {
  const limits = channelLimits(channel);
  const out = [];
  if (!isText(c.handle)) out.push('the handle is missing');
  else {
    const n = c.handle.length;
    if (!new RegExp(limits.handle.pattern).test(c.handle)) out.push(`the handle "${c.handle}" is not allowed (${limits.handle.say})`);
    if (n < limits.handle.min || n > limits.handle.max) out.push(`the handle is ${n} long, ${limits.name} takes ${limits.handle.min} to ${limits.handle.max}`);
  }
  for (const [key, say] of [['displayName', 'display name'], ['bio', 'bio']]) {
    if (!isText(c[key])) out.push(`the ${say} is missing`);
    else if (lengthOf(c[key]) > limits[key].max) out.push(`the ${say} is ${lengthOf(c[key])} long, ${limits.name} takes ${limits[key].max}`);
  }
  // a handle is one word, so a banned word may hide inside it
  for (const word of profile.bannedWords) {
    const plain = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (plain(word) !== '' && plain(c.handle).includes(plain(word))) out.push(`the handle has the banned word "${word}" in it`);
  }
  out.push(...wordingProblems([c.displayName, c.bio].filter(isText).join('\n'), profile));
  if (!SEEN.includes(c.seen)) out.push(`say what the browser showed for the handle: "seen" is one of ${SEEN.join(', ')}`);
  if (c.seen === 'taken') out.push(`the handle "${c.handle}" is taken there; propose another`);
  return out;
}

// proposal: {handle, displayName, link?, banner: {library, at?}, channels: {<channel>: {bio, seen, handle?, displayName?, banner?}}}
export async function propose(appDir, profile, proposal) {
  if (!isObject(proposal) || !isObject(proposal.channels) || Object.keys(proposal.channels).length === 0) throw new Error('the proposal needs its channels');
  const problems = [];
  const all = [];
  for (const [channel, own] of Object.entries(proposal.channels)) {
    if (!CHANNELS.includes(channel)) { problems.push(`unknown channel "${channel}"`); continue; }
    const c = { handle: proposal.handle, displayName: proposal.displayName, banner: proposal.banner, ...own };
    channelProblems(channel, c, profile).forEach((p) => problems.push(`${channel}: ${p}`));
    if (channelLimits(channel).banner && !footage(appDir).some((f) => f.id === c.banner?.library)) problems.push(`${channel}: the library has no "${c.banner?.library}" for the banner (see sl-library find)`);
    all.push([channel, c]);
  }
  if (proposal.link !== undefined && !/^https:\/\/[^\s/]+\S*$/.test(proposal.link)) problems.push('the link must be a https address');
  const icon = path.resolve(appDir, profile.iconPath);
  if (!existsSync(icon)) problems.push(`there is no icon at ${profile.iconPath}`);
  if (problems.length > 0) throw new Error(`the proposal cannot go on the desk:\n- ${problems.join('\n- ')}`);

  prepare(appDir);
  const { channels: folder, proposal: file } = contentPaths(appDir);
  const asks = [];
  const notes = [];
  for (const [channel, c] of all) {
    const limits = channelLimits(channel);
    const picture = path.join(folder, `${channel}-picture.jpg`);
    await makePicture(appDir, { file: icon }, { out: picture, size: limits.picture.size });
    const media = [picture];
    if (limits.banner) {
      const banner = path.join(folder, `${channel}-banner.jpg`);
      const { enlarged } = await makePicture(appDir, c.banner, { out: banner, size: limits.banner.size, maxKB: limits.banner.maxKB });
      if (enlarged) notes.push(`${channel}: the banner is made larger than its source, so it may look soft`);
      media.push(banner);
    }
    const shared = new Set(all.map(([, x]) => x.handle.toLowerCase())).size === 1;
    asks.push(putAsk(appDir, {
      id: askId(channel), part: PART, kind: 'channel', title: `${limits.name} channel: ${c.handle}`,
      facts: [
        { label: 'Handle', value: c.handle }, { label: 'When looked up', value: SAY[c.seen] },
        { label: 'Same handle everywhere', value: shared ? 'yes' : 'no' },
        { label: 'Display name', value: c.displayName }, { label: 'Link', value: proposal.link ?? 'none yet' },
        ...(limits.banner ? [{ label: 'Banner', value: `${limits.banner.size}; ${limits.banner.note}` }] : []),
      ],
      text: c.bio, textLimit: limits.bio.max, media: media.map((m) => inStore(appDir, m)),
      why: 'The text below is the bio. The picture is shown in a circle.',
      ...(['tiktok', 'instagram'].includes(channel) ? { warning: `The owner signs up for ${limits.name}. The routine only fills in the profile afterwards.` } : {}),
      data: { channel, handle: c.handle, displayName: c.displayName, link: proposal.link ?? null, media: await Promise.all(media.map(async (m) => ({ file: inStore(appDir, m), sha256: await fileHash(m) }))) },
    }));
  }
  writeJsonAtomic(file, proposal);
  return { asks: asks.map((a) => a.id), notes };
}

// The approved values of one channel and the brief to follow. Throws without the owner's OK.
export function channelBrief(appDir, profile, channel, briefsDir) {
  const limits = channelLimits(channel);
  const { ask, text, at } = approvedAsk(appDir, askId(channel));
  const { handle, displayName, link, media } = ask.data;
  const wrong = lengthOf(text) > limits.bio.max || !isText(text) ? ['the bio is empty or too long'] : wordingProblems(text, profile);
  if (wrong.length > 0) throw new Error(`the bio cannot be used: ${wrong.join('; ')}`);
  const live = modeFor(profile, 'channels') === 'live';
  return {
    channel, mode: live ? 'live' : 'rehearsal',
    say: live ? 'Follow the brief on the real page. Stop at every sign-up, code, puzzle check or agreement.'
      : 'This is a rehearsal: read the brief and these values, and change nothing on the real site.',
    values: { handle, displayName, bio: text, link, picture: path.join(appDir, 'store', media[0].file), banner: media[1] ? path.join(appDir, 'store', media[1].file) : null, category: 'Video game', approvedAt: at },
    brief: path.join(briefsDir, `channel-${channel}.md`),
  };
}

export function channelsState(appDir, profile) {
  return CHANNELS.map((channel) => {
    const asked = askState(appDir, askId(channel));
    const connected = profile.channels?.[channel] ?? null;
    return { channel, asked: asked ? asked.state ?? (asked.changed ? 'changed' : 'waiting') : 'not proposed', url: connected?.url ?? null, connectedOn: connected?.connectedOn ?? null, scheduler: connected?.schedulerId ?? null };
  });
}
