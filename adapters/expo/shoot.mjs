// The Expo adapter's `shoot` (the contract is in lib/adapter.mjs). Runs in the app folder: builds the app in
// shoot mode, opens it on a simulator or emulator, and takes one picture for each step of a fixed clock.
// What it needs to know comes from the profile's adapter.expo block; see README.md.
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadProfile } from '../../lib/profile.mjs';
import { writeJsonAtomic } from '../../lib/run-record.mjs';
import { openEmulator } from './android.mjs';
import { startControl } from './control.mjs';
import { listSimulators, openSimulator } from './ios.mjs';
import {
  MARKER, boxProblem, decode, markerAt, save, shows,
} from './picture.mjs';
import { BAND, planShoot } from './plan.mjs';

const FPS = 30;
const XCODE = '/Applications/Xcode.app/Contents/Developer';
// a cold start on a simulator that has only just booted is slow
const HELLO_MS = Number(process.env.STORESHOOT_HELLO_MS ?? 120000);
// how long the app may take over one step, and the screen over showing it
const STEP_MS = Number(process.env.STORESHOOT_STEP_MS ?? 30000);
const WRITES = 4;

const say = (text) => console.error(`expo shoot: ${text}`);
const seconds = (from) => (Date.now() - from) / 1000;

// Something wrong with one picture only: the app is fine and the next one can go on.
class SceneError extends Error {}

function settings(app) {
  const profile = loadProfile(app);
  const expo = profile.adapter.expo;
  if (!expo || typeof expo !== 'object') throw new Error('the profile has no adapter.expo block (see adapters/expo/README.md)');
  if (!/^[a-z][a-z0-9+.-]*$/i.test(expo.scheme ?? '')) throw new Error('the profile\'s adapter.expo needs "scheme", the app\'s own link scheme');
  const { ios, android } = expo;
  if (!ios && !android) throw new Error('the profile\'s adapter.expo needs an "ios" or an "android" block');
  if (ios && !ios.app) throw new Error('the profile\'s adapter.expo.ios needs "app", the simulator build (.app)');
  if (android && !android.apk) throw new Error('the profile\'s adapter.expo.android needs "apk", the build to install');
  return { profile, scheme: expo.scheme, ios, android };
}

// Runs the app's own build command, with the flag that switches the kit on.
function build(app, command, log) {
  mkdirSync(path.dirname(log), { recursive: true });
  const from = Date.now();
  const to = openSync(log, 'w');
  const { status } = spawnSync('/bin/sh', ['-c', command], {
    cwd: app, stdio: ['ignore', to, to], env: { ...process.env, EXPO_PUBLIC_STORESHOOT: '1', CI: '1' },
  });
  closeSync(to);
  if (status !== 0) {
    const line = readFileSync(log, 'utf8').split('\n').find((l) => /error/i.test(l))?.trim();
    throw new Error(`the build command failed (${status}): ${line ?? 'it names no error'} (all of it is in ${log})`);
  }
  say(`built in ${seconds(from).toFixed(0)} s`);
}

// One app on one screen.
class Session {
  constructor({ control, device, link, canvas }) {
    Object.assign(this, { control, device, link, canvas, turn: 0, count: 0, take: 0 });
  }

  // Shows one step and resolves once the app says that it is on the screen.
  async show(more) {
    this.count += 1;
    const step = {
      step: this.count, take: `take ${this.take}`, scene: null, settings: {}, interface: 'on', t: 0, stage: null, marker: null, ...more,
    };
    const answer = await this.control.ask(step, STEP_MS);
    if (answer.error) throw new SceneError(answer.error);
    return answer;
  }

  // Takes pictures until one passes. What the app says and what the screen shows can be a moment apart.
  async photograph(good, why) {
    const until = Date.now() + STEP_MS;
    do {
      const picture = await decode(await this.device.screenshot(), this.turn);
      if (good(picture)) return picture;
    } while (Date.now() < until);
    throw new Error(why);
  }

  middle() {
    return [Math.floor((this.canvas.w - MARKER.w) / 2), Math.floor((this.canvas.h - MARKER.h) / 2)];
  }

  // Opens the app and finds out which way up the pictures come: a simulator's are always upright.
  async open() {
    const hello = this.control.hello(HELLO_MS);
    hello.catch(() => {}); // when launching fails first, that is the error to report
    await this.device.launch(this.link);
    await hello;
    const marker = markerAt(...this.middle(), this.count + 1);
    const { stage } = await this.show({ marker });
    const { w, h } = this.canvas;
    if (stage.w !== w || stage.h !== h) {
      throw new Error(`the app's window is ${stage.w}x${stage.h} and not ${w}x${h} (is it locked to the profile's orientation, and made for this device?)`);
    }
    this.turn = 0;
    let found = null;
    await this.photograph((picture) => {
      const turns = picture.w === w && picture.h === h ? [0, 180] : picture.w === h && picture.h === w ? [90, 270] : [];
      if (!turns.length) throw new Error(`the screen gives pictures of ${picture.w}x${picture.h}, not ${w}x${h}`);
      found = turns.find((turn) => shows(...markerIn(picture, marker, turn))) ?? null;
      return found !== null;
    }, 'the app is not in front on the screen (a system question over it?)');
    this.turn = found;
  }

  async still(item, file) {
    const t = startOf(item);
    const scene = { scene: item.scene, settings: item.settings, interface: item.interface, t, stage: item.stage };
    if (item.stage) {
      await save(await this.boxed(scene), item.stage, file);
      return;
    }
    // over the whole screen there is no room for the marker: seen once, then taken away
    const marker = markerAt(...this.middle(), this.count + 1);
    const { stage } = await this.show({ ...scene, marker });
    if (stage.w !== item.w || stage.h !== item.h) throw new SceneError(`the app drew ${stage.w}x${stage.h}, expected ${item.size}`);
    await this.photograph((picture) => shows(picture, marker), 'the screen does not show the scene');
    await this.show(scene);
    const picture = await this.photograph((p) => !shows(p, marker), 'the marker stays on the screen');
    if (`${picture.w}x${picture.h}` !== item.size) throw new SceneError(`the picture is ${picture.w}x${picture.h}, expected ${item.size}`);
    await save(picture, null, file);
  }

  // A scene in a box, with its marker just above it.
  async boxed(scene) {
    const box = scene.stage;
    const marker = markerAt(box.x, box.y - BAND + 8, this.count + 1);
    const { stage } = await this.show({ ...scene, marker });
    if (['x', 'y', 'w', 'h'].some((k) => stage[k] !== box[k])) {
      throw new SceneError(`the app drew ${stage.w}x${stage.h} at ${stage.x},${stage.y}, expected ${box.w}x${box.h} at ${box.x},${box.y}`);
    }
    const picture = await this.photograph((p) => shows(p, marker), 'the screen does not show the scene');
    const problem = boxProblem(picture, box);
    if (problem) throw new SceneError(problem);
    return picture;
  }

  async frames(item, folder) {
    mkdirSync(folder, { recursive: true });
    const from = Date.now();
    const writing = new Set();
    for (let i = 0; i < item.frames; i += 1) {
      const picture = await this.boxed({
        scene: item.scene, settings: item.settings, interface: item.interface, t: startOf(item) + i / FPS, stage: item.stage,
      });
      // written while the app goes on to the next frame
      const write = save(picture, item.stage, path.join(folder, `${String(i + 1).padStart(5, '0')}.png`));
      writing.add(write);
      write.then(() => writing.delete(write), () => {});
      if (writing.size >= WRITES) await Promise.race(writing);
      if ((i + 1) % 100 === 0) say(`${item.path}: ${i + 1} of ${item.frames} frames, ${(seconds(from) / (i + 1)).toFixed(2)} s each`);
    }
    await Promise.all(writing);
    say(`${item.path}: ${item.frames} frames in ${seconds(from).toFixed(0)} s`);
  }
}

// settings.t is the time in the scene at which the picture is taken, or the video begins
const startOf = ({ settings: { t } }) => (typeof t === 'number' && t >= 0 ? t : 0);

// The marker's place as it is in a picture that still has to be turned clockwise by `turn`.
function markerIn(picture, marker, turn) {
  if (turn === 0) return [picture, marker];
  const { w, h, data } = picture;
  const sideways = turn !== 180;
  const view = { w: sideways ? h : w, h: sideways ? w : h, data: null };
  const source = { 90: (x, y) => [y, h - 1 - x], 180: (x, y) => [w - 1 - x, h - 1 - y], 270: (x, y) => [w - 1 - y, x] }[turn];
  // only the marker's own rows are turned
  view.data = Buffer.alloc(view.w * (marker.y + marker.cell) * 3);
  for (let y = marker.y; y < marker.y + marker.cell; y += 1) {
    for (let x = marker.x; x < marker.x + MARKER.w; x += 1) {
      const [sx, sy] = source(x, y);
      data.copy(view.data, (y * view.w + x) * 3, (sy * w + sx) * 3, (sy * w + sx) * 3 + 3);
    }
  }
  return [view, marker];
}

async function shootItems(session, items, out, results) {
  let open = false;
  let misses = 0;
  for (const item of items) {
    const { id, scene, size, kind, frames } = item;
    const to = path.join(out, item.path);
    try {
      if (!open) {
        if (misses >= 2) throw new Error('the app could not be opened twice in a row, so this was not tried');
        misses += 1;
        await session.open();
        open = true;
        misses = 0;
      }
      session.take += 1;
      mkdirSync(path.dirname(to), { recursive: true });
      if (kind === 'still') await session.still(item, to);
      else await session.frames(item, to);
      results.made.push({ id, scene, size, kind, path: item.path, ...(frames ? { frames } : {}) });
    } catch (err) {
      // the app may be gone or stuck: the next item opens it again
      if (!(err instanceof SceneError)) open = false;
      rmSync(to, { recursive: true, force: true });
      results.failed.push({ id, scene, size, reason: err.message });
      say(`${item.path} failed: ${err.message}`);
    }
  }
}

async function shootAll({ app, out, shotlist, config, temp, control, closers }) {
  const { profile, scheme, ios, android } = config;
  const { runtime, simulators } = ios ? await listSimulators() : { simulators: [] };
  const plan = planShoot(shotlist, {
    devices: profile.devices.apple, orientation: profile.orientation, simulators, ios: Boolean(ios), android: Boolean(android),
  });
  const results = { made: [], failed: plan.failed };
  const file = (given) => path.resolve(app, given);
  const link = `${scheme}://storeshoot?control=${encodeURIComponent(control.url)}`;

  for (const [platform, block, product] of [['ios', ios, ios?.app], ['android', android, android?.apk]]) {
    if (!plan.sessions.some((s) => s.platform === platform)) continue;
    if (block.build) build(app, block.build, path.join(out, 'logs', `build-${platform}.log`));
    if (!existsSync(file(product))) throw new Error(`there is no ${platform} build at ${file(product)}${block.build ? ' after the build command' : ' (adapter.expo has no build command for it)'}`);
  }

  let emulator = null;
  for (const { platform, device, canvas, density, items } of plan.sessions) {
    const mark = closers.length;
    const from = Date.now();
    const onMade = (close) => closers.push(close);
    try {
      let screen;
      if (platform === 'ios') {
        screen = await openSimulator({
          device, runtime, app: file(ios.app), bundleId: ios.bundleId ?? profile.ids.bundleId, scheme, temp, onMade,
        });
      } else {
        emulator ??= await openEmulator({
          android, packageName: android.packageName ?? profile.ids.packageName, apk: file(android.apk), port: control.port, onMade,
        });
        await emulator.resize(canvas, density);
        screen = emulator;
      }
      say(`${device?.name ?? 'the emulator'} at ${canvas.w}x${canvas.h} is ready after ${seconds(from).toFixed(0)} s`);
      await shootItems(new Session({ control, device: screen, link, canvas }), items, out, results);
    } catch (err) {
      say(`${device?.name ?? 'the emulator'} could not be used: ${err.message}`);
      results.failed.push(...items.map(({ id, scene, size }) => ({ id, scene, size, reason: err.message })));
    }
    // one simulator at a time: a second one costs memory and disk. The emulator stays for the next size.
    if (platform === 'ios') closeFrom(closers, mark);
  }
  return results;
}

// The latest first: an emulator gets its screen back before it is stopped.
function closeFrom(closers, mark = 0) {
  while (closers.length > mark) closers.pop()().forEach(say);
}

async function main() {
  const { values } = parseArgs({ options: { shotlist: { type: 'string' }, out: { type: 'string' } } });
  if (!values.shotlist || !values.out) throw new Error('usage: shoot.mjs --shotlist <file> --out <folder>');
  // the command-line tools alone have no simulators, and they are often the ones selected
  if (!process.env.DEVELOPER_DIR && existsSync(XCODE)) process.env.DEVELOPER_DIR = XCODE;
  const app = process.cwd();
  const config = settings(app);
  const shotlist = JSON.parse(readFileSync(values.shotlist, 'utf8'));

  const closers = [];
  const temp = mkdtempSync(path.join(os.tmpdir(), 'storeshoot-'));
  closers.push(() => { rmSync(temp, { recursive: true, force: true }); return []; });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      say(`stopped (${signal}); cleaning up`);
      closeFrom(closers);
      process.exit(1);
    });
  }
  const control = await startControl();
  try {
    const { made, failed } = await shootAll({ app, out: values.out, shotlist, config, temp, control, closers });
    writeJsonAtomic(path.join(values.out, 'shoot.json'), { adapter: 'expo', fps: FPS, made, failed });
    say(`${made.length} made, ${failed.length} failed`);
  } finally {
    control.close();
    closeFrom(closers);
  }
}

try {
  await main();
} catch (err) {
  console.error(`expo shoot error: ${err.message}`);
  process.exit(1);
}
