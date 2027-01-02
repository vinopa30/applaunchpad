// A product page optimization test through the App Store Connect API. Each step is done once and remembered,
// so a run that was cut off goes on where it stopped and never makes a second test.
//   https://developer.apple.com/documentation/appstoreconnectapi/app-store-version-experiments
//   https://developer.apple.com/documentation/appstoreconnectapi/placing-assets-on-your-app-store-surfaces
//   https://developer.apple.com/documentation/appstoreconnectapi/uploading-and-managing-image-assets
//   https://developer.apple.com/documentation/appstoreconnectapi/discovering-asset-specifications
// The older screenshot sets are deprecated in favour of the asset library, which is what this uses.
// UNCONFIRMED: no page shows these calls used together for a test; each one is documented by itself.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileInStore, sha256 } from '../desk.mjs';
import { withKey } from '../keys.mjs';
import { NothingHappened, once, onceState } from '../once.mjs';
import { appPaths } from '../paths.mjs';
import { makeRemote, RemoteError } from '../remote.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { appleToken } from '../store-auth.mjs';
import { fileIn } from './book.mjs';

const HOST = 'api.appstoreconnect.apple.com';
const API = `https://${HOST}`;
// not finished: Apple allows one test at a time
const OVER = ['STOPPED', 'COMPLETED'];
const OPEN = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'ACCEPTED', 'APPROVED'];

// Answers for a rehearsal without recordings: made-up ids, and everything accepted.
function pretend() {
  const sent = [];
  let n = 0;
  return {
    sent,
    async get(url) {
      const { pathname } = new URL(url);
      if (pathname.endsWith('/assetLibrary')) return { body: { data: { id: 'rehearsal-library' } } };
      if (pathname === '/v1/apps') return { body: { data: [{ id: 'rehearsal-app' }] } };
      if (/^\/v2\/appStoreVersionExperiments\//.test(pathname)) return { body: { data: { attributes: { state: 'ACCEPTED', reviewRequired: true } } } };
      if (pathname.startsWith('/v1/appAssetLibraryImages/')) return { body: { data: { attributes: { state: 'AWAITING_UPLOAD', uploadOperations: [] } } } };
      if (pathname.endsWith('/items')) return { body: { data: [{}] } };
      return { body: { data: [] } };
    },
    async send(method, url, body) {
      sent.push({ method, url, body });
      n += 1;
      return { body: { data: { id: `rehearsal-${n}` } } };
    },
  };
}

// Runs fn with a connection. A live one is signed in with the owner's key for this call only.
async function connected(appDir, profile, { live, net }, fn) {
  if (net.apple) return fn(net.apple);
  if (live) {
    return withKey(profile.keychain.appleKey, (keyFile) => fn(makeRemote({
      mode: 'real', hosts: [HOST], profile, what: 'tests', headers: { authorization: `Bearer ${appleToken(readFileSync(keyFile, 'utf8'))}` },
    })));
  }
  const recorded = path.join(appPaths(appDir).store, 'fixture-tests.json');
  return fn(existsSync(recorded) ? makeRemote({ mode: 'recorded', hosts: [HOST], recorded, profile, what: 'tests' }) : pretend());
}

// A refusal by Apple means nothing was made, so that step may be tried again.
async function certain(act) {
  try {
    return await act();
  } catch (err) {
    if (err instanceof RemoteError && (err.sent === false || (err.status >= 400 && err.status < 500 && err.status !== 408))) {
      const detail = err.body?.errors?.map((e) => e.detail ?? e.title).join('; ');
      throw new NothingHappened(`${err.message}${detail ? `: ${detail}` : ''}`);
    }
    throw err;
  }
}

// Inside a step: reading makes nothing, so a failed read leaves the step free to be tried again.
async function reading(get) {
  try {
    return await get();
  } catch (err) {
    throw new NothingHappened(err.message);
  }
}

const ref = (type, id) => ({ data: { type, id } });
const thing = (type, attributes, relationships) => ({ data: { type, ...(attributes ? { attributes } : {}), ...(relationships ? { relationships } : {}) } });

// The placement group for a picture of this size, from Apple's own list. Never typed in here: Apple adds
// device families without notice.
function groupOf(catalogue, size, slot) {
  const [width, height] = size.split('x').map(Number);
  const a = catalogue.data?.[0]?.attributes ?? catalogue.data?.attributes;
  if (!a) return `to be looked up for ${slot} (${size})`; // only a rehearsal has no catalogue
  const specs = a.imageSpecs.filter(({ dimensions: d }) => d.minWidth <= width && width <= d.maxWidth && d.minHeight <= height && height <= d.maxHeight).map((s) => s.specId);
  const allowed = a.features.find((f) => f.featureId === 'PRODUCT_PAGE_OPTIMIZATIONS')?.placementPolicies
    .find((p) => p.placementType === 'APP_SCREENSHOT')?.groupLimits.flatMap((g) => g.groupIds) ?? [];
  const groups = (a.placementTypes.find((t) => t.placementTypeId === 'APP_SCREENSHOT')?.specMappings ?? [])
    .filter((m) => allowed.includes(m.placementGroupId) && m.specs.some((s) => specs.includes(s))).map((m) => m.placementGroupId);
  if (groups.length === 1) return groups[0];
  // some sizes fit more than one family: the one this slot is made for
  const wanted = { 'apple-shot-iphone-large': 'IPHONE_DYNAMIC_ISLAND_LARGE_DISPLAY', 'apple-shot-iphone-medium': 'IPHONE_DYNAMIC_ISLAND_MEDIUM_DISPLAY', 'apple-shot-ipad-13': 'IPAD_13_DISPLAY' }[slot];
  const exact = a.placementProfileGroups.filter((g) => groups.includes(g.placementProfileGroupId) && g.displayClassId === wanted);
  if (exact.length === 1) return exact[0].placementProfileGroupId;
  throw new NothingHappened(`Apple's list has ${groups.length === 0 ? 'no place' : 'more than one place'} for a ${size} screenshot in a test`);
}

// Sending the same bytes to the same place twice changes nothing, and Apple's own state says whether it is
// done, so this needs no remembering.
async function upload(api, { live, net, profile }, imageId, bytes) {
  const { body } = await api.get(`${API}/v1/appAssetLibraryImages/${imageId}`);
  const { state, uploadOperations = [] } = body.data.attributes;
  if (state !== 'AWAITING_UPLOAD') return;
  for (const op of (live || net.upload) ? uploadOperations ?? [] : []) {
    const url = new URL(op.url);
    if (!url.hostname.endsWith('.apple.com')) throw new Error(`Apple named an upload address that is not Apple's: ${url.hostname}`);
    const headers = Object.fromEntries((op.requestHeaders ?? []).map((h) => [h.name, h.value]));
    // a connection of its own: the sign-in must not go to the upload address
    const to = net.upload ?? makeRemote({ mode: 'real', hosts: [url.hostname], profile, what: 'tests' });
    await to.send(op.method, op.url, bytes.subarray(op.offset, op.offset + op.length), { headers });
  }
  await api.send('PATCH', `${API}/v1/appAssetLibraryImages/${imageId}`, { data: { type: 'appAssetLibraryImages', id: imageId, attributes: { uploaded: true } } });
}

// Goes on with the test as far as it can. Returns {state, say, started?, wouldSend?}.
export async function advance(appDir, profile, round, { live, net }) {
  const { id, data: { spec, title } } = round;
  return connected(appDir, profile, { live, net }, async (api) => {
    const step = async (name, act) => (await once(appDir, `tests.${id}.${name}`, () => certain(act))).result;
    const make = (name, url, body) => step(name, async () => (await api.send('POST', `${API}${url}`, body)).body.data.id);
    const keep = () => {
      if (live) return {};
      const file = fileIn(appDir, id, 'start.would-send.json');
      // a resumed rehearsal only sends the rest; the first file has it all
      if (api.sent.length > 0) writeJsonAtomic(file, { rehearsal: true, requests: api.sent });
      return { wouldSend: file };
    };

    const appId = profile.ids.ascAppId ?? (await api.get(`${API}/v1/apps?filter[bundleId]=${encodeURIComponent(profile.ids.bundleId)}`)).body.data[0]?.id;
    if (!appId) throw new Error('App Store Connect has no app with this bundle id');
    const experiment = await step('experiment', async () => {
      const { body } = await reading(() => api.get(`${API}/v1/apps/${appId}/appStoreVersionExperimentsV2?filter[state]=${OPEN.join(',')}`));
      if (body.data.length > 0) throw new NothingHappened(`there is a test in App Store Connect already ("${body.data[0].attributes?.name}"); Apple allows one at a time`);
      return (await api.send('POST', `${API}/v2/appStoreVersionExperiments`, thing('appStoreVersionExperiments', { name: title, platform: 'IOS', trafficProportion: spec.shown }, { app: ref('apps', appId) }))).body.data.id;
    });

    const shots = spec.element === 'screenshots';
    const library = shots ? (await api.get(`${API}/v1/apps/${appId}/assetLibrary`)).body.data.id : null;
    const catalogue = shots ? (await api.get(`${API}/v1/appAssetLibraryRefData`)).body : null;
    for (const [v, variant] of spec.variants.entries()) {
      const treatment = await make(`treatment.${v}`, '/v1/appStoreVersionExperimentTreatments', thing('appStoreVersionExperimentTreatments',
        { name: variant.name, ...(variant.iconName ? { appIconName: variant.iconName } : {}) }, { appStoreVersionExperimentV2: ref('appStoreVersionExperiments', experiment) }));
      for (const locale of spec.locales) {
        const place = await make(`treatment.${v}.${locale}`, '/v1/appStoreVersionExperimentTreatmentLocalizations', thing('appStoreVersionExperimentTreatmentLocalizations',
          { locale }, { appStoreVersionExperimentTreatment: ref('appStoreVersionExperimentTreatments', treatment) }));
        if (!shots) continue;
        const groups = new Map();
        for (const [n, { file, size, slot }] of variant.pictures.entries()) {
          const bytes = readFileSync(fileInStore(appDir, file));
          // the same picture is uploaded once, for every language and variant
          const image = await make(`image.${sha256(bytes)}`, '/v1/appAssetLibraryImages', thing('appAssetLibraryImages',
            { fileName: path.basename(file), fileSize: bytes.length, category: 'APP_SCREENSHOTS_AND_PREVIEWS', referenceName: `${title}: ${variant.name} ${n + 1}` }, { assetLibrary: ref('appAssetLibraries', library) }));
          await upload(api, { live, net, profile }, image, bytes);
          const group = groupOf(catalogue, size, slot);
          const placement = await make(`place.${v}.${locale}.${n}`, '/v1/appAssetLibraryPlacements', thing('appAssetLibraryPlacements',
            { placementType: 'APP_SCREENSHOT', placementGroup: group }, { image: ref('appAssetLibraryImages', image), appStoreVersionExperimentTreatmentLocalization: ref('appStoreVersionExperimentTreatmentLocalizations', place) }));
          groups.set(group, [...(groups.get(group) ?? []), placement]);
        }
        for (const [group, placements] of groups) {
          if (placements.length < 2) continue;
          await make(`order.${v}.${locale}.${group}`, '/v1/appAssetLibraryPlacementOrderingRequests', thing('appAssetLibraryPlacementOrderingRequests', { placementGroup: group }, {
            orderedPlacements: { data: placements.map((p) => ({ type: 'appAssetLibraryPlacements', id: p })) },
            appStoreVersionExperimentTreatmentLocalization: ref('appStoreVersionExperimentTreatmentLocalizations', place),
          }));
        }
      }
    }

    const at = async () => (await api.get(`${API}/v2/appStoreVersionExperiments/${experiment}`)).body.data.attributes;
    let now = await at();
    if (now.reviewRequired !== false) {
      const submission = await step('review', async () => {
        const { body } = await reading(() => api.get(`${API}/v1/apps/${appId}/reviewSubmissions?filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`));
        // sending that one would send whatever else the owner has put in it
        if (body.data.length > 0) throw new NothingHappened('App Store Connect holds a submission that is not sent yet. It may hold other things, so the owner sends or empties it first');
        return (await api.send('POST', `${API}/v1/reviewSubmissions`, thing('reviewSubmissions', { platform: 'IOS' }, { app: ref('apps', appId) }))).body.data.id;
      });
      await make('review.item', '/v1/reviewSubmissionItems', thing('reviewSubmissionItems', null, { reviewSubmission: ref('reviewSubmissions', submission), appStoreVersionExperimentV2: ref('appStoreVersionExperiments', experiment) }));
      await step('review.send', async () => {
        const { body } = await reading(() => api.get(`${API}/v1/reviewSubmissions/${submission}/items`));
        if (body.data.length !== 1) throw new NothingHappened('the submission holds more than this test, so it was not sent; the owner looks at it in App Store Connect');
        await api.send('PATCH', `${API}/v1/reviewSubmissions/${submission}`, { data: { type: 'reviewSubmissions', id: submission, attributes: { submitted: true } } });
        return null;
      });
      now = await at();
    }
    if (now.state === 'REJECTED') return { state: now.state, say: 'Apple did not accept the pictures. Read why in App Store Connect; then end this test and plan a new one', ...keep() };
    // UNCONFIRMED: the page lists the states without saying which one allows the start
    const ready = ['ACCEPTED', 'APPROVED'].includes(now.state) || now.reviewRequired === false;
    if (!ready) return { state: now.state, say: `sent to Apple, which has to accept the pictures first (${now.state}). The daily check starts it after that`, ...keep() };
    await step('start', async () => {
      await api.send('PATCH', `${API}/v2/appStoreVersionExperiments/${experiment}`, { data: { type: 'appStoreVersionExperiments', id: experiment, attributes: { started: true } } });
      return null;
    });
    return { state: 'started', started: true, say: live ? 'the test is running on the App Store' : 'rehearsed: nothing was sent', ...keep() };
  });
}

// The id of the test at Apple, without making one.
function known(appDir, round) {
  const found = onceState(appDir, `tests.${round.id}.experiment`);
  if (found && found.state !== 'done') throw new Error('whether the test was made at Apple is not known; look in App Store Connect');
  return found?.result ?? null;
}

export async function experimentState(appDir, profile, round, { live, net }) {
  const experiment = known(appDir, round);
  if (!experiment) return null;
  if (!live) return 'rehearsal';
  return connected(appDir, profile, { live, net }, async (api) => (await api.get(`${API}/v2/appStoreVersionExperiments/${experiment}`)).body.data.attributes.state);
}

// Everyone sees the original page again. Saying "stop" twice does no harm, so this is not held to one try.
// UNCONFIRMED: that "started: false" is how a running test is stopped; the page only says it updates the
// started state. So the state is read back.
export async function stopExperiment(appDir, profile, round, { live, net }) {
  const experiment = known(appDir, round);
  // a start whose answer was lost may be running
  if (!experiment || !onceState(appDir, `tests.${round.id}.start`)) return { say: 'it never started. What was prepared is still in App Store Connect, where the owner can delete it' };
  return connected(appDir, profile, { live, net }, async (api) => {
    const at = async () => (await api.get(`${API}/v2/appStoreVersionExperiments/${experiment}`)).body.data.attributes.state;
    // Apple ends a test by itself after 90 days, and the owner can in the console
    if (live) {
      const before = await at();
      if (OVER.includes(before)) return { atApple: before };
    }
    await api.send('PATCH', `${API}/v2/appStoreVersionExperiments/${experiment}`, { data: { type: 'appStoreVersionExperiments', id: experiment, attributes: { started: false } } });
    if (!live) return { wouldSend: api.sent };
    const state = await at();
    if (!OVER.includes(state)) throw new Error(`Apple still says "${state}": the owner stops it in App Store Connect`);
    return { atApple: state };
  });
}
