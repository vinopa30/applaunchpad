// The local review page for one run of one app: its JSON, its media, and the owner's choices.
// The approval rule is decided here; the page only mirrors it.
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { readAssets } from '../lib/assets.mjs';
import { orderedSlots } from '../lib/devices.mjs';
import { FIELDS, readListing, writeField } from '../lib/listing.mjs';
import { modeFor } from '../lib/live-gate.mjs';
import { appPaths, runPaths } from '../lib/paths.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { blockedStores } from '../lib/readiness.mjs';
import { STORES, loadRun, writeJsonAtomic } from '../lib/run-record.mjs';
import { assertValid } from '../lib/schema.mjs';
import { entries, preset, slotsFor } from '../lib/specs.mjs';
import { checkField } from '../lib/validate-text.mjs';

export const DEFAULT_PORT = 5230;
const HOST = '127.0.0.1';
const STORE_NAMES = { apple: 'App Store', play: 'Google Play' };
const FEATURE = 'play-feature-graphic';
const STATES = ['ok', 'change', 'blocked'];
// Marks a "blocked" that the server wrote itself, so that it stops counting once the blocker is gone.
const AUTO = 'store blocked: ';
const MAX_BODY = 1024 * 1024;

const PAGE = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/page.css': ['page.css', 'text/css; charset=utf-8'],
  '/page.js': ['page.js', 'text/javascript; charset=utf-8'],
};
const MEDIA = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.mp4': 'video/mp4',
  '.m4v': 'video/mp4', '.mov': 'video/quicktime',
};

class Refused extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// Every file the page shows is optional: missing is null, broken is an error.
function optional(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`not valid JSON: ${file}`);
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function shaped(file, ok) {
  const value = optional(file);
  if (value !== null && !ok(value)) throw new Error(`not the shape the review page reads: ${file}`);
  return value;
}

// `named` inside `base`, or null when it points anywhere else.
function within(base, named) {
  const full = path.resolve(base, named);
  const inside = path.relative(base, full);
  const outside = inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside);
  return outside ? null : full;
}

// {url} for a file under store/, or null when there is none.
function mediaFile(store, base, named) {
  const file = within(base, named);
  if (!file || !within(store, file)) return null;
  let stats;
  try {
    stats = statSync(file);
  } catch {
    return null;
  }
  if (!stats.isFile()) return null;
  const url = path.relative(store, file).split(path.sep).map(encodeURIComponent).join('/');
  // the time in the address makes a remade file show at once
  return { url: `/media/${url}?v=${Math.round(stats.mtimeMs)}` };
}

const readinessFile = (paths) => {
  const value = shaped(paths.readiness, (v) => Array.isArray(v?.lines));
  value?.lines.forEach((line) => assertValid('readiness', line));
  return { checkedAt: value?.checkedAt ?? null, lines: value?.lines ?? [] };
};

const sha = (data) => createHash('sha256').update(data).digest('hex');

// Read in pieces: a video can be large.
function fileHash(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return sha('missing');
    throw err;
  }
  try {
    const hash = createHash('sha256');
    const piece = Buffer.alloc(1024 * 1024);
    for (let n; (n = readSync(fd, piece)) > 0;) hash.update(piece.subarray(0, n));
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

// One spelling for a value, whatever order its fields were written in.
const canonical = (value) => JSON.stringify(value, (key, v) => (
  isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v
));

function readDecisions(paths, run) {
  const value = optional(paths.decisions);
  if (value === null) return { run, items: {}, approvedAt: null };
  assertValid('decisions', value);
  if (value.run !== run) throw new Error(`${paths.decisions} belongs to run ${value.run}, not ${run}`);
  return value;
}

function shotGroups({ appDir, profile, stores, prints }) {
  const { listing, store } = appPaths(appDir);
  const { slots, notes } = orderedSlots(profile, slotsFor, stores);
  // Play's icon is made from the picked icon, so the icon item stands for it
  const pictures = readAssets(appDir).pictures
    .filter((p) => p.slot !== 'play-icon')
    .sort((a, b) => (a.file < b.file ? -1 : 1));
  const bySlot = Map.groupBy(pictures, (p) => p.slot);
  const labels = new Map(entries('screenshot-slot').map((e) => [e.id, e.label]));
  labels.set(FEATURE, 'Feature graphic');

  const groups = [];
  for (const name of stores) {
    const ids = slots.filter((s) => s.store === name).map((s) => s.id);
    if (name === 'play') ids.push(FEATURE);
    // anything else the listing holds for this store would be uploaded too, so it is shown
    ids.push(...[...bySlot.keys()].filter((id) => id.startsWith(`${name}-`) && !ids.includes(id)));
    for (const id of ids) {
      const found = bySlot.get(id) ?? [];
      const numbers = found.map((p) => Number(/^\d+/.exec(path.basename(p.file))?.[0]));
      const numbered = numbers.every((n) => n > 0) && new Set(numbers).size === numbers.length;
      groups.push({
        slot: id,
        store: name,
        title: `${STORE_NAMES[name]}: ${labels.get(id) ?? id}`,
        note: found.length === 0 ? 'No pictures yet.' : '',
        items: found.map((picture, i) => {
          const n = numbered ? numbers[i] : i + 1;
          const file = mediaFile(store, listing, picture.file);
          prints.set(`shots/${id}/${n}`, () => fileHash(path.resolve(listing, picture.file)));
          return {
            id: `shots/${id}/${n}`,
            kind: 'picture',
            store: name,
            title: `Picture ${n}`,
            files: file ? [file] : [],
            problems: file ? [] : [`The file is missing: ${picture.file}`],
            unusable: file ? null : 'the file is missing',
          };
        }),
      });
    }
    for (const note of notes.filter((x) => x.store === name)) {
      groups.push({ store: name, title: `${STORE_NAMES[name]}: ${note.device}s`, note: note.text, items: [] });
    }
  }
  return groups;
}

function videoItems({ appDir, paths, profile, stores, prints }) {
  const { store } = appPaths(appDir);
  const cuts = shaped(paths.cuts, (v) => Array.isArray(v?.cuts))?.cuts ?? [];
  // previews go to Apple and the wide promo to Play; masters belong to no store
  const storeOf = (name) => (name.startsWith('preview-') ? 'apple' : name === 'promo-wide' ? 'play' : null);
  const otherDevice = (cut) => {
    try {
      const { device } = preset(cut.preset);
      return Number(device !== undefined && device !== profile.devices.mainTarget);
    } catch {
      return 0;
    }
  };
  return cuts
    .filter((cut) => storeOf(cut.preset) === null || stores.includes(storeOf(cut.preset)))
    .sort((a, b) => otherDevice(a) - otherDevice(b))
    .map((cut) => {
      const file = mediaFile(store, paths.cutsDir, cut.file);
      prints.set(`video/${cut.id}`, () => fileHash(path.resolve(paths.cutsDir, cut.file)));
      return {
        id: `video/${cut.id}`,
        kind: 'video',
        store: storeOf(cut.preset),
        title: cut.id,
        preset: cut.preset,
        seconds: cut.seconds,
        valid: cut.ok === true,
        files: file ? [file] : [],
        contact: mediaFile(store, paths.contactDir, `${cut.id}.png`)?.url ?? null,
        problems: [...(file ? [] : [`The file is missing: ${cut.file}`]), ...(cut.problems ?? [])],
        unusable: file ? null : 'the file is missing',
      };
    });
}

function iconItems({ appDir, paths, choice, prints }) {
  const { store } = appPaths(appDir);
  const value = shaped(path.join(paths.iconDir, 'options.json'), (v) => Array.isArray(v?.options));
  if (value === null) return [];
  const choices = [...(value.current ? [{ ...value.current, id: 'current' }] : []), ...value.options]
    .map(({ id, file, why }) => ({ id, why: why ?? '', url: mediaFile(store, paths.iconDir, file)?.url ?? null }));
  const picked = choices.find((c) => c.id === choice && c.url);
  const files = [...(value.current ? [{ ...value.current, id: 'current' }] : []), ...value.options];
  // not Play's icon in the listing: it is made from the pick, which happens after approval
  prints.set('icon', () => sha(canonical(files.map(({ id, file }) => [id, fileHash(path.resolve(paths.iconDir, file))]))));
  return [{
    id: 'icon',
    kind: 'icon',
    store: null,
    title: 'Icon',
    why: picked?.why ?? '',
    choices,
    choice: picked?.id ?? null,
    problems: choices.filter((c) => !c.url).map((c) => `The picture of "${c.id}" is missing.`),
    unusable: picked ? null : 'pick an icon first',
  }];
}

// Every text field of the run's stores, as the listing folders have it (the first locale).
function copyGroups({ appDir, profile, stores, prints }) {
  const listing = readListing(appDir);
  return stores.map((name) => ({
    store: name,
    title: STORE_NAMES[name],
    items: Object.keys(FIELDS[name]).map((field) => {
      const text = listing[name][field] ?? '';
      const { problems, count, max, unit } = checkField(name, field, text, profile);
      prints.set(`copy/${name}/${field}`, () => sha(text));
      return {
        id: `copy/${name}/${field}`,
        kind: 'copy',
        store: name,
        field,
        title: field,
        text,
        count: { count, max, unit },
        problems,
        unusable: problems.length > 0 ? problems.join('; ') : null,
      };
    }),
  }));
}

function formGroups({ paths, stores, prints }) {
  const answers = optional(paths.answers);
  if (answers === null) return [];
  assertValid('forms', answers);
  return stores.filter((name) => answers[name]).map((name) => ({
    store: name,
    title: STORE_NAMES[name],
    items: Object.entries(answers[name]).map(([form, rows]) => {
      prints.set(`form/${name}/${form}`, () => sha(canonical(rows)));
      return { id: `form/${name}/${form}`, kind: 'form', store: name, title: form, rows, problems: [] };
    }),
  }));
}

function priceItems({ paths, prints }) {
  const price = shaped(paths.price, (v) => Array.isArray(v?.summary));
  if (price === null) return [];
  const { summary, amount = null, currency = null, decidedOn = null, lines = null } = price;
  prints.set('price', () => sha(canonical({ amount, currency, lines })));
  return [{ id: 'price', kind: 'price', store: null, title: 'Price', summary, amount, currency, decidedOn, problems: [] }];
}

// The page's view, and for each item how to fingerprint what it holds now.
function build(appDir, runId) {
  const run = loadRun(appDir, runId);
  const profile = loadProfile(appDir);
  const paths = runPaths(appDir, runId);
  const stores = STORES.filter((s) => run.answers.stores.includes(s));
  const readiness = readinessFile(paths);
  const decisions = readDecisions(paths, runId);
  const why = shaped(path.join(paths.dir, 'why.json'), isObject) ?? {};
  const prints = new Map();
  const context = { appDir, paths, profile, stores, prints, choice: decisions.iconChoice };
  const group = (items) => [{ items }];
  const sections = [
    { id: 'readiness', title: 'Readiness', groups: [], lines: readiness.lines, checkedAt: readiness.checkedAt },
    { id: 'icon', title: 'Icon', groups: group(iconItems(context)) },
    { id: 'shots', title: 'Screenshots', groups: shotGroups(context) },
    { id: 'video', title: 'Video', groups: group(videoItems(context)) },
    { id: 'copy', title: 'Store text', groups: copyGroups(context) },
    { id: 'forms', title: 'Form answers', groups: formGroups(context) },
    { id: 'price', title: 'Price', groups: group(priceItems(context)) },
    { id: 'hand', title: 'Hand steps', groups: [], lines: readiness.lines.filter((l) => l.level === 'NEEDS_OWNER') },
  ];

  // which stores are blocked is readiness's rule; a line that names no store is a reason for each
  const blockers = new Map(blockedStores(readiness.lines, stores).map((name) => [
    name, readiness.lines.filter((l) => l.level === 'BLOCKER' && (l.store === name || l.store === null))
      .map((l) => l.text).join(' '),
  ]));
  const items = sections.flatMap((s) => s.groups.flatMap((g) => g.items));
  for (const item of items) {
    const stored = decisions.items[item.id];
    const automatic = stored?.state === 'blocked' && stored.note?.startsWith(AUTO);
    item.why = why[item.id] ?? item.why ?? '';
    item.blockedBy = blockers.get(item.store) || null;
    item.unusable ??= null;
    let state = (!automatic && stored?.state) || null;
    // a mark on something that has since changed is no longer a mark
    item.changed = null;
    if (state && !item.blockedBy && stored.seen && stored.seen !== prints.get(item.id)()) {
      item.changed = state;
      state = null;
    }
    // an "ok" does not stand for something that cannot be used as it is
    if (state === 'ok' && item.unusable) state = null;
    item.state = item.blockedBy ? 'blocked' : state;
    item.note = (!automatic && stored?.note) || '';
  }

  const open = items.filter((i) => i.state === null || i.state === 'change').map((i) => i.id);
  const canApprove = items.length > 0 && open.length === 0;
  const view = {
    app: profile.name,
    run: runId,
    // asked of the live gate each time: the run record only says what held when the run began
    rehearsal: modeFor(profile, 'push') !== 'live',
    mainTarget: profile.devices.mainTarget,
    sections,
    open,
    canApprove,
    marked: items.filter((i) => i.state !== null).length,
    total: items.length,
    // an approval that no longer covers everything shown is not an approval
    approvedAt: canApprove ? decisions.approvedAt : null,
  };
  return { view, prints };
}

// Everything the page shows, with each item's state as the approval rule sees it.
export function reviewState(appDir, runId) {
  return build(appDir, runId).view;
}

// The SHA-256 of what an item holds now, to compare with the "seen" of its mark.
export function itemFingerprint(appDir, runId, itemId) {
  const print = build(appDir, runId).prints.get(itemId);
  if (!print) throw new Error(`this run shows no item "${itemId}"`);
  return print();
}

function shownItem(view, id) {
  const item = view.sections.flatMap((s) => s.groups.flatMap((g) => g.items)).find((i) => i.id === id);
  if (!item) throw new Refused(404, `this run shows no item "${id}"`);
  return item;
}

// Every write goes through here: checked against the shape, then written whole.
function writeDecisions(appDir, runId, change) {
  const paths = runPaths(appDir, runId);
  const decisions = readDecisions(paths, runId);
  change(decisions);
  writeJsonAtomic(paths.decisions, assertValid('decisions', decisions));
}

function decide(appDir, runId, { itemId, state, note }) {
  if (state !== null && !STATES.includes(state)) throw new Refused(400, `state must be ${STATES.join(', ')} or null`);
  if (note !== undefined && typeof note !== 'string') throw new Refused(400, 'a note must be text');
  const { view, prints } = build(appDir, runId);
  const item = shownItem(view, itemId);
  if (item.blockedBy) throw new Refused(409, `${STORE_NAMES[item.store]} is blocked: ${item.blockedBy}`);
  if (state === 'ok' && item.unusable) throw new Refused(409, `cannot be ok: ${item.unusable}`);
  writeDecisions(appDir, runId, (decisions) => {
    if (state === null) delete decisions.items[itemId];
    else {
      decisions.items[itemId] = { state, ...(note ? { note } : {}), at: new Date().toISOString(), seen: prints.get(itemId)() };
    }
    decisions.approvedAt = null;
  });
}

function chooseIcon(appDir, runId, { id }) {
  const item = shownItem(reviewState(appDir, runId), 'icon');
  if (!item.choices.some((c) => c.id === id && c.url)) throw new Refused(404, `there is no icon "${id}"`);
  writeDecisions(appDir, runId, (decisions) => {
    if (decisions.iconChoice !== id) decisions.approvedAt = null;
    decisions.iconChoice = id;
  });
}

// The edit is filed whether or not it passes; one that fails is shown with its problems and cannot be ok.
function editCopy(appDir, runId, { store, field, text }) {
  if (typeof text !== 'string') throw new Refused(400, 'the text is missing');
  const id = `copy/${store}/${field}`;
  const item = shownItem(reviewState(appDir, runId), id);
  if (item.blockedBy) throw new Refused(409, `${STORE_NAMES[item.store]} is blocked: ${item.blockedBy}`);
  if (text !== item.text) {
    // the decision goes first: a crash between the two must not leave new text marked ok
    writeDecisions(appDir, runId, (decisions) => {
      delete decisions.items[id];
      decisions.approvedAt = null;
    });
    writeField(appDir, store, field, text);
  }
  return { verdict: checkField(store, field, text, loadProfile(appDir)) };
}

function approve(appDir, runId) {
  const view = reviewState(appDir, runId);
  if (!view.canApprove) {
    const why = view.total === 0 ? 'there is nothing to approve' : `${view.open.length} item(s) are still open`;
    throw new Refused(409, why, { open: view.open });
  }
  const at = new Date().toISOString();
  writeDecisions(appDir, runId, (decisions) => {
    // what is shown is what is approved: entries for things that are gone are dropped
    decisions.items = Object.fromEntries(view.sections.flatMap((s) => s.groups.flatMap((g) => g.items)).map((item) => [
      item.id,
      item.blockedBy ? { state: 'blocked', note: AUTO + item.blockedBy, at } : decisions.items[item.id],
    ]));
    decisions.approvedAt = at;
  });
}

function send(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

// One range of "bytes=a-b", "bytes=a-" or "bytes=-n"; null means the whole file.
function range(header, size) {
  const found = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!found || (found[1] === '' && found[2] === '')) return null;
  const [, from, to] = found;
  const start = from === '' ? Math.max(0, size - Number(to)) : Number(from);
  const end = from === '' || to === '' ? size - 1 : Math.min(Number(to), size - 1);
  if (start >= size || start > end) throw new Refused(416, 'no such bytes', { size });
  return { start, end };
}

function serveMedia(appDir, req, res, named) {
  const { store } = appPaths(appDir);
  let relative;
  try {
    relative = decodeURIComponent(named);
  } catch {
    throw new Refused(400, 'badly written address');
  }
  const file = relative.includes('\0') ? null : within(store, relative);
  if (!file) throw new Refused(403, 'outside store/');
  const type = MEDIA[path.extname(file).toLowerCase()];
  if (!type) throw new Refused(404, 'not a picture or a video');
  let real;
  try {
    real = realpathSync(file);
  } catch {
    throw new Refused(404, 'no such file');
  }
  // a link inside store/ must not lead out of it
  if (!within(realpathSync(store), real)) throw new Refused(403, 'outside store/');
  const stats = statSync(real);
  if (!stats.isFile()) throw new Refused(404, 'no such file');
  const part = range(req.headers.range, stats.size);
  res.writeHead(part ? 206 : 200, {
    'content-type': type,
    'content-length': part ? part.end - part.start + 1 : stats.size,
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    ...(part ? { 'content-range': `bytes ${part.start}-${part.end}/${stats.size}` } : {}),
  });
  if (req.method === 'HEAD') return res.end();
  // a browser that stops reading part way is normal, so the error is not kept
  pipeline(createReadStream(real, part ?? {}), res, () => {});
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Refused(413, 'too much was sent');
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new Refused(400, 'not valid JSON');
  }
  if (!isObject(value)) throw new Refused(400, 'expected an object');
  return value;
}

const POSTS = {
  '/api/decision': decide,
  '/api/icon-choice': chooseIcon,
  '/api/copy': editCopy,
  '/api/approve': approve,
};

async function handle({ appDir, runId, port }, req, res) {
  // Any web page can aim requests at this address, so only the review page itself is answered:
  // its own Host (not a name pointed at this machine), its own Origin, and a JSON body.
  const { host, origin } = req.headers;
  if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) throw new Refused(403, 'wrong host');
  // not through URL: it would tidy "../" away before the check sees it
  const route = req.url.split('?')[0];

  if (req.method === 'POST') {
    const action = Object.hasOwn(POSTS, route) ? POSTS[route] : null;
    if (!action) throw new Refused(404, 'no such address');
    if (origin !== undefined && origin !== `http://${host}`) throw new Refused(403, 'wrong origin');
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new Refused(415, 'send JSON');
    const result = await action(appDir, runId, await readBody(req));
    return send(res, 200, { ...result, view: reviewState(appDir, runId) });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refused(405, 'not allowed');
  if (route === '/api/run') return send(res, 200, reviewState(appDir, runId));
  if (route.startsWith('/media/')) return serveMedia(appDir, req, res, route.slice('/media/'.length));
  if (!Object.hasOwn(PAGE, route)) throw new Refused(404, 'no such address');
  const [name, type] = PAGE[route];
  const body = readFileSync(new URL(`./page/${name}`, import.meta.url));
  res.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
  });
  res.end(body);
}

// Resolves to {url, port, server, close()} once it listens, on this machine only.
export function startReview(appDir, runId, { port = DEFAULT_PORT } = {}) {
  const dir = path.resolve(appDir);
  // a wrong folder or run is said now, not in the browser
  loadRun(dir, runId);
  loadProfile(dir);
  const server = http.createServer((req, res) => {
    handle({ appDir: dir, runId, port: server.address().port }, req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      const { size, ...extra } = err.extra ?? {};
      if (size !== undefined) res.setHeader('content-range', `bytes */${size}`);
      send(res, err.status ?? 500, { error: err.message, ...extra });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', (err) => reject(err.code === 'EADDRINUSE'
      ? new Error(`port ${port} is already in use (is a review page already open?); close it or give --port`)
      : err));
    server.listen(port, HOST, () => {
      const bound = server.address().port;
      resolve({
        url: `http://${HOST}:${bound}/`,
        port: bound,
        server,
        close: () => new Promise((done) => {
          server.close(() => done());
          server.closeAllConnections();
        }),
      });
    });
  });
}
