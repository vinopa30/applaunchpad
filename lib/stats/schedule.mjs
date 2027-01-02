// The macOS file that starts the daily run. It is only written here: switching it on is the owner's.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const LABEL = 'local.storelaunch.stats';

const xml = (text) => String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const shell = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

// launchd starts a missed run when the Mac wakes, which cron does not.
export function plist({ node, script, root, hour, minute }) {
  const args = [node, script, 'collect', '--root', root, '--page'];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
  <key>StandardOutPath</key><string>${xml(path.join(root, 'daily.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(path.join(root, 'daily.log'))}</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
`;
}

export function writeSchedule({ root, script, node = process.execPath, at = '18:30' }) {
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(at);
  if (!time) throw new Error(`not a time: "${at}" (like 18:30)`);
  const file = path.join(root, `${LABEL}.plist`);
  mkdirSync(root, { recursive: true });
  writeFileSync(file, plist({ node, script, root, hour: Number(time[1]), minute: Number(time[2]) }));
  const target = `"$HOME/Library/LaunchAgents/${LABEL}.plist"`;
  return {
    written: file, at, loaded: false,
    install: `mkdir -p "$HOME/Library/LaunchAgents" && cp ${shell(file)} ${target} && launchctl bootstrap gui/$(id -u) ${target}`,
    remove: `launchctl bootout gui/$(id -u)/${LABEL}; rm ${target}`,
    tryNow: `launchctl kickstart gui/$(id -u)/${LABEL}`,
  };
}
