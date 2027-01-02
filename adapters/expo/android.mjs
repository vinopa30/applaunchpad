// An Android emulator, through `adb`. Real devices are refused: its screen size is changed during the shoot.
// Everything changed is put back, and only an emulator started here is stopped here.
import { spawn } from 'node:child_process';
import { pause, run, runNow } from './run.mjs';

const adbPath = () => process.env.STORESHOOT_ADB ?? 'adb';
const SERIAL = /^emulator-\d+$/;
const PORTS = Array.from({ length: 64 }, (_, i) => 5554 + i * 2);
const BOOT_MS = 5 * 60 * 1000;
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const DEMO = 'am broadcast -a com.android.systemui.demo -e command';

async function running() {
  const list = (await run(adbPath(), ['devices'])).toString();
  return list.split('\n').map((line) => line.split(/\s+/)).filter(([serial, state]) => SERIAL.test(serial) && state === 'device')
    .map(([serial]) => serial);
}

// The serial number to use, and how to stop it when it was started here.
async function findEmulator({ avd, serial }, onMade) {
  const there = await running();
  if (serial) {
    if (!SERIAL.test(serial)) throw new Error(`"${serial}" is not an emulator; a real device is never used`);
    if (!there.includes(serial)) throw new Error(`the emulator ${serial} is not running`);
    return serial;
  }
  if (!avd) throw new Error('the profile\'s adapter.expo.android names no "avd" (or the "serial" of a running emulator)');
  for (const one of there) {
    const name = (await run(adbPath(), ['-s', one, 'emu', 'avd', 'name'])).toString().split('\n')[0].trim();
    if (name === avd) return one;
  }
  const port = PORTS.find((p) => !there.includes(`emulator-${p}`));
  const own = `emulator-${port}`;
  const child = spawn(process.env.STORESHOOT_EMULATOR ?? 'emulator',
    ['-avd', avd, '-port', String(port), '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot-save'], { stdio: 'ignore' });
  child.unref(); // a slow end of the emulator must not keep the shoot waiting
  let ended = null;
  child.on('error', (err) => { ended = err.code === 'ENOENT' ? 'there is no "emulator" command on this machine' : err.message; });
  child.on('exit', (code) => { ended ??= `the emulator ended by itself (${code})`; });
  onMade(() => {
    const problem = ended === null ? runNow(adbPath(), ['-s', own, 'emu', 'kill']) : null;
    if (problem) child.kill();
    return [];
  });
  const until = Date.now() + BOOT_MS;
  while (Date.now() < until) {
    if (ended) throw new Error(ended);
    const booted = await run(adbPath(), ['-s', own, 'shell', 'getprop sys.boot_completed'], { ms: 10000 }).catch(() => '');
    if (booted.toString().trim() === '1') return own;
    await pause(1000);
  }
  throw new Error(`the emulator "${avd}" did not start within ${BOOT_MS / 60000} minutes`);
}

// What to run to put the screen and the settings back as they are now.
async function restoreCommands(shell) {
  const commands = [];
  for (const what of ['size', 'density']) {
    const now = await shell(`wm ${what}`);
    if (!/Physical/.test(now)) throw new Error(`cannot read the emulator's screen ${what}, so it is not changed`);
    commands.push(`wm ${what} ${/Override \w+: *(\S+)/.exec(now)?.[1] ?? 'reset'}`);
  }
  for (const name of ['sysui_demo_allowed', 'stay_on_while_plugged_in']) {
    const now = await shell(`settings get global ${name}`);
    commands.push(now === 'null' ? `settings delete global ${name}` : `settings put global ${name} ${quoted(now)}`);
  }
  // demo mode has to go while it is still allowed
  return [`${DEMO} exit`, ...commands];
}

export async function openEmulator({ android, packageName, apk, port, onMade }) {
  const serial = await findEmulator(android, onMade);
  const adb = (args, options) => run(adbPath(), ['-s', serial, ...args], options);
  const shell = async (command) => (await adb(['shell', command])).toString().trim();

  const back = await restoreCommands(shell);
  onMade(() => [
    ...back.map((command) => [command, runNow(adbPath(), ['-s', serial, 'shell', command])]),
    ['reverse', runNow(adbPath(), ['-s', serial, 'reverse', '--remove', `tcp:${port}`])],
  ].filter(([what, problem]) => problem && what.startsWith('wm')).map(([what, problem]) => `on ${serial}, "${what}" failed, so its screen is still changed: ${problem}`));

  await adb(['install', '-r', '-t', apk], { ms: 5 * 60 * 1000 });
  await adb(['reverse', `tcp:${port}`, `tcp:${port}`]);
  await shell('settings put global stay_on_while_plugged_in 7');
  await shell('settings put global sysui_demo_allowed 1');

  return {
    async resize({ w, h }, density) {
      await shell(`wm size ${w}x${h}`);
      await shell(`wm density ${density}`);
      for (const command of ['enter', 'clock -e hhmm 0941', 'battery -e level 100 -e plugged false',
        'network -e wifi show -e level 4', 'notifications -e visible false']) await shell(`${DEMO} ${command}`);
    },
    async launch(link) {
      await shell(`am force-stop ${packageName}`);
      await shell(`am start -W -a android.intent.action.VIEW -d ${quoted(link)} ${packageName}`);
    },
    screenshot: () => adb(['exec-out', 'screencap', '-p']),
  };
}
