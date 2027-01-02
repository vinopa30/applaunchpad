// Which picture is taken on which screen. Nothing here starts anything.
import { entries } from '../../lib/specs.mjs';

const FPS = 30;
const STILLS = ['screenshot', 'icon'];
const FAMILIES = { phone: 'iPhone', tablet: 'iPad' };
// room above a box for the marker, in pixels
export const BAND = 32;
// Android's own bars lie over the app, so a box keeps clear of them
const ANDROID_BARS = 200;
// how wide an Android phone and a large tablet are, in Android's density-independent units
const ANDROID_WIDTH = { phone: 411, tablet: 800 };

const SLOTS = new Map(entries().filter((e) => ['screenshot-slot', 'preset'].includes(e.kind))
  .map((e) => [e.kind === 'preset' ? e.name : e.id, { store: e.store, device: e.device }]));

// { w, h } with the long side across for landscape and up for portrait.
export function turned({ w, h }, orientation) {
  const [short, long] = [w, h].sort((a, b) => a - b);
  return orientation === 'landscape' ? { w: long, h: short } : { w: short, h: long };
}

// One item for each file or frame folder; two slots of an entry with the same size are one.
export function itemsOf(shotlist) {
  return shotlist.scenes.flatMap((entry) => [...new Set(entry.sizes.map((s) => s.size))].map((size) => {
    const [w, h] = size.split('x').map(Number);
    const slots = entry.sizes.filter((s) => s.size === size).map((s) => SLOTS.get(s.slot) ?? {});
    const still = STILLS.includes(entry.use);
    return {
      id: entry.id,
      scene: entry.scene,
      size,
      w,
      h,
      kind: still ? 'still' : 'frames',
      path: still ? `stills/${entry.id}@${size}.png` : `frames/${entry.id}@${size}`,
      ...(still ? {} : { frames: Math.round(entry.seconds * FPS) }),
      interface: entry.interface,
      settings: entry.settings ?? {},
      // a screenshot shows the whole screen of a real device; everything else is a box of its own shape
      whole: entry.use === 'screenshot',
      stores: [...new Set(slots.map((s) => s.store))].filter((s) => s === 'apple' || s === 'play'),
      device: slots.find((s) => s.device)?.device ?? null,
    };
  }));
}

const centred = (item, canvas) => ({
  x: Math.floor((canvas.w - item.w) / 2), y: Math.floor((canvas.h - item.h) / 2), w: item.w, h: item.h,
});

function iosScreen(item, { devices, orientation, simulators, used }) {
  const canvasOf = (sim) => turned(sim, orientation);
  if (item.whole) {
    const found = simulators.find((sim) => canvasOf(sim).w === item.w && canvasOf(sim).h === item.h);
    if (!found) throw new Error(`no simulator on this machine has a ${orientation} screen of exactly ${item.size}`);
    return { device: found, canvas: canvasOf(found), stage: null };
  }
  // an app that is not made for tablets is blown up on one, so its boxes go on a phone
  const families = (devices.length ? devices : ['phone']).map((d) => FAMILIES[d]);
  const room = simulators.filter((sim) => families.includes(sim.family)
    && canvasOf(sim).w >= item.w && canvasOf(sim).h >= item.h + 2 * BAND);
  // fewer pixels to a point leaves the scene more points to lay out in; then a screen that is needed anyway
  const [best] = room.sort((a, b) => a.scale - b.scale || Number(used.has(b.type)) - Number(used.has(a.type)));
  if (!best) throw new Error(`no ${families.join(' or ')} simulator has room for ${item.size} in ${orientation}`);
  return { device: best, canvas: canvasOf(best), stage: centred(item, canvasOf(best)) };
}

function androidScreen(item, { orientation }) {
  const density = Math.round((Math.min(item.w, item.h) * 160) / ANDROID_WIDTH[item.device ?? 'phone']);
  if (item.whole) {
    const own = turned(item, orientation);
    if (own.w !== item.w || own.h !== item.h) throw new Error(`the app is ${orientation} and ${item.size} is not`);
    return { density, canvas: own, stage: null };
  }
  // the screen keeps the app's own orientation, whatever shape the box has
  let h = item.h + 2 * ANDROID_BARS;
  let w = item.w;
  if (orientation === 'landscape') w = Math.max(w, Math.ceil((h * 4) / 3));
  else h = Math.max(h, Math.ceil((w * 4) / 3));
  const canvas = { w: w + (w % 2), h: h + (h % 2) };
  return { density, canvas, stage: centred(item, canvas) };
}

// { sessions: [{ platform, canvas, device | density, items }], failed: [{ id, scene, size, reason }] }
// simulators: [{ type, name, family, w, h, scale }], the newest first. ios, android: what the profile sets up.
export function planShoot(shotlist, { devices, orientation, simulators, ios, android }) {
  const sessions = new Map();
  const failed = [];
  const used = new Set();
  const items = itemsOf(shotlist);
  // whole screens first: they decide which simulators are needed anyway
  const placed = new Map();
  for (const item of [...items].sort((a, b) => Number(b.whole) - Number(a.whole))) {
    try {
      const platform = item.stores.includes('apple') ? 'ios'
        : item.stores.includes('play') ? 'android'
          : ios ? 'ios' : 'android';
      if (!(platform === 'ios' ? ios : android)) {
        throw new Error(`it has to be shot on ${platform === 'ios' ? 'an iOS simulator' : 'an Android emulator'}, and the profile has no adapter.expo.${platform} block`);
      }
      const screen = platform === 'ios' ? iosScreen(item, { devices, orientation, simulators, used }) : androidScreen(item, { orientation });
      if (screen.device) used.add(screen.device.type);
      placed.set(item, { platform, ...screen });
    } catch (err) {
      failed.push({ id: item.id, scene: item.scene, size: item.size, reason: err.message });
    }
  }
  // in the shot list's own order, which has the main target first
  for (const item of items.filter((i) => placed.has(i))) {
    const { stage, ...screen } = placed.get(item);
    const key = screen.device?.type ?? `${screen.canvas.w}x${screen.canvas.h}@${screen.density}`;
    if (!sessions.has(key)) sessions.set(key, { ...screen, items: [] });
    sessions.get(key).items.push({ ...item, stage });
  }
  return { sessions: [...sessions.values()], failed };
}
