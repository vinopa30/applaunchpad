// Builds the site into store/site/rounds/<id>/build/: public/ is what readers get, api/ is the counter, and
// vercel.json holds the headers. No framework and no build step at the host: what is here is what is served.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appPaths } from '../paths.mjs';
import { loadProfile } from '../profile.mjs';
import { createRound, latestRound, listRounds, loadRound, roundDir, setRound } from '../rounds.mjs';
import { siteFacts } from './facts.mjs';
import { hashOf, readFiles } from './files.mjs';
import { pages } from './pages.mjs';
import { makeMedia } from './pictures.mjs';
import { FONT_TYPES, styleSheet } from './style.mjs';

export const PHASES = Object.freeze(['started', 'built', 'checked', 'previewed', 'asked', 'live']);
export const LEGAL_NOTE = 'The privacy and support text was drafted from the profile. It was not reviewed by a lawyer.';

const asset = (name) => new URL(`./assets/${name}`, import.meta.url);

// Nothing may be loaded from elsewhere, run inline, be framed or take a form.
export const CSP = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// https://vercel.com/docs/project-configuration/vercel-json
const HOST_CONFIG = {
  $schema: 'https://openapi.vercel.sh/vercel.json',
  framework: null,
  buildCommand: null,
  installCommand: null,
  outputDirectory: 'public',
  cleanUrls: true,
  trailingSlash: false,
  headers: [{
    source: '/(.*)',
    headers: Object.entries({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), geolocation=(), microphone=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
    }).map(([key, value]) => ({ key, value })),
  }],
};

export const buildDir = (appDir, id) => path.join(roundDir(appDir, 'site', id), 'build');

// The brand font goes on the web only when the owner named a file for it: a font's licence for an app or a
// picture often does not cover that.
function webFont(appDir, profile, out) {
  const named = profile.site?.webFont;
  if (named === undefined) return null;
  const { root } = appPaths(appDir);
  const file = path.resolve(root, named);
  if (path.relative(root, file).startsWith('..') || !existsSync(file)) throw new Error(`site.webFont is not a file in the app's folder: ${named}`);
  const type = path.extname(file).toLowerCase();
  if (!FONT_TYPES.includes(type)) throw new Error(`site.webFont must be ${FONT_TYPES.join(', ')}: ${named}`);
  copyFileSync(file, path.join(out, `brand${type}`));
  return `brand${type}`;
}

// The unfinished round, or the newest one. id names one.
export function siteRound(appDir, id) {
  const found = id ? loadRound(appDir, 'site', id) : latestRound(appDir, 'site') ?? listRounds(appDir, 'site').slice(-1).map((r) => loadRound(appDir, 'site', r))[0];
  if (!found) throw new Error('no site has been built yet (sl-site build)');
  return found;
}

// Builds into the unfinished round, or a new one. The old build is replaced only when the new one is whole.
export async function buildSite(appDir, { today, fresh = false }) {
  const profile = loadProfile(appDir);
  const facts = siteFacts(appDir);
  const open = fresh ? null : latestRound(appDir, 'site');
  const round = open ?? createRound(appDir, 'site', { phases: [...PHASES], today });
  const dir = buildDir(appDir, round.id);
  const temp = `${dir}.making`;
  rmSync(temp, { recursive: true, force: true });
  let media;
  try {
    const out = path.join(temp, 'public');
    mkdirSync(out, { recursive: true });
    mkdirSync(path.join(temp, 'api'));
    media = await makeMedia(appDir, { profile, colours: facts.colours, out });
    for (const [name, text] of Object.entries(pages(facts, media, { today }))) writeFileSync(path.join(out, name), text);
    writeFileSync(path.join(out, 'site.css'), styleSheet(facts.colours, { font: webFont(appDir, profile, out) }));
    copyFileSync(asset('site.js'), path.join(out, 'site.js'));
    writeFileSync(path.join(temp, 'api', 'count.mjs'), readFileSync(asset('count.mjs'), 'utf8').replace('__SITE__', () => facts.project));
    writeFileSync(path.join(temp, 'vercel.json'), `${JSON.stringify(HOST_CONFIG, null, 2)}\n`);
    rmSync(dir, { recursive: true, force: true });
    renameSync(temp, dir);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  const files = readFiles(dir);
  const hash = hashOf(files);
  setRound(appDir, 'site', round.id, { phase: 'built', data: { hash, base: facts.base, builtOn: today } });

  const notes = [LEGAL_NOTE];
  if (!media.video) notes.push('There is no promo video in the library, so the site has none.');
  for (const g of media.shots) if (g.from !== 'library') notes.push(`The ${g.device} pictures are the store screenshots, with their captions drawn in: the library has no clean stills for a ${g.device}.`);
  if (facts.collects.length === 0) notes.push('The privacy page says the app collects nothing, because the profile lists nothing under "collects".');
  if (facts.stores.apple?.url && !facts.providerToken) notes.push('The App Store button has no campaign tag: Apple counts one only with the account\'s provider token (site.appleProviderToken).');
  for (const change of facts.colours.adjusted) notes.push(`Colour changed to be readable: ${change}.`);
  return {
    round: round.id, dir, hash, address: facts.base, files: files.length, bytes: files.reduce((n, f) => n + f.bytes.length, 0),
    pages: ['/', '/privacy', '/support', '/press'],
    storeButtons: Object.fromEntries(Object.entries(facts.stores).map(([s, v]) => [s, v.url ?? 'not on sale yet: "Coming to"'])),
    pictures: media.shots.map((g) => ({ device: g.device, from: g.from, alts: g.shots.map((s) => s.alt) })),
    notes,
  };
}

// The build as it is on disk now, whatever the round says about it.
export function currentBuild(appDir, round) {
  const files = readFiles(buildDir(appDir, round.id));
  if (files.length === 0) throw new Error(`site round ${round.id} has no built files (sl-site build)`);
  return { files, hash: hashOf(files) };
}
