// The kit: the session's kit.json checked as a whole, then rendered. An ad is one idea in one market.
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { contactSheet } from '../contact.mjs';
import { loadFont } from '../compose.mjs';
import { canonical, sha256 } from '../desk.mjs';
import { find } from '../library.mjs';
import { appPaths } from '../paths.mjs';
import { why as findingOf } from '../research.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { checkVideo } from '../validate-video.mjs';
import {
  assertFresh, daysBetween, loadPlatforms, localDate, parseMarket, readJson, slug, STALE_DAYS,
} from './facts.mjs';
import { picked } from './plan.mjs';
import {
  isPicture, placeProblems, presetOf, renderCut, renderStill, safeArea, sizeOf, videoSeconds,
} from './render.mjs';
import { readResearch } from './research.mjs';
import { files, inStore, move, needPhase } from './round.mjs';
import { IDEA_ID, storeLink, tagFor } from './tags.mjs';
import { checkVariant, wordProblems } from './text.mjs';

const IDEAS = [3, 5];
const VARIANTS = [3, 5];
export const SEARCH = 'search'; // the one "idea" of an Apple Ads market: the store page itself, shown for search words
const MATCH = ['exact', 'broad'];

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isBox = (b) => Array.isArray(b) && b.length === 4 && b.every((n) => typeof n === 'number' && n >= 0 && n <= 1) && b[2] > 0 && b[3] > 0;
const shapeName = (shape) => shape.replace(':', 'x').replace('.', '_');

const knownKeys = (value, keys) => Object.keys(value).filter((k) => !keys.includes(k)).map((k) => `"${k}" is not a known field`);

// Everything that is wrong with kit.json, and the footage it still needs. Renders nothing.
export async function checkKit(appDir, round, profile, kit, { today = localDate() } = {}) {
  const problems = [];
  const missing = [];
  const notes = [];
  const pick = picked(round);
  const platforms = loadPlatforms(appDir);
  const markets = pick.markets.map(parseMarket);
  const used = [...new Set(markets.map((m) => m.platform))];
  assertFresh(platforms, used, today);
  const { otherNames } = readResearch(appDir, round.id);
  const library = new Map(find(appDir).map((e) => [e.id, e]));
  const words = (text, country = null) => wordProblems(text, { profile, names: otherNames, country });
  let font;
  const getFont = () => (font ??= loadFont(appDir, profile.brand.fonts.caption));

  const research = (id, say) => {
    const found = findingOf(appDir, id ?? '');
    if (!found) say(`its finding "${id}" is not in the research folder; every idea rests on one`);
    else if (found.area < 13 || found.area > 20) say(`its finding ${id} is not about ads (area ${found.area})`);
    else if (daysBetween(found.date, today) > STALE_DAYS) say(`its finding ${id} is older than ${STALE_DAYS} days: read it again first`);
  };

  const ideas = Array.isArray(kit?.ideas) ? kit.ideas : [];
  const uploads = markets.filter((m) => platforms[m.platform].creative === 'upload');
  if (kit === null || typeof kit !== 'object') return { problems: ['kit.json must be an object'], missing, notes };
  problems.push(...knownKeys(kit, ['ideas', 'keywords']).map((p) => `kit: ${p}`));
  if (uploads.length > 0 && (ideas.length < IDEAS[0] || ideas.length > IDEAS[1])) problems.push(`kit: ${ideas.length} ideas; it takes ${IDEAS[0]} to ${IDEAS[1]}`);

  // without these two numbers a link could not be counted, and the links are part of what is approved
  const unlinked = markets.map((m) => storeLink(profile, m.id, 'x', platforms)).find((l) => l.missing);
  if (unlinked) problems.push(`kit: an App Store link cannot be made yet: ${unlinked.why}`);

  const makers = used.filter((id) => platforms[id].creative === 'upload');
  const seen = new Set();
  for (const [n, idea] of ideas.entries()) {
    const say = (text) => problems.push(`idea "${idea?.id ?? n + 1}": ${text}`);
    if (!IDEA_ID.test(idea?.id ?? '') || idea.id === SEARCH) { say('its id must be up to 10 small letters and digits, and not "search"'); continue; }
    if (seen.has(idea.id)) say('this id is used twice');
    seen.add(idea.id);
    knownKeys(idea, ['id', 'title', 'finding', 'why', 'cuts', 'stills', 'texts']).forEach(say);
    for (const key of ['title', 'why']) if (!isText(idea[key])) say(`${key} is missing`);
    research(idea.finding, say);

    for (const [kind, wanted] of [['cuts', 'videos'], ['stills', 'stills']]) {
      const list = Array.isArray(idea[kind]) ? idea[kind] : [];
      const taken = new Set();
      for (const [i, one] of list.entries()) {
        const where = (text) => say(`${kind}[${i}] (${one?.shape}): ${text}`);
        const takes = makers.filter((id) => platforms[id].make[wanted].includes(one?.shape));
        const named = one?.platforms ?? takes;
        const wrong = Array.isArray(named) ? named.filter((id) => !takes.includes(id)) : ['?'];
        if (wrong.length > 0 || named.length === 0) { where(`no chosen platform takes this shape${wrong.length > 0 ? ` (${wrong.join(', ')})` : ''}`); continue; }
        for (const id of named) {
          if (taken.has(`${id} ${one.shape}`)) where(`${id} already has one in this shape`);
          taken.add(`${id} ${one.shape}`);
        }
        if (one.wanted) {
          knownKeys(one, ['shape', 'platforms', 'wanted']).forEach(where);
          if (!isText(one.wanted.scene)) where('"wanted" needs the scene to shoot');
          missing.push({ idea: idea.id, kind, shape: one.shape, size: sizeOf(one.shape), platforms: named, scene: one.wanted.scene, seconds: one.wanted.seconds ?? null });
          continue;
        }
        const area = safeArea(one.shape, named.map((id) => platforms[id]));
        const clips = kind === 'cuts' ? one.clips : [{ item: one.item, in: one.at ?? 0, out: (one.at ?? 0) + 1, action: one.action }];
        knownKeys(one, kind === 'cuts' ? ['shape', 'platforms', 'clips', 'captions', 'music'] : ['shape', 'platforms', 'item', 'at', 'action', 'caption', 'place']).forEach(where);
        if (!Array.isArray(clips) || clips.length === 0) { where('it has no clips'); continue; }
        let fine = true;
        let lacking = false;
        for (const clip of clips) {
          const entry = library.get(clip?.item);
          if (!isBox(clip?.action)) { where(`"${clip?.item}" needs "action": [left, top, width, height] as fractions, the part that must stay visible`); fine = false; }
          if (!(clip?.in >= 0) || !(clip?.out > clip?.in)) { where(`"${clip?.item}": "out" must come after "in"`); fine = false; }
          if (!entry) {
            lacking = true;
            missing.push({ idea: idea.id, kind, shape: one.shape, size: sizeOf(one.shape), platforms: named, scene: null, item: clip?.item ?? null, seconds: kind === 'cuts' ? clip?.out ?? null : null });
            continue;
          }
          if (entry.interface !== 'off') { where(`"${entry.id}" shows the game's interface; ads are cut from clean footage`); fine = false; }
          if (entry.size !== sizeOf(one.shape)) { where(`"${entry.id}" is ${entry.size}; ${one.shape} needs footage shot at ${sizeOf(one.shape)}, never cropped from another shape`); fine = false; }
          if (kind === 'cuts' && isPicture(entry)) { where(`"${entry.id}" is a picture, not a video`); fine = false; }
          if (kind === 'cuts' && entry.seconds !== undefined && clip.out > entry.seconds + 0.02) { where(`"${entry.id}" is ${entry.seconds} seconds long, and "out" is ${clip.out}`); fine = false; }
          if (kind === 'stills' && entry.seconds !== undefined && clip.in >= entry.seconds) { where(`"${entry.id}" is ${entry.seconds} seconds long, and "at" is ${clip.in}`); fine = false; }
        }
        const captions = kind === 'cuts' ? one.captions ?? [] : one.caption ? [{ text: one.caption, from: 0, to: 1, place: one.place }] : [];
        const seconds = kind === 'cuts' ? clips.reduce((sum, c) => sum + (c.out - c.in), 0) : 1;
        if (!Array.isArray(captions)) { where('captions must be a list'); continue; }
        for (const c of captions) {
          if (!isText(c?.text) || !['top', 'bottom', undefined].includes(c.place) || !(c.from >= 0) || !(c.to > c.from) || c.to > seconds + 0.001) {
            where(`the caption "${c?.text}" needs text, from, to (inside the ${seconds.toFixed(1)} seconds) and place "top" or "bottom"`);
            fine = false;
          } else words(c.text).forEach((p) => where(`the caption "${c.text}" ${p}`));
        }
        if (kind === 'cuts') {
          const own = videoSeconds(one.shape);
          for (const id of named) {
            const { videoSeconds: may, videoAdvised: wise } = platforms[id].facts;
            const [low, high] = [Math.max(own.min, may.value.min), Math.min(own.max, may.value.max)];
            if (seconds < low - 0.001 || seconds > high + 0.001) { where(`it is ${seconds.toFixed(1)} seconds; for ${platforms[id].name} it has to be ${low} to ${high}`); fine = false; }
            else if (seconds < wise.value.min || seconds > wise.value.max) notes.push(`idea "${idea.id}" ${one.shape}: ${seconds.toFixed(1)} seconds; ${wise.value.min} to ${wise.value.max} is advised for ${platforms[id].name}`);
          }
          musicProblems(appDir, profile, one.music).forEach((p) => { where(p); fine = false; });
        }
        if (fine && !lacking) (await placeProblems({ shape: one.shape, clips, captions, area, font: captions.length > 0 ? getFont() : null, colours: profile.brand.colours })).forEach(where);
      }
      // a shape nobody spoke of is said too, so that a platform is never short of one unnoticed
      for (const id of makers) for (const shape of platforms[id].make[wanted]) {
        if (!taken.has(`${id} ${shape}`)) missing.push({ idea: idea.id, kind, shape, size: sizeOf(shape), platforms: [id], scene: null, seconds: null });
      }
    }

    for (const key of Object.keys(idea.texts ?? {})) if (!uploads.some((m) => m.id === key)) say(`it has texts for "${key}", which is not a picked market that takes texts`);
    for (const { id, platform } of uploads) {
      const variants = idea.texts?.[id];
      if (!Array.isArray(variants) || variants.length < VARIANTS[0] || variants.length > VARIANTS[1]) { say(`${id} needs ${VARIANTS[0]} to ${VARIANTS[1]} text variants, it has ${Array.isArray(variants) ? variants.length : 0}`); continue; }
      if (new Set(variants.map(canonical)).size < variants.length) say(`${id}: two text variants are the same`);
      variants.forEach((v, i) => {
        if (v === null || typeof v !== 'object') { say(`${id} text ${i + 1} is not an object`); return; }
        const found = checkVariant(v, { market: id, platform: platforms[platform], profile, names: otherNames });
        found.problems.forEach((p) => say(`${id} text ${i + 1}: ${p}`));
        found.notes.forEach((p) => notes.push(`idea "${idea.id}" ${id} text ${i + 1}: ${p}`));
      });
    }
  }

  const search = markets.filter((m) => platforms[m.platform].creative !== 'upload');
  for (const key of Object.keys(kit.keywords ?? {})) if (!search.some((m) => m.id === key)) problems.push(`keywords: "${key}" is not a picked Apple Ads market`);
  for (const { id, country } of search) {
    const own = kit.keywords?.[id];
    const say = (text) => problems.push(`keywords ${id}: ${text}`);
    if (!Array.isArray(own?.terms) || own.terms.length === 0) { say('there are none; this market is made of search words'); continue; }
    research(own.finding, say);
    if (!isText(own.why)) say('why is missing');
    const terms = own.terms.map((t) => String(t?.term ?? '').trim().toLowerCase());
    if (new Set(terms).size < terms.length) say('a search word is there twice');
    for (const { term, match } of own.terms) {
      if (!isText(term) || !MATCH.includes(match)) say(`each needs a term and match "exact" or "broad" (${JSON.stringify(term)})`);
      else words(term, country).forEach((p) => say(`"${term}" ${p}`));
    }
  }
  return { problems: [...new Set(problems)], missing, notes: [...new Set(notes)] };
}

function musicProblems(appDir, profile, music) {
  const file = music?.file ?? profile.audio.music[0];
  if (!file) return ['there is no music: the platforms want sound, and the profile lists no track'];
  const out = [];
  if (!profile.audio.music.includes(file)) out.push(`the music "${file}" is not one of the profile's tracks`);
  else if (!existsSync(path.resolve(appDir, file))) out.push(`the music file "${file}" does not exist`);
  if (profile.licences.some((l) => l.what === file && l.allowsSelling !== true)) out.push(`the licence of "${file}" does not allow commercial use`);
  if (music && (typeof (music.gainDb ?? 0) !== 'number' || !((music.fadeOut ?? 0) >= 0))) out.push('the music needs gainDb and fadeOut as numbers');
  return out;
}
const musicOf = (profile, music) => ({ file: music?.file ?? profile.audio.music[0], gainDb: music?.gainDb ?? -6, fadeOut: music?.fadeOut ?? 1 });

const stamp = (file) => { const { size, mtimeMs } = statSync(file); return [size, mtimeMs]; };
const fileSha = (file) => sha256(readFileSync(file));
// what an ad is made of; any change to a file or a word gives another print
export const printOf = (ad) => sha256(canonical({ files: ad.files.map(({ file, sha }) => [file, sha]), texts: ad.texts ?? null, keywords: ad.keywords ?? null, link: ad.link }));

// The ad as it is on disk now, or what is wrong with it.
export function adNow(appDir, ad) {
  for (const { file, sha } of ad.files) {
    const full = path.join(appPaths(appDir).store, file);
    if (!existsSync(full)) return `${file} is missing`;
    if (fileSha(full) !== sha) return `${file} was changed after it was made`;
  }
  return printOf(ad) === ad.print ? null : 'its texts were changed by hand';
}

// The words of an approved ad against the profile as it is today: the price, the devices or the banned words
// may have changed since. null when nothing is wrong.
export function wordsNow(appDir, round, profile, ad) {
  const platforms = loadPlatforms(appDir);
  const { otherNames: names } = readResearch(appDir, round.id);
  const { country } = parseMarket(ad.market);
  const problems = ad.texts
    ? ad.texts.flatMap((t) => checkVariant(t, { market: ad.market, platform: platforms[ad.platform], profile, names }).problems)
    : ad.keywords.flatMap((k) => wordProblems(k.term, { profile, names, country }));
  if (problems.length > 0) return `its words no longer hold: ${problems.join('; ')}`;
  return storeLink(profile, ad.market, ad.tag, platforms).url === ad.link.url ? null : 'the store link is another one now';
}

export function readAds(appDir, id) {
  const built = readJson(files(appDir, id).built, null);
  if (!built) throw new Error(`round ${id} has no kit yet (sl-ads kit)`);
  return built;
}

// Checks and renders. With a problem nothing is rendered and nothing of an earlier kit is touched.
export async function makeKit(appDir, round, profile, { from, today = localDate() } = {}) {
  needPhase(round, 'kit');
  const at = files(appDir, round.id);
  const kit = readJson(from ?? at.kit);
  const checked = await checkKit(appDir, round, profile, kit, { today });
  const { missing, notes } = checked;
  if (checked.problems.length > 0) return { ok: false, problems: checked.problems, missing: shotList(missing), notes, ads: [] };
  if (from && path.resolve(from) !== at.kit) copyFileSync(from, at.kit);

  const platforms = loadPlatforms(appDir);
  const library = new Map(find(appDir).map((e) => [e.id, e]));
  const before = new Map((readJson(at.built, { media: [] }).media).map((m) => [m.file, m]));
  const media = [];
  const problems = [];
  for (const idea of kit.ideas ?? []) {
    for (const kind of ['cuts', 'stills']) {
      for (const one of idea[kind] ?? []) {
        const items = kind === 'cuts' ? one.clips?.map((c) => c.item) : [one.item];
        if (one.wanted || !items.every((i) => library.has(i))) continue;
        const named = one.platforms ?? Object.keys(platforms).filter((id) => platforms[id].make[kind === 'cuts' ? 'videos' : 'stills'].includes(one.shape) && round.data.pick.markets.some((m) => m.startsWith(`${id}/`)));
        const area = safeArea(one.shape, named.map((id) => platforms[id]));
        const name = `${idea.id}-${shapeName(one.shape)}${one.platforms ? `-${one.platforms.join('-')}` : ''}`;
        const target = path.join(at.media, `${name}.${kind === 'cuts' ? 'mp4' : 'jpg'}`);
        const file = inStore(appDir, target);
        // the same order gives the same file without rendering: a new one would take the owner's mark away
        const order = sha256(canonical({ one, area, brand: profile.brand, music: kind === 'cuts' ? [musicOf(profile, one.music), stamp(path.resolve(appDir, musicOf(profile, one.music).file))] : null, items: items.map((i) => [i, stamp(path.join(appPaths(appDir).library, library.get(i).path))]) }));
        const old = before.get(file);
        if (old?.order === order && existsSync(target) && fileSha(target) === old.sha) {
          media.push(old);
          continue;
        }
        const maxMB = Math.min(...named.map((id) => platforms[id].facts.imageMaxMB?.value ?? Infinity));
        const made = kind === 'cuts'
          ? await renderCut({ appDir, profile, cut: { ...one, captions: one.captions ?? [], music: musicOf(profile, one.music) }, entryOf: (i) => library.get(i), area, target })
          : await renderStill({ appDir, profile, still: { ...one, at: one.at ?? 0 }, entry: library.get(one.item), area, target, maxMB: Number.isFinite(maxMB) ? maxMB : null });
        const own = made.problems.length > 0 ? made.problems : kind === 'cuts' ? named.flatMap((id) => platformProblems(target, platforms[id])) : [];
        if (own.length > 0) {
          problems.push(...own.map((p) => `idea "${idea.id}" ${kind} ${one.shape}: ${p}`));
          rmSync(target, { force: true });
          continue;
        }
        const sheet = kind === 'cuts' ? path.join(at.sheets, `${name}.png`) : null;
        if (sheet) await contactSheet(target, sheet);
        media.push({ idea: idea.id, kind: kind === 'cuts' ? 'video' : 'still', shape: one.shape, platforms: named, file, sha: fileSha(target), order, ...(made.seconds ? { seconds: made.seconds } : {}), ...(sheet ? { sheet: inStore(appDir, sheet) } : {}) });
      }
    }
  }
  // nothing that is no longer in the kit stays in its folders
  const wanted = new Set(media.flatMap((m) => [m.file, m.sheet]));
  for (const dir of [at.media, at.sheets]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (!wanted.has(inStore(appDir, path.join(dir, name)))) rmSync(path.join(dir, name), { recursive: true, force: true });
  }

  const ads = [];
  const without = [];
  const add = (ad) => ads.push({ ...ad, print: printOf(ad) });
  for (const id of round.data.pick.markets) {
    const { platform } = parseMarket(id);
    const base = { market: id, platform };
    if (platforms[platform].creative !== 'upload') {
      const { terms, finding, why } = kit.keywords[id];
      const tag = tagFor(round.id, id, SEARCH, platforms);
      add({ id: `${SEARCH}.${slug(id)}`, idea: SEARCH, title: 'The store page, shown for search words', finding, why, tag, link: storeLink(profile, id, tag, platforms), files: [], keywords: terms, ...base });
      continue;
    }
    for (const idea of kit.ideas) {
      const own = media.filter((m) => m.idea === idea.id && m.platforms.includes(platform));
      if (!own.some((m) => m.kind === 'video')) { without.push({ ad: `${idea.id}.${slug(id)}`, why: 'it has no video yet' }); continue; }
      const tag = tagFor(round.id, id, idea.id, platforms);
      add({ id: `${idea.id}.${slug(id)}`, idea: idea.id, title: idea.title, finding: idea.finding, why: idea.why, tag, link: storeLink(profile, id, tag, platforms), files: own.map(({ kind, shape, file, sha, seconds, sheet }) => ({ kind, shape, file, sha, ...(seconds ? { seconds } : {}), ...(sheet ? { sheet } : {}) })), texts: idea.texts[id], ...base });
    }
  }
  writeJsonAtomic(at.built, { round: round.id, media, ads, missing, notes });
  writeJsonAtomic(at.shots, shotList(missing));
  move(appDir, round, 'kit');
  return { ok: problems.length === 0, problems, missing: shotList(missing), notes, notMade: without, ads: ads.map((a) => ({ id: a.id, tag: a.tag, files: a.files.length })) };
}

// The rendered file against one platform's own limits; lib/cut.mjs has checked it against ours.
function platformProblems(file, { name, facts }) {
  const { ok, problems } = checkVideo(file, {
    minSeconds: facts.videoSeconds.value.min,
    maxSeconds: facts.videoSeconds.value.max,
    encoding: { containers: facts.videoTypes.value, ...(facts.videoMaxMB.value ? { maxMB: facts.videoMaxMB.value } : {}) },
  });
  return ok ? [] : problems.map((p) => `${name}: ${p}`);
}

// The footage still to be shot, each thing once, in the words of the Store part's shot list.
export function shotList(missing) {
  const rows = new Map();
  for (const m of missing) {
    const key = [m.kind, m.shape, m.scene ?? m.item ?? m.idea].join(' ');
    const row = rows.get(key) ?? { scene: m.scene, ...(m.item ? { libraryHasNo: m.item } : {}), for: [], use: m.kind === 'cuts' || presetOf(m.shape) ? 'master' : 'still', interface: 'off', size: m.size, ...(presetOf(m.shape) ? { settings: { presets: [presetOf(m.shape)] } } : {}), seconds: null, platforms: [] };
    row.for = [...new Set([...row.for, `${m.idea} (${m.kind === 'cuts' ? 'video' : 'picture'} ${m.shape})`])];
    row.platforms = [...new Set([...row.platforms, ...m.platforms])];
    row.seconds = Math.max(row.seconds ?? 0, m.seconds ?? 0) || null;
    rows.set(key, row);
  }
  return [...rows.values()];
}
