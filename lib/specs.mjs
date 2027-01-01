// The store facts and house values, all read from specs.json: no value is typed here.
import { readFileSync } from 'node:fs';

const ENTRIES = JSON.parse(readFileSync(new URL('../specs.json', import.meta.url), 'utf8')).entries;
const ORIENTATIONS = ['landscape', 'portrait'];
const DAY_MS = 86400000;

// Copies, so one caller cannot change the facts for the next.
const copy = (value) => structuredClone(value);

export function entries(kind) {
  return copy(kind === undefined ? ENTRIES : ENTRIES.filter((e) => e.kind === kind));
}

export function entry(id) {
  const found = ENTRIES.find((e) => e.id === id);
  if (!found) throw new Error(`specs.json has no entry "${id}"`);
  return copy(found);
}

function checkOrientation(orientation) {
  if (!ORIENTATIONS.includes(orientation)) {
    throw new Error(`unknown orientation "${orientation}" (use ${ORIENTATIONS.join(' or ')})`);
  }
}

// "<w>x<h>" with the long side across for landscape and up for portrait.
function turn(size, orientation) {
  const [short, long] = size.split('x').map(Number).sort((a, b) => a - b);
  return orientation === 'landscape' ? `${long}x${short}` : `${short}x${long}`;
}

// The slots to fill, in the order specs.json lists them.
export function slotsFor(store, device, orientation) {
  checkOrientation(orientation);
  const found = ENTRIES.filter((e) => e.kind === 'screenshot-slot' && e.store === store && e.device === device);
  if (!found.length) throw new Error(`specs.json has no screenshot slot for store "${store}", device "${device}"`);
  return found.map(({ id, size, min, max, required }) => (
    { id, store, device, size: turn(size, orientation), min, max, required }
  ));
}

export function limit(store, field) {
  const found = ENTRIES.find((e) => e.kind === 'text-limit' && e.store === store && e.field === field);
  if (!found) throw new Error(`specs.json has no text limit for store "${store}", field "${field}"`);
  const { max, unit, min } = found;
  return { max, unit, ...(min === undefined ? {} : { min }) };
}

// A cut preset with its encoding filled in. A preset that comes in both orientations
// has `sizes`; give the orientation to get the one `size`.
export function preset(name, orientation) {
  const found = ENTRIES.find((e) => e.kind === 'preset' && e.name === name);
  if (!found) throw new Error(`specs.json has no preset "${name}"`);
  const result = { ...copy(found), encoding: entry(found.encoding) };
  if (orientation !== undefined) {
    checkOrientation(orientation);
    result.size = found.sizes ? found.sizes[orientation] : turn(found.size, orientation);
    // a fixed-shape cut is never turned: a master is rendered in its own shape
    if (!found.sizes && result.size !== found.size) {
      throw new Error(`preset "${name}" is ${found.size} and has no ${orientation} form`);
    }
  }
  return result;
}

// Ids of dated entries checked more than `days` days before `today`. Undated ones are questions().
export function stale(today, days = 60) {
  const now = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(now)) throw new Error(`not a date: "${today}" (expected YYYY-MM-DD)`);
  return ENTRIES
    .filter((e) => e.checkedOn !== null && (now - Date.parse(`${e.checkedOn}T00:00:00Z`)) / DAY_MS > days)
    .map((e) => e.id);
}

export function questions() {
  return copy(ENTRIES.filter((e) => e.question));
}
