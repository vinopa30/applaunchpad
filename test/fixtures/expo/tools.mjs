// Stand-ins for xcrun, adb and emulator, and for an app that uses the kit. What they are asked is written to
// calls.txt in STAND_IN; what the "screen" shows is kept there too. STAND_IN_FAULT makes one thing go wrong.
import { spawn } from 'node:child_process';
import {
  appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const [tool, ...args] = process.argv.slice(2);
const dir = process.env.STAND_IN;
const fault = process.env.STAND_IN_FAULT ?? '';
const at = (name) => path.join(dir, name);
const read = (name) => (existsSync(at(name)) ? JSON.parse(readFileSync(at(name), 'utf8')) : null);
function write(name, value) {
  writeFileSync(at(`${name}.part`), JSON.stringify(value));
  renameSync(at(`${name}.part`), at(name));
}
// small screens keep the tests quick
const SIMULATORS = {
  Phone: { family: 'iPhone', w: 320, h: 640, scale: 3 },
  Tablet: { family: 'iPad', w: 480, h: 640, scale: 2 },
};

function fill(picture, { x, y, w, h }, colour) {
  for (let py = Math.max(0, y); py < Math.min(picture.h, y + h); py++) {
    for (let px = Math.max(0, x); px < Math.min(picture.w, x + w); px++) colour.forEach((v, i) => { picture.data[(py * picture.w + px) * 4 + i] = v; });
  }
}

async function screen({ w, h }) {
  let step = read('shown.json');
  // the screen can lag behind what the app says
  if (fault === 'lag' && step && !existsSync(at(`lagged-${step.step}`))) {
    write(`lagged-${step.step}`, 1);
    step = read('before.json');
  }
  const picture = { w, h, data: Buffer.alloc(w * h * 4, 255) };
  if (step) {
    fill(picture, { x: 0, y: 0, w, h }, [255, 0, 255, 255]);
    if (step.scene) {
      const box = step.stage ?? { x: 0, y: 0, w, h };
      fill(picture, fault === 'short' ? { ...box, h: box.h - 1 } : box, [20, 56, 44, 255]);
      fill(picture, { x: box.x + 10 + Math.round(step.t * 30), y: box.y + 20, w: 20, h: 20 }, [255, 213, 74, 255]);
    }
    if (step.marker && fault !== 'dialog') {
      const { x, y, cell, bits } = step.marker;
      [...bits].forEach((bit, i) => fill(picture, { x: x + i * cell, y, w: cell, h: cell }, bit === '1' ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    }
  }
  const png = sharp(picture.data, { raw: { width: w, height: h, channels: 4 } });
  // a simulator's picture is upright also when the app is on its side
  return (fault === 'sideways' ? png.rotate(90) : png).png().toBuffer();
}

// The app: asks for a step, shows it, says so.
async function app(link, window) {
  const control = new URL(link).searchParams.get('control');
  let answer = { step: 0, scenes: ['orbit'] };
  for (;;) {
    const reply = await fetch(control, { method: 'POST', body: JSON.stringify(answer) });
    const step = await reply.json();
    if (step.done) return;
    if (step.scene === 'crash') return;
    if (step.scene === 'missing') {
      answer = { step: step.step, error: 'the app has no scene "missing"' };
      continue;
    }
    if (read('shown.json')) write('before.json', read('shown.json'));
    write('shown.json', step);
    answer = { step: step.step, stage: step.stage ?? { x: 0, y: 0, ...window } };
  }
}

function openApp(link, window) {
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'app', link, JSON.stringify(window)], { detached: true, stdio: 'ignore' }).unref();
}

const tools = {
  app: () => app(args[0], JSON.parse(args[1])),

  async xcrun() {
    const [what, ...rest] = args;
    if (what === 'plutil') {
      const { w, h, scale } = SIMULATORS[/types\/(\w+)/.exec(rest.at(-1))[1]];
      return JSON.stringify({ mainScreenWidth: w, mainScreenHeight: h, mainScreenScale: scale });
    }
    const device = read('simulator.json');
    const size = () => (fault === 'sideways' ? { w: device.h, h: device.w } : device);
    switch (rest[0]) {
      case 'list': {
        const types = Object.entries(SIMULATORS).map(([name, { family }]) => ({
          identifier: name, name, productFamily: family, bundlePath: `/types/${name}`,
        }));
        return JSON.stringify({ runtimes: [
          { isAvailable: true, platform: 'iOS', version: '9.3', identifier: 'old', supportedDeviceTypes: [] },
          { isAvailable: true, platform: 'iOS', version: '26.5', identifier: 'ios-new', supportedDeviceTypes: types },
        ] });
      }
      case 'create':
        write('simulator.json', SIMULATORS[rest[2]]);
        return 'MADE-HERE\n';
      case 'bootstatus':
        if (fault === 'boot') throw new Error('Unable to boot the device');
        return '';
      case 'openurl':
        rmSync(at('shown.json'), { force: true });
        if (fault !== 'deaf') openApp(rest[2], { w: size().w, h: size().h });
        return '';
      case 'io':
        writeFileSync(rest.at(-1), await screen(size()));
        return '';
      default:
        return '';
    }
  },

  async adb() {
    const phone = read('phone.json') ?? { size: '1080x2400', density: '420', was: '900x1600', on: fault !== 'cold' };
    const given = args[0] === '-s' ? args.slice(2) : args;
    const command = given.slice(1).join(' ');
    const now = () => (phone.now ?? phone.was).split('x').map(Number);
    if (given[0] === 'devices') return `List of devices attached\n${phone.on ? 'emulator-5554\tdevice\n' : ''}R3CT-real\tdevice\n`;
    if (command === 'kill') write('killed', true);
    if (given[0] === 'emu') return 'Test_Phone\nOK\n';
    if (given[0] === 'exec-out') return screen({ w: now()[0], h: now()[1] });
    if (given[0] !== 'shell') return '';
    const change = /^wm (size|density) (\S+)$/.exec(command);
    if (change) write('phone.json', { ...phone, ...(change[1] === 'size' ? { now: change[2] } : {}) });
    if (command === 'wm size') return `Physical size: ${phone.size}\nOverride size: ${phone.was}\n`;
    if (command === 'wm density') return `Physical density: ${phone.density}\n`;
    if (command === 'getprop sys.boot_completed') return '1\n';
    if (command.startsWith('settings get')) return command.endsWith('sysui_demo_allowed') ? 'null\n' : '3\n';
    if (command.startsWith('am start')) {
      rmSync(at('shown.json'), { force: true });
      openApp(/-d '([^']+)'/.exec(command)[1], { w: now()[0], h: now()[1] });
    }
    return '';
  },

  // runs until it is told to stop
  async emulator() {
    for (let i = 0; i < 300 && !existsSync(at('killed')); i++) await new Promise((done) => { setTimeout(done, 100); });
  },
};

if (tool !== 'app') appendFileSync(at('calls.txt'), `${tool} ${args.join(' ')}\n`);
try {
  const said = await tools[tool]();
  if (said) process.stdout.write(said);
} catch (err) {
  if (tool !== 'app') console.error(err.message);
  process.exitCode = 1;
}
