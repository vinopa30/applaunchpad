// Puts a built version on the desk, on a private preview address, and, once the owner approved exactly those
// files, on the site's own address.
// https://vercel.com/docs/rest-api: POST /v2/files, POST /v13/deployments, GET /v13/deployments/{id},
//   GET /v9/projects/{name}, POST /v11/projects, POST /v10/projects/{id}/domains, GET /v6/domains/{domain}/config
import path from 'node:path';
import { approvedAsk, putAsk } from '../desk.mjs';
import { NothingHappened, once, onceState } from '../once.mjs';
import { partDir } from '../paths.mjs';
import { loadProfile, recordOwnerSaid } from '../profile.mjs';
import { listRounds, roundDir, setRound } from '../rounds.mjs';
import { appendJsonl, readJsonl, writeJsonAtomic } from '../run-record.mjs';
import { LEGAL_NOTE, currentBuild, siteRound } from './build.mjs';
import { passedCheck } from './check.mjs';
import { contactOf, siteHome } from './facts.mjs';
import { API, orNull, sendOnce, withVercel, wouldSend } from './vercel.mjs';

const linksOf = (base) => ({ privacy: `${base}/privacy`, support: `${base}/support`, marketing: `${base}/` });
export const askId = (roundId) => `site.version-${roundId}`;
const versionsFile = (appDir) => path.join(partDir(appDir, 'site'), 'versions.jsonl');
export const versions = (appDir) => readJsonl(versionsFile(appDir)).entries;

export function askVersion(appDir, { id, what, why } = {}) {
  const round = siteRound(appDir, id);
  const check = passedCheck(appDir, round);
  const profile = loadProfile(appDir);
  const { base, domain } = siteHome(profile);
  if (round.data.base !== base) throw new Error(`this was built for ${round.data.base}, and the site's address is now ${base}; build and check again`);
  const changed = what ?? round.data.what ?? (versions(appDir).length === 0 ? 'The first version of the site' : null);
  if (!changed) throw new Error('say what changed since the last version (--what "<text>"): the owner and the learnings need it');
  const links = linksOf(base);
  const ask = putAsk(appDir, {
    id: askId(round.id), part: 'site', kind: 'version', title: `Put this version of the site on ${base.slice(8)}`,
    facts: [
      { label: 'What changed', value: changed },
      { label: 'Address', value: domain ? base : `${base} (no domain yet)` },
      { label: 'Data the app collects', value: profile.collects.length === 0 ? 'Nothing, as the profile says' : profile.collects.join(', ') },
      { label: 'Contact shown', value: contactOf(profile) },
      { label: 'After it is live', value: `The profile's privacy, support and marketing links become ${Object.values(links).join(', ')}` },
      ...(round.data.previewUrl ? [{ label: 'Private preview (sign in to Vercel)', value: round.data.previewUrl }] : []),
      { label: 'Files', value: check.hash.slice(0, 12) },
    ],
    media: check.pictures,
    warning: LEGAL_NOTE,
    ...(why ? { why } : {}),
    data: { round: round.id, hash: check.hash, base, links },
  });
  if (round.phase !== 'live') setRound(appDir, 'site', round.id, { phase: 'asked', data: { what: changed } });
  return ask;
}

// Only a project this tool made, or one the owner named: another project of the same name is another site.
async function ensureProject(appDir, { remote, url, live }, profile, project) {
  if (live && profile.site?.projectId) return profile.site.projectId;
  const create = async () => {
    const { body } = await remote.send('POST', url('/v11/projects'), {
      name: project, framework: null, enablePreviewFeedback: false,
      // previews open only for people signed in to the team; the site's own address is open to everyone
      ssoProtection: { deploymentType: 'prod_deployment_urls_and_all_previews' },
    });
    return { id: body.id };
  };
  if (!live) return (await create()).id;
  const key = `site.project.${project}`;
  const known = onceState(appDir, key);
  if (known?.state === 'done') return known.result.id;
  if (!known && await orNull(() => remote.get(url(`/v9/projects/${project}`)))) {
    throw new Error(`the Vercel team already has a project "${project}" that this tool did not make. If it is for this app, the owner puts its id in site.projectId; if not, another name in site.project`);
  }
  const { result } = await once(appDir, key, () => sendOnce(create));
  return result.id;
}

// Joins the domain to the project before the version goes up, so that the version lands on it.
async function ensureDomain({ remote, url }, projectId, domain) {
  const at = `/v10/projects/${projectId}/domains`;
  const there = await orNull(() => remote.get(url(`/v9/projects/${projectId}/domains/${domain}`)))
    ?? (await remote.send('POST', url(at), { name: domain })).body;
  return there.verified === true ? [] : (there.verification ?? []).map((v) => `${v.type} record at ${v.domain}: ${v.value}`);
}

const ENDED_BADLY = ['ERROR', 'CANCELED', 'BLOCKED'];

async function waitFor({ remote, url }, id, { production, sleep, tries }) {
  for (let i = 0; i < tries; i++) {
    const { body } = await remote.get(url(`/v13/deployments/${id}`));
    if (ENDED_BADLY.includes(body.readyState)) return { state: 'failed', body };
    // ready is not yet served: readySubstate turns PROMOTED when readers get it
    if (body.readyState === 'READY' && (!production || body.readySubstate === 'PROMOTED')) return { state: 'ready', body };
    await sleep(5000);
  }
  return { state: 'waiting', body: null };
}

// Uploads the files and makes one deployment of them, once for this round, these files and this purpose.
async function deploy(appDir, api, { round, build, projectId, project, purpose }) {
  const failed = round.data.failed ?? [];
  const attempt = failed.filter((f) => f.purpose === purpose && f.hash === build.hash).length + 1;
  const key = `site.${purpose}.${round.id}.${build.hash.slice(0, 16)}.${attempt}`;
  const act = async () => {
    try {
      for (const f of build.files) {
        await api.remote.send('POST', api.url('/v2/files'), f.bytes, { headers: { 'content-type': 'application/octet-stream', 'x-vercel-digest': f.sha1 } });
      }
    } catch (err) {
      // uploaded files by themselves are not a version of the site
      throw new NothingHappened(`the files could not be uploaded, so nothing was put up: ${err.message}`);
    }
    return sendOnce(async () => {
      const { body } = await api.remote.send('POST', api.url('/v13/deployments?skipAutoDetectionConfirmation=1'), {
        name: project, project: projectId,
        ...(purpose === 'live' ? { target: 'production' } : {}),
        files: build.files.map((f) => ({ file: f.file, sha: f.sha1, size: f.bytes.length })),
        projectSettings: { framework: null, buildCommand: null, installCommand: null, outputDirectory: 'public' },
        meta: { slRound: round.id, slHash: build.hash },
      });
      return { id: body.id, url: `https://${body.url}` };
    });
  };
  // a rehearsal leaves no mark in the ledger, and may be walked through as often as wanted
  return api.live ? once(appDir, key, act) : { result: await act(), already: false };
}

// Plausible answers for a rehearsal without recordings: every step is walked through and written down.
function standIns(project, domain) {
  const api = API;
  return [
    { method: 'POST', url: `${api}/v11/projects`, body: { id: 'prj_rehearsal' } },
    { method: 'POST', url: `${api}/v2/files`, body: {} },
    { method: 'POST', url: `${api}/v13/deployments`, body: { id: 'dpl_rehearsal', url: `${project}-rehearsal.vercel.app` } },
    ...(domain ? [
      { url: `${api}/v9/projects/prj_rehearsal/domains/${domain}`, status: 404 },
      { method: 'POST', url: `${api}/v10/projects/prj_rehearsal/domains`, body: { name: domain, verified: true } },
    ] : []),
  ];
}

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function putUp(appDir, purpose, { id, build, round, sleep = pause, tries = 60, ...connection }) {
  const profile = loadProfile(appDir);
  const { project, host, base, domain } = siteHome(profile);
  const folder = roundDir(appDir, 'site', round.id);
  return withVercel(appDir, profile, 'site', async (api) => {
    const projectId = await ensureProject(appDir, api, profile, project);
    const toDo = purpose === 'live' && domain ? await ensureDomain(api, projectId, domain) : [];
    const { result, already } = await deploy(appDir, api, { round, build, projectId, project, purpose });
    const common = { round: round.id, hash: build.hash, deployment: result.id, already };
    if (!api.live) {
      const file = path.join(folder, `would-send-${purpose}.json`);
      writeJsonAtomic(file, { rehearsal: true, purpose, address: purpose === 'live' ? base : 'a private preview address', requests: wouldSend(api.remote.sent) });
      return { ...common, rehearsal: true, state: 'rehearsed', wouldSend: file, text: 'Rehearsal: nothing was sent. The file says exactly what a live run would send.' };
    }
    const { state, body } = await waitFor(api, result.id, { production: purpose === 'live', sleep, tries });
    if (state === 'failed') {
      setRound(appDir, 'site', round.id, { data: { failed: [...round.data.failed ?? [], { purpose, hash: build.hash, id: result.id }] } });
      throw new Error(`Vercel could not put it up (${body.readyState}${body.errorCode ? `, ${body.errorCode}` : ''}); the site is as it was. Look at the deployment ${result.id} there, then run the same command again`);
    }
    if (state === 'waiting') return { ...common, state, text: 'Vercel is still working on it. Run the same command again: it only looks, and sends nothing twice.' };
    if (purpose === 'live' && domain) {
      const { body: dns } = await api.remote.get(api.url(`/v6/domains/${domain}/config`));
      if (dns.misconfigured) {
        const ips = dns.recommendedIPv4?.find((r) => r.rank === 1)?.value;
        const cname = dns.recommendedCNAME?.find((r) => r.rank === 1)?.value;
        toDo.push(`${domain} does not point to Vercel yet${ips ? `: an A record to ${ips.join(', ')}` : ''}${cname ? `, or for a subdomain a CNAME record to ${cname}` : ''}`);
      }
    }
    return { ...common, state, url: result.url, aliases: body.alias ?? [], host, base, toDo };
  }, { standIns: standIns(project, domain), ...connection });
}

// A private address with the version as it is now. No approval: nobody else can open it.
export async function preview(appDir, { id, ...options } = {}) {
  const round = siteRound(appDir, id);
  passedCheck(appDir, round);
  const build = currentBuild(appDir, round);
  const done = await putUp(appDir, 'preview', { ...options, round, build });
  if (done.state === 'ready') setRound(appDir, 'site', round.id, { ...(round.phase === 'checked' ? { phase: 'previewed' } : {}), data: { previewUrl: done.url, previewHash: done.hash } });
  return done;
}

// The approval covers these files and this address; anything else is refused before anything is sent.
export async function goLive(appDir, { id, today, ...options } = {}) {
  const round = siteRound(appDir, id);
  const list = versions(appDir);
  const rounds = listRounds(appDir, 'site');
  // an approval from before the version that is live now must not bring old pages back
  if (list.length > 0 && rounds.indexOf(list.at(-1).round) > rounds.indexOf(round.id)) {
    throw new Error(`a newer version than round ${round.id} is live; to go back, build the older text and pictures as a new round (sl-site build --new)`);
  }
  const { ask, at } = approvedAsk(appDir, askId(round.id));
  const build = currentBuild(appDir, round);
  if (ask.data.hash !== build.hash) throw new Error('the files on disk are not the ones the owner approved; check and ask again (sl-site check, sl-site ask)');
  const { base } = siteHome(loadProfile(appDir));
  if (ask.data.base !== base) throw new Error(`the owner approved ${ask.data.base}, and the site's address is now ${base}; build, check and ask again`);

  const done = await putUp(appDir, 'live', { ...options, round, build });
  if (done.state !== 'ready') return done;
  const toDo = [...done.toDo];
  // without a domain the host may have given another address than the one on every page
  if (toDo.length === 0 && !done.aliases.includes(done.host)) toDo.push(`Vercel serves it at ${done.aliases.join(', ') || done.url}, not at ${done.host}: set site.project to a name that is free there, or a domain, and build again`);
  if (toDo.length > 0) return { ...done, state: 'not reachable yet', toDo, text: 'The version is up, and its address is not. When this is settled, run the same command again. The profile\'s links were not changed.' };

  const on = at.slice(0, 10);
  for (const [name, url] of Object.entries(ask.data.links)) recordOwnerSaid(appDir, { what: 'link', value: { name, url }, on });
  if (!list.some((v) => v.round === round.id && v.hash === build.hash)) {
    appendJsonl(versionsFile(appDir), { round: round.id, hash: build.hash, liveOn: today, what: round.data.what, address: base, deployment: done.deployment });
  }
  setRound(appDir, 'site', round.id, { phase: 'live', data: { liveOn: round.data.liveOn ?? today } });
  return { ...done, state: 'live', address: base, links: ask.data.links };
}
