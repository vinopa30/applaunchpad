// The deep link that opens shoot mode: <scheme>://storeshoot?scene=..&t=..&interface=on|off
// No React in here, so that the toolkit's tests can run it as it is.

export type ShootLink = {
  scene: string | null;
  t: number;
  interface: 'on' | 'off';
  settings: Record<string, unknown>;
  // the toolkit's own address; with it, the toolkit says what to show, step by step
  control: string | null;
};

const LINK = /^[a-z][a-z0-9+.-]*:\/\/storeshoot\/?(?:\?(.*))?$/i;
// this machine only: a link must not be able to point the app at somebody's server
const CONTROL = /^http:\/\/localhost:\d{1,5}\/[\w-]+$/;

// null for any other link, which is the app's own business.
export function readLink(url: string | null): ShootLink | null {
  const found = LINK.exec(url ?? '');
  if (!found) return null;
  const given = new Map<string, string>();
  for (const pair of (found[1] ?? '').split('&')) {
    const at = pair.indexOf('=');
    if (at > 0) given.set(pair.slice(0, at), decode(pair.slice(at + 1)));
  }
  const t = Number(given.get('t') ?? 0);
  const control = given.get('control') ?? '';
  return {
    scene: given.get('scene') || null,
    t: Number.isFinite(t) && t >= 0 ? t : 0,
    interface: given.get('interface') === 'off' ? 'off' : 'on',
    settings: readSettings(given.get('settings')),
    control: CONTROL.test(control) ? control : null,
  };
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function readSettings(text: string | undefined): Record<string, unknown> {
  try {
    const value = JSON.parse(text ?? '{}');
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
