// What testers said, one line each in store/release/feedback.jsonl: {source, text, date, version}. No names
// and no addresses are kept.
import path from 'node:path';
import { canonical } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { partDir } from '../paths.mjs';
import { appendJsonl, readJsonl } from '../run-record.mjs';
import { isDate } from '../schema.mjs';
import { relative } from './round.mjs';
import { appleAppId, appleList, withStore } from './stores.mjs';

const LONGEST = 10000;
const clean = (text) => text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[address]').trim().slice(0, LONGEST);

function check(item, i) {
  const wrong = (what) => { throw new Error(`feedback ${i + 1}: ${what}`); };
  if (typeof item?.source !== 'string' || item.source.trim() === '') wrong('source is missing');
  if (typeof item.text !== 'string' || item.text.trim() === '') wrong('text is missing');
  if (!isDate(String(item.date ?? '').slice(0, 10))) wrong('date must be YYYY-MM-DD');
  // what else came with it may be about the person, so it is not taken over
  return { source: item.source.trim(), text: clean(item.text), date: item.date.slice(0, 10), version: item.version ? String(item.version) : null };
}

export function addFeedback(appDir, items) {
  if (!Array.isArray(items)) throw new Error('feedback is a list of {source, text, date, version?}');
  const fresh = items.map(check);
  const file = path.join(partDir(appDir, 'release'), 'feedback.jsonl');
  const known = new Set(readJsonl(file).entries.map(canonical));
  let added = 0;
  for (const item of fresh) {
    if (known.has(canonical(item))) continue;
    known.add(canonical(item));
    appendJsonl(file, item);
    added += 1;
  }
  return { added, already: fresh.length - added, file: relative(appDir, file) };
}

// TestFlight's own feedback. Google Play gives testers' private feedback only in Play Console, so that is
// handed in by file.
// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-betafeedbackscreenshotsubmissions
// https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-betafeedbackcrashsubmissions
export async function readTestflight(appDir, profile, round, tools = {}) {
  // recorded answers are not what a tester said, and the Care part must be able to tell
  const suffix = modeFor(profile, 'release') === 'live' ? '' : '-rehearsal';
  const items = await withStore(appDir, profile, 'apple', 'release', async (remote) => {
    const app = await appleAppId(remote, profile);
    const out = [];
    for (const [kind, source] of [['betaFeedbackScreenshotSubmissions', 'testflight'], ['betaFeedbackCrashSubmissions', 'testflight-crash']]) {
      // only the fields that are kept: the rest names the tester
      const wanted = new URLSearchParams({ [`fields[${kind}]`]: 'createdDate,comment,build', 'fields[builds]': 'version', include: 'build', limit: '200' });
      const { data, included } = await appleList(remote, `/v1/apps/${app}/${kind}?${wanted}`);
      for (const { attributes = {}, relationships } of data) {
        if (!attributes.comment?.trim() || !attributes.createdDate) continue;
        const build = included.find((i) => i.type === 'builds' && i.id === relationships?.build?.data?.id)?.attributes?.version ?? null;
        out.push({ source: `${source}${suffix}`, text: attributes.comment, date: attributes.createdDate, version: build === null ? null : build === round?.data.builds?.apple ? round.data.version : `build ${build}` });
      }
    }
    return out;
  }, tools);
  return addFeedback(appDir, items);
}
