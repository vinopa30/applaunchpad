// Domain names: candidates with their prices, the question to the owner, and the one purchase. Prices are in
// US dollars: https://vercel.com/docs/domains/registrar-api
//   GET /v1/registrar/domains/{domain}/availability, GET /v1/registrar/domains/{domain}/price,
//   POST /v1/registrar/domains/{domain}/buy, GET /v1/registrar/orders/{orderId}
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { approvedAsk, putAsk } from '../desk.mjs';
import { withKey } from '../keys.mjs';
import { modeFor } from '../live-gate.mjs';
import { once, onceState } from '../once.mjs';
import { partDir } from '../paths.mjs';
import { loadProfile, saveProfile } from '../profile.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { isDomain } from './facts.mjs';
import { API, HOST, readRemote, recordedAnswers, sendOnce, withVercel, wouldSend } from './vercel.mjs';

const CURRENCY = 'USD';
const SOURCE = `${API}/v1/registrar`;
const money = (cents) => new Intl.NumberFormat('en-US', { style: 'currency', currency: CURRENCY }).format(cents / 100);
const askId = (name) => `site.domain.${name}`;
// One key for the app, not one for each name: an app gets one domain.
const buyKey = (live) => `${live ? '' : 'rehearsal.'}site.domain.buy`;
const receiptFile = (appDir, live) => path.join(partDir(appDir, 'site'), live ? 'domain-receipt.json' : 'domain-rehearsal.json');

// A dollar amount from the service as whole cents, rounded up: a price is never shown lower than it is.
function cents(amount, what) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) throw new Error(`Vercel gave no ${what}`);
  return Math.ceil(Number((amount * 100).toFixed(4)));
}

export function candidates(profile) {
  const squeeze = (text) => text.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const name = squeeze(profile.name);
  const joined = name.replaceAll('-', '');
  const handle = typeof profile.channels?.handle === 'string' ? squeeze(profile.channels.handle).replaceAll('-', '') : null;
  const isGame = /\bgames?\b|simulation|puzzle/i.test(`${profile.genre ?? ''} ${profile.description ?? ''}`);
  const bases = [handle, joined].filter(Boolean);
  const list = [
    ...bases.map((b) => `${b}.com`), ...(isGame ? [`${joined}game.com`, `play${joined}.com`] : [`${joined}app.com`, `get${joined}.com`]),
    ...(name === joined ? [] : [`${name}.com`]),
    ...bases.flatMap((b) => [`${b}.app`, ...(isGame ? [`${b}.game`, `${b}.games`] : [`${b}.io`])]),
  ];
  return [...new Set(list)].filter(isDomain);
}

async function offer(remote, name) {
  const { body: free } = await remote.get(`${SOURCE}/domains/${name}/availability`);
  if (free.available !== true) return { domain: name, available: false };
  const { body } = await remote.get(`${SOURCE}/domains/${name}/price`);
  if (!Number.isInteger(body.years) || body.years < 1) throw new Error(`Vercel gave no length for the price of ${name}`);
  return {
    domain: name, available: true, years: body.years, cents: cents(body.purchasePrice, `price for ${name}`),
    renewalCents: cents(body.renewalPrice, `renewal price for ${name}`), currency: CURRENCY,
  };
}

// Where a price that may be paid is read. Recorded prices are for rehearsals: none may stand for a real one.
function priceReader(appDir, profile, live, fetchImpl) {
  if (live && recordedAnswers(appDir)) throw new Error('store/fixture-site.json holds recorded answers, and live.domain is on: remove the recordings first, so that the price is a real one');
  const remote = readRemote(appDir, profile, [HOST], { fetchImpl });
  if (!remote) throw new Error(offline);
  return remote;
}

const offline = 'This is a sample without recorded answers, so no price was read.';

export async function domainOptions(appDir, { names = [], today, fetchImpl } = {}) {
  const profile = loadProfile(appDir);
  const wrong = names.find((n) => !isDomain(n));
  if (wrong !== undefined) throw new Error(`not a domain name in small letters: "${wrong}"`);
  const wanted = names.length > 0 ? names : candidates(profile);
  const remote = readRemote(appDir, profile, [HOST], { fetchImpl });
  const common = { source: SOURCE, readOn: today, limit: profile.site?.domainLimitCents ?? null };
  if (!remote) return { ...common, options: wanted.map((domain) => ({ domain, available: null })), text: offline };
  const options = [];
  for (const domain of wanted) {
    try {
      options.push({ ...await offer(remote, domain), source: SOURCE, readOn: today });
    } catch (err) {
      // one name that cannot be read must not hide the others
      options.push({ domain, available: null, problem: err.message });
    }
  }
  return { ...common, options, text: options.map((o) => (o.available
    ? `${o.domain}: ${money(o.cents)} for the first ${o.years === 1 ? 'year' : `${o.years} years`}, then ${money(o.renewalCents)}`
    : `${o.domain}: ${o.available === false ? 'taken' : 'not known'}`)).join('\n') };
}

function limitOf(profile) {
  const { domainLimitCents: limit, currency = CURRENCY } = profile.site ?? {};
  if (limit === undefined) throw new Error('the owner has set no limit for a domain (site.domainLimitCents), so none can be bought');
  if (!Number.isInteger(limit) || limit <= 0) throw new Error(`site.domainLimitCents must be whole cents above 0, not ${JSON.stringify(limit)}`);
  if (currency !== CURRENCY) throw new Error(`the limit is in ${currency} and the prices are in ${CURRENCY}; the owner has to set it in ${CURRENCY}`);
  return limit;
}

function refuseOther(appDir, profile, name, live) {
  if (profile.site?.home === 'studio') throw new Error('the profile says this app lives under the studio\'s own address (site.home), so no domain is bought for it');
  if (profile.site?.domain && profile.site.domain !== name) throw new Error(`this app already has the domain ${profile.site.domain}`);
  const before = onceState(appDir, buyKey(live));
  if (before?.state === 'done' && before.result.domain !== name) throw new Error(`${before.result.domain} was already bought for this app; one app gets one domain`);
  if (before && before.state !== 'done') {
    throw new Error(`buying a domain was started ${before.at ?? 'earlier'} and the answer was lost. It may have been bought: look at the domains and orders in the Vercel account. Nothing is bought until that is settled`);
  }
  return before;
}

export async function askDomain(appDir, name, { today, fetchImpl } = {}) {
  if (!isDomain(name)) throw new Error(`not a domain name in small letters: "${name}"`);
  const profile = loadProfile(appDir);
  const live = modeFor(profile, 'domain') === 'live';
  if (refuseOther(appDir, profile, name, live)) throw new Error(`${name} was already bought`);
  const remote = priceReader(appDir, profile, live, fetchImpl);
  const found = await offer(remote, name);
  if (!found.available) throw new Error(`${name} is not free`);
  let stop = null;
  try {
    if (found.cents > limitOf(profile)) stop = `This is above the limit of ${money(profile.site.domainLimitCents)}: it cannot be bought.`;
  } catch (err) {
    stop = `It cannot be bought yet: ${err.message}.`;
  }
  const { years } = found;
  return putAsk(appDir, {
    id: askId(name), part: 'site', kind: 'domain', title: `Buy the domain ${name}`,
    facts: [
      { label: 'Domain', value: name },
      { label: `Price for the first ${years === 1 ? 'year' : `${years} years`}`, value: money(found.cents) },
      { label: 'Renewal', value: money(found.renewalCents) },
      { label: 'Read', value: `${today}, ${SOURCE}` },
      { label: 'Paid with', value: 'the card of the Vercel team' },
      { label: 'After it is bought', value: `The site's address in the profile becomes ${name}` },
    ],
    choices: [
      { id: 'renew', label: 'Renew by itself', note: `${money(found.renewalCents)} is charged each time until it is switched off` },
      { id: 'once', label: 'Do not renew', note: 'the domain and every link to it end when the time is over' },
    ],
    money: { cents: found.cents, currency: CURRENCY },
    ...(stop ? { warning: stop } : {}),
    data: { domain: name, cents: found.cents, renewalCents: found.renewalCents, years, currency: CURRENCY },
  });
}

const CONTACT = ['firstName', 'lastName', 'email', 'phone', 'address1', 'city', 'state', 'zip', 'country'];

// Who the domain is registered to. Personal data: read from the Keychain for the one call, never written down.
async function registrant(profile, lendKey) {
  const entry = profile.keychain.domainContact;
  if (!entry) throw new Error('the profile names no Keychain entry with the registrant\'s contact details (keychain.domainContact)');
  return lendKey(entry, (file) => {
    let value;
    try {
      value = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new Error(`the Keychain entry "${entry}" is not JSON`);
    }
    const missing = CONTACT.filter((k) => typeof value?.[k] !== 'string' || value[k].trim() === '');
    if (missing.length > 0) throw new Error(`the Keychain entry "${entry}" lacks ${missing.join(', ')}`);
    return value;
  });
}

// What the order came to. Only a completed one makes the name the site's address.
async function settle(appDir, { remote, url }, bought) {
  let status = 'not known';
  try {
    const { body } = await remote.get(url(`/v1/registrar/orders/${bought.orderId}`));
    status = body.domains?.find((d) => d.domainName === bought.domain)?.status ?? 'not known';
  } catch { /* the purchase is recorded either way; a later call reads the order again */ }
  const receipt = { ...bought, status };
  writeJsonAtomic(receiptFile(appDir, true), receipt);
  if (status === 'completed') {
    const profile = loadProfile(appDir);
    if (profile.site?.domain !== bought.domain) saveProfile(appDir, { ...profile, site: { ...profile.site, domain: bought.domain } });
  }
  const text = {
    completed: `${bought.domain} is bought. Build, check and ask again: the address on every page changes.`,
    failed: 'The order failed. Look at it in the Vercel account with the owner before anything else; it is not tried again.',
    refunded: 'The order was refunded, so the domain is not the owner\'s. Look at it in the Vercel account.',
  }[status] ?? 'The order is not finished. Run the same command again: it only looks, and buys nothing twice.';
  return { ...receipt, receipt: receiptFile(appDir, true), text };
}

export async function buyDomain(appDir, name, { today, lendKey = withKey, fetchImpl } = {}) {
  if (!isDomain(name)) throw new Error(`not a domain name in small letters: "${name}"`);
  const profile = loadProfile(appDir);
  const live = modeFor(profile, 'domain') === 'live';
  const connection = { lendKey, fetchImpl, standIns: [{ method: 'POST', url: `${SOURCE}/domains/${name}/buy`, body: { orderId: 'rehearsal' } }] };
  const before = refuseOther(appDir, profile, name, live);
  if (before) {
    if (!live) return { rehearsal: true, already: true, ...before.result };
    return withVercel(appDir, profile, 'domain', (api) => settle(appDir, api, before.result).then((r) => ({ ...r, already: true })), connection);
  }

  const { ask, choice } = approvedAsk(appDir, askId(name));
  const { data } = ask;
  // what is acted on must be what the page showed
  if (data.domain !== name || ask.money?.cents !== data.cents || ask.money.currency !== CURRENCY) throw new Error('the question on the desk does not fit this domain; ask again (sl-site domain-ask)');
  const limit = limitOf(profile);
  if (data.cents > limit) throw new Error(`the approved price ${money(data.cents)} is above the limit of ${money(limit)}`);

  const reader = priceReader(appDir, profile, live, fetchImpl);
  const now = await offer(reader, name);
  if (!now.available) throw new Error(`${name} is not free any more`);
  if (now.years !== data.years) throw new Error(`the price is now for ${now.years} years, and ${data.years} were approved; ask again`);
  if (now.cents > data.cents) throw new Error(`${name} now costs ${money(now.cents)}, and the owner approved ${money(data.cents)}; ask again`);
  if (now.renewalCents > data.renewalCents) throw new Error(`renewing ${name} now costs ${money(now.renewalCents)}, and the owner approved ${money(data.renewalCents)}; ask again`);
  if (now.cents > limit) throw new Error(`${name} costs ${money(now.cents)}, above the limit of ${money(limit)}`);

  const contact = live ? await registrant(profile, lendKey) : '[the registrant\'s details, from the Keychain]';
  return withVercel(appDir, profile, 'domain', async (api) => {
    const bought = { domain: name, cents: now.cents, renewalCents: now.renewalCents, currency: CURRENCY, years: now.years, autoRenew: choice === 'renew', approval: ask.id, boughtOn: today };
    const { result, already } = await once(appDir, buyKey(live), () => sendOnce(async () => {
      const { body } = await api.remote.send('POST', api.url(`/v1/registrar/domains/${name}/buy`), {
        autoRenew: bought.autoRenew, years: now.years,
        // the service refuses by itself when the price is another one
        expectedPrice: now.cents / 100, contactInformation: contact,
      });
      return { ...bought, orderId: body.orderId };
    }));
    if (live) return { already, ...await settle(appDir, api, result) };
    writeJsonAtomic(receiptFile(appDir, false), { rehearsal: true, requests: wouldSend(api.remote.sent) });
    return { rehearsal: true, ...result, wouldSend: receiptFile(appDir, false), text: 'Rehearsal: nothing was bought. The file says exactly what a live run would send.' };
  }, connection);
}
