import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { channelBrief, channelsState, propose } from '../lib/content/channels.mjs';
import { approvedPlan, planProblems, storePlan } from '../lib/content/plan.mjs';
import { editAsk, listAsks, markAsk, readAsk } from '../lib/desk.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { findingId, forArea } from '../lib/research.mjs';
import { contentApp, LIVE, planOf, TODAY } from './fixtures/content/app.mjs';

const PROPOSAL = {
  handle: 'sampleapp', displayName: 'Sample App', link: 'https://example.com/', banner: { library: 'still+night@1200x900+off' },
  channels: Object.fromEntries(['facebook', 'tiktok', 'instagram', 'youtube'].map((c) => [c, { bio: 'A calm gardening game for your phone.', seen: 'not-found' }])),
};
const change = (channel, more) => ({ ...PROPOSAL, channels: { ...PROPOSAL.channels, [channel]: { ...PROPOSAL.channels[channel], ...more } } });
const ids = (dir) => [21, 22, 23, 24].map((n) => findingId(forArea(dir, n)[0]));

test('a proposal is refused for what a platform or the owner does not allow, all at once', async () => {
  const dir = await contentApp();
  const p = loadProfile(dir);
  await assert.rejects(propose(dir, p, change('tiktok', { bio: 'x'.repeat(81), seen: 'taken' })), /81 long[\s\S]*taken/);
  await assert.rejects(propose(dir, p, change('facebook', { handle: 'sample_app' })), /not allowed/);
  await assert.rejects(propose(dir, p, { ...PROPOSAL, handle: 'zorblingfan' }), /banned word/);
  await assert.rejects(propose(dir, p, change('instagram', { bio: 'A garden for kids' })), /for kids/);
  await assert.rejects(propose(dir, p, change('youtube', { seen: undefined })), /what the browser showed/);
  await assert.rejects(propose(dir, p, { ...PROPOSAL, banner: { library: 'nothing' } }), /no "nothing"/);
  assert.deepEqual(listAsks(dir), []);
});

test('a good proposal goes on the desk with pictures of each platform\'s size', async () => {
  const dir = await contentApp();
  const { asks, notes } = await propose(dir, loadProfile(dir), PROPOSAL);
  assert.equal(asks.length, 4);
  assert.match(notes.join(), /youtube: the banner is made larger/);
  const at = (f) => path.join(dir, 'store', 'content', 'channels', f);
  for (const [file, size] of [['facebook-banner.jpg', [851, 315]], ['youtube-banner.jpg', [2560, 1440]], ['tiktok-picture.jpg', [800, 800]]]) {
    const { width, height } = await sharp(at(file)).metadata();
    assert.deepEqual([width, height], size, file);
  }
  assert.ok(statSync(at('facebook-banner.jpg')).size <= 100000);
  const ask = readAsk(dir, 'content.channel-tiktok');
  assert.match(JSON.stringify(ask.facts), /not proof/);
  assert.match(ask.warning, /owner signs up/);
  assert.equal(ask.media.length, 1, 'TikTok has no banner');
});

test('the browser brief gives the approved words only, the owner\'s own edit included', async () => {
  const dir = await contentApp();
  const p = loadProfile(dir);
  await propose(dir, p, PROPOSAL);
  assert.throws(() => channelBrief(dir, p, 'tiktok', '/b'), /not approved/);
  editAsk(dir, 'content.channel-tiktok', 'Grow a calm garden.');
  markAsk(dir, 'content.channel-tiktok', { state: 'ok' });
  const brief = channelBrief(dir, p, 'tiktok', '/b');
  assert.equal(brief.values.bio, 'Grow a calm garden.');
  assert.equal(brief.mode, 'rehearsal');
  assert.match(brief.say, /change nothing/);
  assert.ok(existsSync(brief.values.picture));
  assert.equal(channelBrief(dir, { ...p, ...LIVE }, 'tiktok', '/b').mode, 'live');
  writeFileSync(brief.values.picture, 'other');
  assert.throws(() => channelBrief(dir, p, 'tiktok', '/b'), /changed after/);
  assert.equal(channelsState(dir, p).find((c) => c.channel === 'tiktok').asked, 'changed');
});

test('a plan needs fresh findings of areas 21 to 24, and a calendar that adds up', async () => {
  const dir = await contentApp();
  const p = loadProfile(dir);
  const good = planOf(ids(dir));
  const bad = (plan, today = TODAY) => planProblems(dir, p, plan, today).join('\n');
  assert.equal(bad(good), '');
  assert.match(bad(good, '2027-06-01'), /older than 60 days/);
  assert.match(bad({ ...good, series: good.series.map((s) => ({ ...s, findings: [] })) }), /no finding is behind it/);
  assert.match(bad(planOf(ids(dir).slice(0, 3))), /no series rests on area 24/);
  assert.match(bad({ ...good, perWeek: { ...good.perWeek, tiktok: 4 } }), /owner allows 3[\s\S]*has 3 posts on tiktok/);
  assert.match(bad({ ...good, calendar: good.calendar.slice(1) }), /four weeks/);
  assert.match(bad({ ...good, series: [{ ...good.series[2], channels: ['tiktok'] }] }), /tiktok takes no long/);
});

test('only the plan the owner saw counts as approved', async () => {
  const dir = await contentApp();
  const p = loadProfile(dir);
  const plan = planOf(ids(dir));
  assert.throws(() => approvedPlan(dir), /no content plan/);
  const made = storePlan(dir, p, plan, { today: TODAY });
  assert.match(readFileSync(made.text, 'utf8'), /From seed to harvest[\s\S]*https:\/\/example.com\/post[\s\S]*Week 4/);
  assert.throws(() => approvedPlan(dir), /not approved/);
  markAsk(dir, made.ask, { state: 'ok' });
  assert.deepEqual(approvedPlan(dir), plan);
  writeFileSync(made.plan, JSON.stringify({ ...plan, notes: 'more' }));
  assert.throws(() => approvedPlan(dir), /changed after it went on the desk/);
});
