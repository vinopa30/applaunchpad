// The stand-in game's `detect`: reads build-settings.json in the app folder (see lib/adapter.mjs).
import { readFileSync } from 'node:fs';

try {
  const build = JSON.parse(readFileSync('build-settings.json', 'utf8'));
  console.log(JSON.stringify({
    apple: build.devices.apple,
    play: build.devices.play,
    orientation: build.orientation,
    layoutSize: build.layoutSize,
    bundle: build.bundle,
    notes: [`version ${build.version}, build ${build.build}`],
  }));
} catch (err) {
  console.error(`sample detect: ${err.message}`);
  process.exit(1);
}
