// Reads the dates an account, this Mac or a registry can tell. Every call is a GET or reads a local file.
//
// Each reader resolves to {items, notes}; an item is {id, title, on, breaks, source, note?, alarm?}.
// A reader that cannot tell throws, and the calendar then says "not known".
//   Certificates  https://developer.apple.com/documentation/appstoreconnectapi/get-v1-certificates
//   Profiles      https://developer.apple.com/documentation/appstoreconnectapi/get-v1-profiles
//   What expiry breaks  https://developer.apple.com/support/certificates/
//   RDAP          https://www.rfc-editor.org/rfc/rfc9083 (events), https://www.rfc-editor.org/rfc/rfc9224 (bootstrap)
//   Vercel        https://vercel.com/docs/rest-api/domains/get-information-for-a-single-domain
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withKey } from '../keys.mjs';
import { makeRemote } from '../remote.mjs';
import { appKey } from '../stats.mjs';
import { appleToken } from '../store-auth.mjs';

const APPLE = 'api.appstoreconnect.apple.com';
const MAX_PAGES = 20;

// The day in UTC: at worst a day early for the owner, which is the safe side.
function day(text, what) {
  const at = Date.parse(text);
  if (Number.isNaN(at)) throw new Error(`${what} has no readable end date`);
  return new Date(at).toISOString().slice(0, 10);
}

const words = (type) => type.toLowerCase().replaceAll('_', ' ').replace(/\b(ios|tvos)\b/g, (w) => (w === 'ios' ? 'iOS' : 'tvOS')).replace(/^mac\b/, 'Mac');

function certBreaks(type) {
  if (/distribution/i.test(type)) return 'New builds signed with it cannot be uploaded. Apps already on the store are not affected.';
  if (/development/i.test(type)) return 'New builds for your own test devices cannot be signed with it.';
  return 'Whatever is signed or sent with it stops working for new builds until it is made again.';
}
const PROFILE_BREAKS = 'New builds cannot be signed with it until it is made again.';

// Keeps the newest of each kind: making a new one is how these are renewed, and the old one then just ends.
function newest(list, keyOf) {
  const best = new Map();
  for (const one of list) {
    const key = keyOf(one);
    const held = best.get(key);
    if (!held || one.on > held.on) best.set(key, { ...one, older: [...(held ? [held, ...held.older] : [])] });
    else held.older.push(one);
  }
  return [...best.entries()];
}

async function pages(remote, url) {
  const out = { data: [], included: [] };
  let next = url;
  for (let n = 0; next; n += 1) {
    if (n === MAX_PAGES) throw new Error('App Store Connect sent more pages than expected');
    const { body } = await remote.get(next);
    if (!Array.isArray(body?.data)) throw new Error('App Store Connect sent no list');
    out.data.push(...body.data);
    out.included.push(...(body.included ?? []));
    next = body.links?.next;
  }
  return out;
}

const isOwn = (identifier, bundleId) => identifier === bundleId || identifier?.startsWith(`${bundleId}.`);
const older = (one, today) => one.older.filter((o) => o.on >= today).map((o) => o.on).sort()[0];

// ctx.apple(fn) lends a signed-in connection to one call.
export async function readAppleCertificates(ctx) {
  const { data } = await ctx.apple((remote) => pages(remote, `https://${APPLE}/v1/certificates?limit=200`));
  const list = data.map(({ attributes: a }) => ({ type: a?.certificateType ?? 'UNKNOWN', on: day(a?.expirationDate, 'a certificate') }));
  return {
    items: newest(list, (c) => c.type).map(([type, c]) => ({
      id: `apple-cert-${appKey(type)}`,
      title: `Signing certificate: ${words(type)}`,
      on: c.on,
      breaks: certBreaks(type),
      source: 'App Store Connect API',
      ...(older(c, ctx.today) ? { note: `An older one also ends on ${older(c, ctx.today)}; profiles made with it need making again.` } : {}),
    })),
    notes: list.length ? [] : ['No signing certificate is listed on the Apple account.'],
  };
}

export async function readAppleProfiles(ctx) {
  const { data, included } = await ctx.apple((remote) => pages(remote, `https://${APPLE}/v1/profiles?limit=200&include=bundleId`));
  const bundles = new Map(included.filter((i) => i.type === 'bundleIds').map((i) => [i.id, i.attributes?.identifier]));
  const list = data.map((p) => ({
    type: p.attributes?.profileType ?? 'UNKNOWN',
    bundle: bundles.get(p.relationships?.bundleId?.data?.id),
    valid: p.attributes?.profileState !== 'INVALID',
    end: p.attributes?.expirationDate,
  })).filter((p) => isOwn(p.bundle, ctx.profile.ids.bundleId)).map((p) => ({ ...p, on: day(p.end, 'a provisioning profile') }));
  const kind = (p) => `${p.type} ${p.bundle}`;
  const good = newest(list.filter((p) => p.valid), kind);
  const have = new Set(good.map(([k]) => k));
  // an invalid one matters only while no valid one replaced it
  const bad = newest(list.filter((p) => !p.valid && !have.has(kind(p))), kind);
  return {
    items: [...good, ...bad].map(([, p]) => ({
      id: `apple-profile-${appKey(`${p.type} ${p.bundle}`)}`,
      title: `Provisioning profile: ${words(p.type)} (${p.bundle})`,
      on: p.on,
      breaks: PROFILE_BREAKS,
      source: 'App Store Connect API',
      ...(p.valid ? {} : { alarm: 'late', note: 'Apple marks it invalid already.' }),
    })),
    notes: list.length ? [] : ['No provisioning profile for this app is listed on the Apple account.'],
  };
}

// The certificates this Mac can sign with. The common name holds the owner's name and team, which must not
// end up in the app's repo, so only the part before the colon is kept.
export function certificatesOnMac({ identities, certificates }) {
  const own = new Set([...identities.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"/gim)].map((m) => m[1].toUpperCase()));
  const pems = certificates.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  const list = pems.map((pem) => new X509Certificate(pem)).filter((c) => own.delete(c.fingerprint.replaceAll(':', '')))
    .map((c) => ({ type: /^CN=([^:\n]+):/m.exec(c.subject)?.[1].trim() ?? 'Code signing', on: day(c.validTo, 'a certificate on this Mac') }));
  return newest(list, (c) => c.type).map(([type, c]) => ({
    id: `mac-cert-${appKey(type)}`,
    title: `Signing certificate on this Mac: ${type}`,
    on: c.on,
    breaks: certBreaks(type),
    source: 'this Mac\'s Keychain',
  }));
}

// A provisioning profile is a signed wrapper round a plain property list, so the list can be read as it is.
export function profilesOnMac(files, bundleId) {
  const list = files.flatMap((text) => {
    const plist = /<plist[\s\S]*?<\/plist>/.exec(text)?.[0] ?? '';
    const end = /<key>ExpirationDate<\/key>\s*<date>([^<]+)<\/date>/.exec(plist)?.[1];
    const id = /<key>(?:com\.apple\.)?application-identifier<\/key>\s*<string>[^.<]+\.([^<]+)<\/string>/.exec(plist)?.[1];
    return end && isOwn(id, bundleId) ? [{ bundle: id, kind: /<key>ProvisionedDevices<\/key>/.test(plist) ? 'test devices' : 'store', on: day(end, 'a profile on this Mac') }] : [];
  });
  return newest(list, (p) => `${p.kind} ${p.bundle}`).map(([key, p]) => ({
    id: `mac-profile-${appKey(key)}`,
    title: `Provisioning profile on this Mac: ${p.kind} (${p.bundle})`,
    on: p.on,
    breaks: PROFILE_BREAKS,
    source: 'this Mac\'s profiles folder',
  }));
}

export async function readMac(ctx) {
  const local = ctx.mac();
  const items = [...certificatesOnMac(local), ...profilesOnMac(local.profiles ?? [], ctx.profile.ids.bundleId)];
  return { items, notes: items.length ? [] : ['No signing certificate or profile for this app was found on this Mac.'] };
}

async function registryFor(ctx, name) {
  ctx.registries ??= (await ctx.remote(['data.iana.org']).get('https://data.iana.org/rdap/dns.json')).body?.services;
  if (!Array.isArray(ctx.registries)) throw new Error('the list of domain registries could not be read');
  const match = ctx.registries.flatMap(([ends, urls]) => ends.filter((e) => name.endsWith(`.${e.toLowerCase()}`)).map((end) => ({ end, urls })))
    .sort((a, b) => b.end.length - a.end.length)[0];
  const url = match?.urls.find((u) => u.startsWith('https://'));
  if (!url) throw new Error(`the registry of ${name} has no public lookup`);
  return url.endsWith('/') ? url : `${url}/`;
}

// A date a registry moved on by itself does not prove that the registrar was paid.
const GRACE = ['auto renew period', 'redemption period', 'pending delete'];

async function rdap(ctx, domain) {
  const base = await registryFor(ctx, domain);
  const remote = ctx.remote([new URL(base).hostname]);
  // a site may sit on a sub-domain: what lapses is the name above it
  for (let name = domain; name.includes('.'); name = name.slice(name.indexOf('.') + 1)) {
    try {
      const { body } = await remote.get(`${base}domain/${name}`);
      const end = body?.events?.find((e) => e.eventAction === 'expiration')?.eventDate;
      if (!end) throw new Error(`the registry gives no end date for ${name}`);
      return { name, on: day(end, name), grace: (body.status ?? []).find((s) => GRACE.includes(s)) };
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }
  throw new Error(`the registry does not know ${domain}`);
}

async function vercel(ctx, name) {
  const team = ctx.profile.site?.team;
  const { body } = await ctx.vercel((remote) => remote.get(`https://api.vercel.com/v5/domains/${name}${team ? `?teamId=${encodeURIComponent(team)}` : ''}`));
  const at = Number(body?.domain?.expiresAt);
  return at > 0 ? { on: new Date(at).toISOString().slice(0, 10), renew: body.domain.renew } : null;
}

export async function readDomain(ctx, given) {
  const domain = new URL(`https://${given}`).hostname.replace(/\.$/, '');
  const notes = [];
  let found = null;
  let why;
  try {
    found = await rdap(ctx, domain);
  } catch (err) {
    why = err;
  }
  let sold = null;
  if (ctx.vercel) {
    try {
      sold = await vercel(ctx, found?.name ?? domain);
    } catch (err) {
      notes.push(`Vercel did not tell about ${domain}: ${err.message}`);
    }
  }
  if (!found && !sold) throw why;
  const extra = [];
  if (sold?.renew === false) extra.push('Automatic renewal is off.');
  if (sold?.renew === true) extra.push('Automatic renewal is on; it still needs a working card.');
  if (found?.grace) extra.push(`The registry marks it "${found.grace}": check at the registrar that it is paid.`);
  return {
    items: [{
      id: `domain-${appKey(domain)}`,
      title: `Domain ${found?.name ?? domain}`,
      // where the two differ, the earlier one is the safe one
      on: [found?.on, sold?.on].filter(Boolean).sort()[0],
      breaks: 'The site stops, and with it the privacy and support pages the stores link to. Somebody else can then buy the name.',
      source: [found && 'registry (RDAP)', sold && 'Vercel'].filter(Boolean).join(', '),
      ...(extra.length ? { note: extra.join(' ') } : {}),
      ...(found?.grace ? { alarm: found.grace === 'auto renew period' ? 'soon' : 'late' } : {}),
    }],
    notes,
  };
}

const PROFILE_FOLDERS = ['Library/MobileDevice/Provisioning Profiles', 'Library/Developer/Xcode/UserData/Provisioning Profiles'];

function security(args, bin) {
  const ran = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 });
  if (ran.error || ran.status !== 0) throw new Error(`this Mac's Keychain could not be listed (security ended with ${ran.error?.code ?? ran.status})`);
  return ran.stdout;
}

// Lists certificates only. Private keys are never asked for.
export function macFrom({ securityBin = '/usr/bin/security', home = os.homedir() } = {}) {
  const profiles = PROFILE_FOLDERS.flatMap((folder) => {
    const dir = path.join(home, folder);
    try {
      return readdirSync(dir).filter((f) => f.endsWith('.mobileprovision')).map((f) => readFileSync(path.join(dir, f), 'latin1'));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw new Error(`the profiles folder of this Mac could not be read (${err.code})`);
    }
  });
  return {
    identities: security(['find-identity', '-p', 'codesigning'], securityBin),
    certificates: security(['find-certificate', '-a', '-p'], securityBin),
    profiles,
  };
}

const noKey = (what) => async () => { throw new Error(`the profile names no ${what} key`); };

// A sample reads recorded answers and touches neither the network nor the Keychain.
export function contextFor(appDir, profile, { today, fetchImpl, securityBin, home } = {}) {
  const base = { profile, today };
  if (profile.sample !== undefined && profile.sample !== false) {
    const file = path.join(appDir, 'store', 'fixture-upkeep.json');
    let recorded = {};
    try {
      recorded = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${err.message}`);
    }
    const remote = (hosts) => makeRemote({ mode: 'recorded', hosts, recorded: recorded.answers ?? [] });
    return {
      ...base,
      rehearsal: true,
      remote,
      apple: (fn) => fn(remote([APPLE])),
      vercel: recorded.vercel ? (fn) => fn(remote(['api.vercel.com'])) : null,
      mac: () => {
        if (!recorded.mac) throw new Error('a rehearsal does not look into this Mac\'s Keychain');
        return recorded.mac;
      },
    };
  }
  const remote = (hosts, headers = {}) => makeRemote({ mode: 'real', hosts, headers, ...(fetchImpl ? { fetchImpl } : {}) });
  const { appleKey, vercelToken } = profile.keychain;
  const lend = (entry, host, tokenOf) => (fn) => withKey(entry, (file) => (
    fn(remote([host], { authorization: `Bearer ${tokenOf(readFileSync(file, 'utf8'))}` }))
  ), securityBin ? { securityBin } : {});
  return {
    ...base,
    rehearsal: false,
    remote,
    apple: appleKey ? lend(appleKey, APPLE, (text) => appleToken(text)) : noKey('App Store Connect'),
    vercel: vercelToken ? lend(vercelToken, 'api.vercel.com', (text) => text.trim()) : null,
    mac: () => macFrom({ securityBin, home }),
  };
}
