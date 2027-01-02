// iOS simulators, through `xcrun simctl`. Every simulator used is made here and deleted here; the ones that
// are already on the machine are never touched.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { run, runNow } from './run.mjs';

const xcrun = () => process.env.STORESHOOT_XCRUN ?? 'xcrun';
const simctl = (args, options) => run(xcrun(), ['simctl', ...args], options);
const STATUS_BAR = ['--time', '9:41', '--dataNetwork', 'wifi', '--wifiMode', 'active', '--wifiBars', '3',
  '--cellularMode', 'active', '--cellularBars', '4', '--batteryState', 'discharging', '--batteryLevel', '100'];
// "Full Screen Apps" in an iPad's Multitasking settings. With windows allowed, iPadOS draws a handle in the corner
// of every app. UNCONFIRMED: Apple documents no command for this; these are the keys its own Settings writes (iOS 26.5).
const NO_WINDOWS = ['SBChamoisWindowingEnabled', 'SBMedusaMultitaskingEnabled'];

// The newest iOS on this machine and the exact screen of every iPhone and iPad it can be, newest first.
export async function listSimulators() {
  const { runtimes } = JSON.parse(await simctl(['list', 'runtimes', '-j']));
  const [runtime] = runtimes.filter((r) => r.isAvailable && r.platform === 'iOS')
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
  if (!runtime) throw new Error('there is no iOS simulator runtime on this machine (Xcode, Settings, Components)');
  const types = runtime.supportedDeviceTypes.filter((t) => ['iPhone', 'iPad'].includes(t.productFamily));
  const simulators = await Promise.all(types.map(async (t) => {
    const file = path.join(t.bundlePath, 'Contents', 'Resources', 'profile.plist');
    const plist = JSON.parse(await run(xcrun(), ['plutil', '-convert', 'json', '-o', '-', file]));
    return {
      type: t.identifier, name: t.name, family: t.productFamily,
      w: plist.mainScreenWidth, h: plist.mainScreenHeight, scale: plist.mainScreenScale,
    };
  }));
  return { runtime: runtime.identifier, simulators };
}

// Makes, boots and prepares one simulator. onMade is called as soon as there is something to clean up.
export async function openSimulator({ device, runtime, app, bundleId, scheme, temp, onMade }) {
  const udid = (await simctl(['create', `storeshoot ${process.pid} ${device.name}`, device.type, runtime])).toString().trim();
  const close = () => [['shutdown', udid], ['delete', udid]]
    .map((args) => [args[0], runNow(xcrun(), ['simctl', ...args])])
    // one that never booted cannot be shut down, which is no fault; one that stays behind is
    .filter(([what, problem]) => what === 'delete' && problem).map(([, problem]) => `simulator ${udid} was not deleted: ${problem}`);
  onMade(close);
  await simctl(['bootstatus', udid, '-b'], { ms: 25 * 60 * 1000 });
  await simctl(['status_bar', udid, 'override', ...STATUS_BAR]);
  if (device.family === 'iPad') {
    for (const key of NO_WINDOWS) await simctl(['spawn', udid, 'defaults', 'write', 'com.apple.springboard', key, '-bool', 'false']);
  }
  await simctl(['install', udid, app], { ms: 5 * 60 * 1000 });
  await simctl(['get_app_container', udid, bundleId]).catch(() => {
    throw new Error(`the build at ${app} is not ${bundleId}`);
  });
  // without this iOS asks "Open in ...?" and waits for a tap; Expo's own command line does the same
  await simctl(['spawn', udid, 'defaults', 'write', 'com.apple.launchservices.schemeapproval',
    `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`, bundleId]);
  const file = path.join(temp, `${udid}.png`);
  return {
    async launch(link) {
      await simctl(['terminate', udid, bundleId]).catch(() => {}); // it need not be running
      await simctl(['openurl', udid, link]);
    },
    async screenshot() {
      // without the mask the corners are the app's own pixels and not black
      await simctl(['io', udid, 'screenshot', '--type=png', '--mask=ignored', file]);
      return readFileSync(file);
    },
  };
}
