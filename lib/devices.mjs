// Which devices an app supports, in the order everything is planned, shot and shown: main target first.
import { STORES } from './run-record.mjs';

const DEVICES = ['phone', 'tablet'];
const STORE_NAMES = { apple: 'Apple', play: 'Play' };

const mainFirst = (main) => [main, ...DEVICES.filter((d) => d !== main)];
const plural = (devices) => devices.map((d) => `${d}s`).join(' and ');

// slotsFor(store, device, orientation) is handed in (lib/specs.mjs has the real one).
export function orderedSlots(profile, slotsFor, stores = STORES) {
  const unknown = stores.find((s) => !STORES.includes(s));
  if (unknown !== undefined) throw new Error(`unknown store "${unknown}" (use ${STORES.join(' or ')})`);
  const slots = [];
  const notes = [];
  for (const store of stores) {
    for (const device of mainFirst(profile.devices.mainTarget)) {
      if (profile.devices[store].includes(device)) {
        slots.push(...slotsFor(store, device, profile.orientation));
      } else {
        notes.push({ store, device, text: 'not supported, by choice' });
      }
    }
  }
  return { slots, notes };
}

// What the build allows against what the profile confirms: one plain line for each difference.
// detected is {apple: [devices], play: [devices], orientation}.
export function mismatch(profile, detected) {
  const lines = [];
  for (const store of STORES) {
    const name = STORE_NAMES[store];
    const confirmed = DEVICES.filter((d) => profile.devices[store].includes(d));
    const built = detected?.[store];
    // nothing detected must not read as "all is well"
    if (!Array.isArray(built)) {
      lines.push(`${name}: what the build installs on was not detected`);
      continue;
    }
    const extra = DEVICES.filter((d) => built.includes(d) && !confirmed.includes(d));
    const missing = confirmed.filter((d) => !built.includes(d));
    if (extra.length > 0) {
      const says = confirmed.length > 0 ? `${plural(confirmed)} only` : 'no devices';
      lines.push(`${name}: the build installs on ${plural(extra)} while the profile confirms ${says}`);
    }
    if (missing.length > 0) {
      lines.push(`${name}: the profile confirms ${plural(missing)} but the build does not install on them`);
    }
  }
  if (!detected?.orientation) {
    lines.push('the orientation of the build was not detected');
  } else if (detected.orientation !== profile.orientation) {
    lines.push(`the build is ${detected.orientation} while the profile says ${profile.orientation}`);
  }
  return lines;
}
