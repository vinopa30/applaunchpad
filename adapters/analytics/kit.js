// The app-side kit for play analytics and remote settings: one file, no packages. Works in Expo, in React
// Native and on the web. SlKit.cs is the same kit for Unity. README.md says how to put it in.
//
// What leaves the device, and only when config.enabled is true: the events of the counting plan, each with
// its day, a random session id, the test groups, and a random install id only if config.idKind is "install".
// No ad id, no device model, no text a player typed. Everything not in the plan is dropped here.
//
// @typedef {{getItem(key: string): any, setItem(key: string, value: string): any, removeItem(key: string): any}} Storage
//   localStorage and AsyncStorage both fit.
// @typedef {{enabled: boolean, idKind: 'session'|'install', endpoint?: string, settingsUrl?: string,
//   plan: {name: string, props?: {name: string, type: 'choice'|'whole', values?: string[]}[]}[]}} Config

const DAY = 86400000;
const MAX_QUEUE = 500;
const BATCH = 50;
const SAVED_FOR = 3 * DAY; // how long saved settings are trusted without the network
const TEST_EVENTS = ['test_join', 'test_goal'];

// FNV-1a and a final mix, in 32 bits: the same answer here and in SlKit.cs for plain letters and digits.
export function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

// The group an id falls in. The test's id is part of it, so two tests split the players independently.
export function groupFor(test, id) {
  const at = hash(`${test.id}:${id}`) / 4294967296;
  let sum = 0;
  for (const group of test.groups) {
    sum += group.share;
    if (at < sum) return group.name;
  }
  return test.groups[test.groups.length - 1].name;
}

// Only whole numbers and choices from a list are possible, so no text a player typed can get in.
export function fitsPlan(plan, name, props = {}) {
  const event = plan.find((e) => e.name === name);
  if (!event) return false;
  const known = event.props ?? [];
  return Object.keys(props).every((k) => known.some((p) => p.name === k)) && known.every((p) => {
    const v = props[p.name];
    return p.type === 'whole' ? Number.isInteger(v) && Math.abs(v) <= 1e9 : (p.values ?? []).includes(v);
  });
}

function randomId() {
  const bytes = new Uint8Array(16);
  // React Native may have no crypto: these ids tell sessions apart, they protect nothing
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// A value from the file is text; the built-in value says what it must be. undefined: not usable.
function typed(text, like) {
  if (typeof text !== 'string') return undefined;
  if (typeof like === 'number') return text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : undefined;
  if (typeof like === 'boolean') return text === 'true' ? true : text === 'false' ? false : undefined;
  return text;
}

/**
 * @param {{config: Config, defaults: Record<string, number|boolean|string>, storage: Storage,
 *   existingPlayer?: boolean, fetch?: typeof fetch, now?: () => number, timeoutMs?: number}} options
 *   defaults: the values built into the game. A key that is not in here can never be set from outside.
 *   existingPlayer: true when the game finds an old save; such a player joins no test.
 */
export function createKit({ config, defaults, storage, existingPlayer = false, fetch: get = globalThis.fetch, now = Date.now, timeoutMs = 3000 }) {
  let values = { ...defaults };
  let tests = []; // the tests this player is in: {id, goal, windowDays, group, joined, done}
  let queue = [];
  let pending = null; // a batch that was sent and not yet confirmed; sent again with the same id
  let on = false;
  let session = null;
  let install = null;
  let sending = null;

  const today = () => new Date(now()).toISOString().slice(0, 10);
  const read = async (key) => {
    try {
      const text = await storage.getItem(`sl.${key}`);
      return text === null || text === undefined ? null : JSON.parse(text);
    } catch {
      return null;
    }
  };
  // a full or blocked storage must never stop the game
  const write = async (key, value) => {
    try {
      await storage.setItem(`sl.${key}`, JSON.stringify(value));
    } catch { /* the numbers are lost, the game goes on */ }
  };
  const forget = async (key) => {
    try {
      await storage.removeItem(`sl.${key}`);
    } catch { /* see write */ }
  };

  async function fetched(url, options = {}) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), timeoutMs);
    try {
      return await get(url, { ...options, signal: stop.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function settingsFile() {
    if (!config.settingsUrl) return null;
    try {
      const res = await fetched(config.settingsUrl, { cache: 'no-store' });
      const file = res.ok ? await res.json() : null;
      if (file?.schema === 1 && Array.isArray(file.tests) && Array.isArray(file.values)) {
        await write('settings', { at: now(), file });
        return file;
      }
    } catch { /* offline: the saved ones, for a while */ }
    const saved = await read('settings');
    const age = saved ? now() - saved.at : Infinity;
    return age >= 0 && age <= SAVED_FOR ? saved.file : null;
  }

  function apply(list) {
    for (const { key, value } of list ?? []) {
      const v = Object.hasOwn(defaults, key) ? typed(value, defaults[key]) : undefined;
      if (v !== undefined) values[key] = v;
    }
  }

  // Reads the settings once. Call it at the start, before the game uses a value: a value never changes
  // under a player in the middle of a session.
  async function start() {
    values = { ...defaults };
    tests = [];
    session = randomId();
    on = config.enabled === true && (await read('off')) !== true;
    install = await read('id');
    const isNew = install === null;
    if (isNew) {
      install = randomId();
      await write('id', install);
      await write('since', { day: today(), existing: existingPlayer });
    }
    const since = (await read('since')) ?? { day: today(), existing: true };
    queue = on ? (await read('queue')) ?? [] : [];
    pending = on ? await read('pending') : null;

    const file = await settingsFile();
    const member = (await read('tests')) ?? {};
    // "off" is the kill switch: the built-in values, and no tests
    if (file && file.off !== true) {
      apply(file.values);
      for (const test of file.tests) {
        // once in a group, always in it, until the test is taken out of the file
        let mine = member[test.id];
        if (!mine && !since.existing && since.day >= test.from) {
          mine = { group: groupFor(test, install), joined: today(), told: false, done: false };
          member[test.id] = mine;
        }
        const group = mine && test.groups.find((g) => g.name === mine.group);
        if (!group) continue;
        apply(group.set);
        tests.push({ id: test.id, goal: test.goal, windowDays: test.windowDays, mine });
      }
    }
    if (file) for (const id of Object.keys(member)) if (!file.tests.some((t) => t.id === id)) delete member[id];
    if (isNew && !existingPlayer) track('first_run');
    track('session');
    for (const t of tests) {
      if (t.mine.told || !on) continue;
      push('test_join', { test: t.id, group: t.mine.group, joined: t.mine.joined });
      t.mine.told = true;
    }
    await write('tests', member);
    await keep();
    return { values: { ...values }, groups: Object.fromEntries(tests.map((t) => [t.id, t.mine.group])) };
  }

  const keep = () => (on ? write('queue', queue) : Promise.resolve());

  function push(name, props) {
    queue.push({ name, day: today(), session, ...(config.idKind === 'install' ? { install } : {}), props });
    while (queue.length > MAX_QUEUE) {
      // a lost test event would bend a result, so the others go first
      const at = queue.findIndex((e) => !TEST_EVENTS.includes(e.name));
      queue.splice(Math.max(0, at), 1);
    }
  }

  // true when it was counted. Never throws, so a wrong call cannot break the game.
  function track(name, props = {}) {
    if (!on || session === null || !fitsPlan(config.plan, name, props)) return false;
    push(name, props);
    for (const t of tests) {
      if (t.goal !== name || !t.mine.told) continue;
      const day = Math.round((Date.parse(today()) - Date.parse(t.mine.joined)) / DAY);
      if (day < 0 || day > t.windowDays) continue;
      const cents = Number.isInteger(props.cents) ? props.cents : 0;
      if (t.mine.done && cents === 0) continue;
      push('test_goal', { test: t.id, group: t.mine.group, joined: t.mine.joined, first: !t.mine.done, cents });
      t.mine.done = true;
      read('tests').then((member) => write('tests', { ...member, [t.id]: t.mine }));
    }
    keep();
    return true;
  }

  // Sends what is waiting. Resolves to how many are left; nothing is lost when it fails.
  async function flush() {
    if (!on || !config.endpoint) return queue.length;
    sending ??= (async () => {
      try {
        while (on && (pending || queue.length > 0)) {
          if (!pending) {
            pending = { batch: randomId(), events: queue.splice(0, BATCH) };
            await write('pending', pending);
            await keep();
          }
          const res = await fetched(config.endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pending) });
          // 400: it will never be taken, so it must not block the rest
          if (!res.ok && res.status !== 400) break;
          pending = null;
          await forget('pending');
        }
      } catch { /* offline: next time */ } finally {
        sending = null;
      }
    })();
    await sending;
    return queue.length + (pending?.events.length ?? 0);
  }

  // The player's own switch. Off also throws away what was waiting, and the install id. The test groups
  // stay, on the device only, so that the game does not change under the player.
  async function setEnabled(value) {
    if (value) {
      await forget('off');
      on = config.enabled === true;
      return;
    }
    on = false;
    queue = [];
    pending = null;
    await write('off', true);
    for (const key of ['queue', 'pending']) await forget(key);
    install = randomId();
    await write('id', install);
  }

  return { start, track, flush, setEnabled, get: (key) => values[key], get enabled() { return on; } };
}
