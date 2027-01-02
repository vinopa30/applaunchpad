// Looks at a built site before anyone is asked about it: first the files as they are, then the pages in a
// real browser at phone and desktop width, with every address outside the site cut off.
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { loadProfile } from '../profile.mjs';
import { roundDir, setRound } from '../rounds.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { checkField } from '../validate-text.mjs';
import { currentBuild, siteRound, buildDir } from './build.mjs';
import { siteHome } from './facts.mjs';
import { readFiles } from './files.mjs';
import { fileFor, serveBuild } from './serve.mjs';

const CHROME = process.env.SL_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// what the readiness check, the stores and the press look for
export const WANTED = Object.freeze(['/', '/privacy', '/support', '/press']);
const SCREENS = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1440, height: 900 }];
const KB = 1024;
const MOST = { '.html': 120 * KB, '.css': 60 * KB, '.js': 20 * KB, '.webp': 700 * KB, '.jpg': 700 * KB, '.mp4': 30 * KB * KB, site: 200 * KB * KB };

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const plain = (text) => text.replace(/&(amp|lt|gt|quot|#39);/g, (_, n) => ENTITIES[n]);

// The tags of our own pages, which are always well formed: [{name, attrs}]
const tagsOf = (text) => [...text.matchAll(/<([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*>/g)].map((m) => ({
  name: m[1], attrs: Object.fromEntries([...m[2].matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], plain(a[2] ?? '')])),
}));

// Everything a reader or a search engine reads, one string for each piece of text.
function textsOf(text, tags) {
  const shown = text.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').split(/<[^>]+>/).map((t) => plain(t).trim());
  const named = tags.flatMap(({ name, attrs }) => [attrs.alt, attrs['aria-label'], attrs.title, name === 'meta' && !/url|image|viewport|color/.test(attrs.property ?? attrs.name ?? '') ? attrs.content : null]);
  return [...new Set([...shown, ...named].filter(Boolean))];
}

const AMOUNT = /(?:\p{Sc}|\b[A-Z]{3}\b)\s?(\d+(?:[.,]\d+)*)|(\d+(?:[.,]\d+)*)\s?(?:\p{Sc}|\b(?:USD|EUR|GBP|CAD|AUD|CHF|JPY)\b)/gu;
const FREE = /\b(?:for free|free (?:app|game|download|to (?:play|download|try|install))|(?:is|it's|totally|completely|100%) free|at no cost|free of charge)\b|^free\b/i;

// A price may be named only when the owner decided one, and then only that one.
export function priceProblems(text, { price }) {
  const decided = Boolean(price.decidedOn) && price.amount !== null;
  const known = decided ? [price.amount, ...price.products.map((p) => p.amount).filter((a) => a !== undefined)] : [];
  const out = [];
  for (const m of text.matchAll(AMOUNT)) {
    if (!decided) out.push(`names a price ("${m[0]}") and the owner has not decided one`);
    else if (!known.includes(Number((m[1] ?? m[2]).replace(/,(?=\d{3}\b)/g, '').replace(',', '.')))) out.push(`names the price "${m[0]}", which is not one the owner decided`);
  }
  if (FREE.test(text) && !(decided && price.amount === 0)) out.push(`says the app is free ("${text.slice(0, 80)}"), and the owner has not decided that`);
  return out;
}

// The store text rules (banned words, "for kids" wording) without the stores' length limits.
function wordProblems(text, profile) {
  const fields = [['apple', 'description'], ['play', 'fullDescription']].filter(([s]) => profile.devices[s].length > 0);
  return [...new Set(fields.flatMap(([store, field]) => checkField(store, field, text, profile).problems))].filter((p) => !/the limit is|needs at least/.test(p));
}

// The files alone; no browser.
export async function checkFiles(dir, profile) {
  const problems = [];
  const publicDir = path.join(path.resolve(dir), 'public');
  const { base } = siteHome(profile);
  const files = readFiles(dir);
  const pages = new Map(files.filter((f) => f.file.startsWith('public/') && f.file.endsWith('.html')).map((f) => {
    const name = f.file.slice('public/'.length, -'.html'.length);
    const text = f.bytes.toString('utf8');
    return [name === 'index' ? '/' : `/${name}`, { text, tags: tagsOf(text) }];
  }));
  for (const route of WANTED) if (!pages.has(route)) problems.push(`the page ${route} is missing`);
  if (!existsSync(path.join(dir, 'vercel.json'))) problems.push('vercel.json, which holds the security headers, is missing');

  const idsOf = (route) => pages.get(route)?.tags.map((t) => t.attrs.id).filter(Boolean) ?? [];
  const inside = (route, address) => {
    const [to, anchor] = address.split('#');
    const target = to === '' ? route : to;
    if (!fileFor(publicDir, target)) problems.push(`${route}: "${address}" leads to nothing`);
    else if (anchor && !idsOf(target).includes(anchor)) problems.push(`${route}: "${address}" names a place that is not on that page`);
  };
  for (const [route, { text, tags }] of pages) {
    const say = (p) => problems.push(`${route}: ${p}`);
    for (const { name, attrs } of tags) {
      const loaded = [attrs.src, attrs.poster, ...(attrs.srcset ?? '').split(',').map((s) => s.trim().split(' ')[0]), name === 'link' && attrs.rel !== 'canonical' ? attrs.href : null].filter(Boolean);
      for (const address of loaded) {
        if (address.startsWith('/') && !address.startsWith('//')) inside(route, address);
        else say(`loads "${address}" from outside the site`);
      }
      if (name === 'a') {
        const to = attrs.href ?? '';
        if (/^[/#]/.test(to) && !to.startsWith('//')) inside(route, to);
        else if (!/^mailto:[^\s]+@/.test(to) && !(attrs['data-store'] && /^https:\/\/(apps\.apple\.com|play\.google\.com)\//.test(to))) say(`links to "${to}", which is neither a page of the site nor one of the app's store pages`);
      }
      if (name === 'img' && !(Number(attrs.width) > 0 && Number(attrs.height) > 0)) say(`the picture ${attrs.src} has no size, so the page would jump`);
      if (name === 'img' && attrs.alt === undefined) say(`the picture ${attrs.src} has no alternative text`);
      if (name === 'video' && !attrs.poster) say('the video has no poster');
      if (attrs.style !== undefined || Object.keys(attrs).some((a) => /^on/.test(a))) say(`<${name}> has an inline style or script, which the security rules block`);
      if (name === 'meta' && attrs.property === 'og:image' && !(attrs.content.startsWith(`${base}/`) && fileFor(publicDir, attrs.content.slice(base.length)))) say(`the shared picture is not on ${base}`);
    }
    const canonical = tags.find((t) => t.name === 'link' && t.attrs.rel === 'canonical')?.attrs.href;
    if (!canonical?.startsWith(`${base}/`)) say(`was built for another address (${canonical ?? 'none'}), and the site's is ${base}: build again`);
    for (const need of ['description', 'viewport']) if (!tags.some((t) => t.name === 'meta' && t.attrs.name === need && t.attrs.content)) say(`has no ${need}`);
    if (!/<title>[^<]+<\/title>/.test(text)) say('has no title');
    for (const piece of textsOf(text, tags)) for (const p of [...wordProblems(piece, profile), ...priceProblems(piece, profile)]) say(p);
  }
  for (const f of files) {
    const type = path.extname(f.file);
    // the press downloads are originals and may be large
    if (MOST[type] && !f.file.startsWith('public/press/') && f.bytes.length > MOST[type]) problems.push(`${f.file} is ${Math.round(f.bytes.length / KB)} KB; at most ${MOST[type] / KB} KB`);
    if (type === '.css' && /url\(\s*["']?(?:https?:)?\/\//.test(f.bytes.toString('utf8'))) problems.push(`${f.file} loads something from outside the site`);
  }
  const whole = files.reduce((n, f) => n + f.bytes.length, 0);
  if (whole > MOST.site) problems.push(`the site is ${Math.round(whole / KB / KB)} MB; at most ${MOST.site / KB / KB} MB`);
  return [...new Set(problems)];
}

// The pages as a reader gets them, and a picture of each.
export async function checkRendered(dir, picturesDir) {
  const problems = [];
  const pictures = [];
  rmSync(picturesDir, { recursive: true, force: true });
  mkdirSync(picturesDir, { recursive: true });
  const server = await serveBuild(dir);
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME });
    for (const screen of SCREENS) {
      for (const scheme of ['light', 'dark']) {
        const context = await browser.newContext({ viewport: { width: screen.width, height: screen.height }, colorScheme: scheme });
        await context.addInitScript(() => {
          window.slShift = 0;
          new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.slShift += e.value; }).observe({ type: 'layout-shift', buffered: true });
        });
        // the dark pages share every rule but the colours: the start page shows them
        for (const route of scheme === 'light' ? WANTED : ['/']) {
          const where = `${route} on a ${screen.name}${scheme === 'dark' ? ', dark' : ''}`;
          const page = await context.newPage();
          await page.route((url) => url.origin !== server.origin, (r) => { problems.push(`${where}: asked for ${r.request().url()} outside the site`); return r.abort(); });
          page.on('pageerror', (e) => problems.push(`${where}: ${e.message}`));
          page.on('console', (m) => { if (m.type() === 'error') problems.push(`${where}: ${m.text()}`); });
          page.on('response', (r) => { if (r.status() >= 400) problems.push(`${where}: ${new URL(r.url()).pathname} answered ${r.status()}`); });
          await page.goto(server.origin + route, { waitUntil: 'load' });
          const seen = await page.evaluate(async () => {
            for (const i of document.images) i.loading = 'eager';
            await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
            await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });
            return {
              broken: [...document.images].filter((i) => i.naturalWidth === 0).map((i) => i.getAttribute('src')),
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              shift: window.slShift,
            };
          });
          for (const src of seen.broken) problems.push(`${where}: the picture ${src} does not show`);
          if (seen.overflow > 0) problems.push(`${where}: the page is ${seen.overflow} pixels wider than the screen`);
          if (seen.shift > 0.02) problems.push(`${where}: the page jumps while it loads (layout shift ${seen.shift.toFixed(3)})`);
          const name = `${screen.name}-${route.slice(1) || 'home'}${scheme === 'dark' ? '-dark' : ''}.jpg`;
          const shot = await page.screenshot({ fullPage: true });
          // the desk shows these side by side; full desktop size is more than it needs
          await sharp(shot).resize({ width: Math.min(screen.width, 1000) }).jpeg({ quality: 82 }).toFile(path.join(picturesDir, name));
          pictures.push(name);
          await page.close();
        }
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
  return { problems: [...new Set(problems)], pictures };
}

export async function checkSite(appDir, { id } = {}) {
  const round = siteRound(appDir, id);
  const profile = loadProfile(appDir);
  const { hash } = currentBuild(appDir, round);
  const dir = buildDir(appDir, round.id);
  const folder = roundDir(appDir, 'site', round.id);
  const fromFiles = await checkFiles(dir, profile);
  const rendered = await checkRendered(dir, path.join(folder, 'pictures'));
  const problems = [...fromFiles, ...rendered.problems];
  const result = { ok: problems.length === 0, hash, problems, pictures: rendered.pictures.map((p) => `site/rounds/${round.id}/pictures/${p}`) };
  writeJsonAtomic(path.join(folder, 'check.json'), result);
  // a finished round stays finished
  if (result.ok && round.phase === 'built') setRound(appDir, 'site', round.id, { phase: 'checked' });
  return { round: round.id, ...result };
}

// The last check, when it was passed by the files as they are now.
export function passedCheck(appDir, round) {
  let check;
  try {
    check = JSON.parse(readFileSync(path.join(roundDir(appDir, 'site', round.id), 'check.json'), 'utf8'));
  } catch {
    throw new Error('this build was not checked yet (sl-site check)');
  }
  if (check.hash !== currentBuild(appDir, round).hash) throw new Error('the site changed after it was checked (sl-site check)');
  if (!check.ok) throw new Error(`the check found ${check.problems.length} problems; fix them first (sl-site check)`);
  return check;
}
