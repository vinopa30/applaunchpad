// The pages. One template, filled from facts.mjs and pictures.mjs. html`` escapes every value put into it;
// only what another html`` made goes in as it is.
import { STORE_NAMES, taggedLink } from './facts.mjs';

class Markup {
  constructor(text) { this.text = text; }
}
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ESCAPES[c]);
const show = (v) => {
  if (v instanceof Markup) return v.text;
  if (Array.isArray(v)) return v.map(show).join('');
  return v === null || v === undefined || v === false ? '' : escape(v);
};
export const html = (parts, ...values) => new Markup(parts.reduce((out, part, i) => out + show(values[i - 1]) + part));

const DEVICE_WORDS = { phone: 'phones', tablet: 'tablets' };
const APPLE_WORDS = { phone: 'iPhone', tablet: 'iPad' };
const and = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
const mail = (f) => html`<a href="mailto:${f.contact}">${f.contact}</a>`;
const open = (f) => Object.entries(f.stores).filter(([, s]) => s.url);

function storeLine(f, place) {
  const live = open(f);
  const coming = Object.values(f.stores).filter((s) => !s.url).map((s) => s.name);
  return html`<div class="stores">${live.map(([store, s]) => html`
      <a class="button" data-store="${store}" href="${taggedLink(store, s.url, { place, providerToken: f.providerToken })}"><span>${store === 'apple' ? 'Get it on the' : 'Get it on'}</span> ${s.name}</a>`)}${coming.length > 0 && html`
      <p class="coming">${live.length > 0 ? 'Also coming' : 'Coming'} to ${and(coming.map((n) => (n === STORE_NAMES.apple ? `the ${n}` : n)))}</p>`}
    </div>`;
}

const image = (s, sizes, { eager = false } = {}) => {
  const big = s.sizes.at(-1);
  return html`<img src="${s.sizes[0].url}" srcset="${s.sizes.map((x) => `${x.url} ${x.width}w`).join(', ')}" sizes="${sizes}" width="${big.width}" height="${big.height}" alt="${s.alt}" ${eager ? html`fetchpriority="high"` : html`loading="lazy" decoding="async"`}>`;
};

const player = (f, v) => html`<video class="screen" controls playsinline preload="none" poster="${v.poster}" width="${v.width}" height="${v.height}" aria-label="${f.name}: video"><source src="${v.url}" type="video/mp4"></video>`;

function layout(f, media, { route, title, description, body }) {
  const url = f.base + (route === '/' ? '/' : route);
  const link = (to, text) => html`<a href="${to}"${route === to && html` aria-current="page"`}>${text}</a>`;
  return `<!doctype html>\n${html`<html lang="${f.lang}" data-stores="${open(f).map(([s]) => s).join(' ')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${url}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="${f.colours.hero.ground}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${f.name}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${f.base}${media.share.url}">
<meta property="og:image:width" content="${media.share.width}">
<meta property="og:image:height" content="${media.share.height}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/img/icon-48.png" type="image/png" sizes="48x48">
<link rel="apple-touch-icon" href="/img/icon-180.png">
<link rel="stylesheet" href="/site.css">
<script src="/site.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="top"><div class="wrap">
  <a class="home" href="/"><img src="${media.icon.url}" width="40" height="40" alt=""><span>${f.name}</span></a>
  <nav aria-label="Pages">${link('/support', 'Support')}${link('/press', 'Press')}</nav>
</div></header>
<main id="main">${body}</main>
<footer class="foot"><div class="wrap">
  <p>${f.name}</p>
  <nav aria-label="More">${link('/privacy', 'Privacy')}${link('/support', 'Support')}${link('/press', 'Press kit')}</nav>
  <p>${mail(f)}</p>
</div></footer>
</body>
</html>
`.text}`;
}

const aboutBlocks = (list) => list.map((b) => (b.list ? html`<ul>${b.list.map((i) => html`<li>${i}</li>`)}</ul>` : html`<p>${b.text}</p>`));

function home(f, media) {
  const [main] = media.shots;
  const [first] = main.shots;
  const wide = first.landscape;
  // a wide game's video can lead the page; beside a tall one the first screenshot does, and the video follows
  const videoLeads = wide && media.video;
  const gallery = media.shots.map((g, i) => {
    // the picture that leads the page is not shown again, when enough others fill the row
    const list = i === 0 && !videoLeads && g.shots.length > 4 ? g.shots.slice(1) : g.shots;
    const tall = !list[0].landscape;
    return html`
  <section class="wrap shots" aria-labelledby="shots-${g.device}">
    <h2 id="shots-${g.device}">${i === 0 ? 'A look inside' : `On ${DEVICE_WORDS[g.device]}`}</h2>
    <div class="row ${tall ? 'tall' : 'wide'} ${g.device}" tabindex="0" role="region" aria-label="Screenshots, ${DEVICE_WORDS[g.device]}">${list.map((s) => html`
      <figure>${image(s, tall ? '(min-width: 60rem) 17rem, 64vw' : '(min-width: 60rem) 35rem, 86vw')}${s.caption && html`<figcaption>${s.caption}</figcaption>`}</figure>`)}
    </div>
  </section>`;
  });
  return layout(f, media, {
    route: '/',
    title: `${f.name}: ${f.tagline}`,
    description: f.summary,
    body: html`
  <section class="hero ${wide ? 'hero-wide' : 'hero-tall'}"><div class="wrap">
    <div class="pitch">
      <h1>${f.name}</h1>
      <p class="lead">${f.tagline}</p>
      ${storeLine(f, 'top')}
    </div>
    <div class="stage">${videoLeads ? player(f, media.video) : image({ ...first }, wide ? '(min-width: 72rem) 70rem, 92vw' : '(min-width: 60rem) 22rem, 66vw', { eager: true })}</div>
  </div></section>${media.video && !videoLeads && html`
  <section class="wrap film" aria-labelledby="film"><h2 id="film">See it move</h2>${player(f, media.video)}</section>`}${gallery}
  <section class="wrap about" aria-labelledby="about"><h2 id="about">What it is</h2><div class="prose">${aboutBlocks(f.about)}</div></section>
  <section class="close"><div class="wrap"><img src="${media.icon.url}" width="96" height="96" alt="" loading="lazy"><h2>${f.name}</h2>${storeLine(f, 'bottom')}</div></section>
`,
  });
}

const page = (f, media, { route, title, description, heading, lead, body }) => layout(f, media, {
  route, title: `${title} | ${f.name}`, description,
  body: html`
  <section class="intro"><div class="wrap"><h1>${heading}</h1>${lead && html`<p class="lead">${lead}</p>`}</div></section>
  ${body}
`,
});

const longDate = (date) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

function privacy(f, media, { today }) {
  const collects = f.collects.length === 0
    ? html`<p>${f.name} does not collect any data from you.</p>`
    : html`<p>${f.name} collects the following.</p><dl>${f.collects.map((c) => html`<dt>${c.what}</dt><dd>${c.use}</dd>`)}</dl>`;
  return page(f, media, {
    route: '/privacy', title: 'Privacy policy', heading: 'Privacy policy',
    lead: `What ${f.name} and this website know about you.`,
    description: `What ${f.name} and its website collect, and what they do not.`,
    body: html`<div class="wrap prose page">
    <h2>The app</h2>${collects}
    <h2>Children</h2>${f.audience.text ? html`<p>${f.audience.text}</p>` : f.audience.children
    ? html`<p>Children can use ${f.name}. It collects no data from them, as it collects none from anyone.</p>`
    : html`<p>${f.name} is not aimed at children under 13.</p>`}
    <h2>This website</h2>
    <p>This website sets no cookies and loads nothing from other companies. It counts two things: how often the website is visited, and how often a store button is pressed. Each is one number per day. Nothing about you is kept with it.</p>
    <p>The website is hosted by Vercel, which receives your internet address in order to send you the pages.</p>
    <h2>Writing to us</h2>
    <p>If you write to us, we receive your email address and what you wrote. Questions about this policy go to ${mail(f)}.</p>
    <p class="soft">Last changed on ${longDate(today)}.</p>
  </div>`,
  });
}

function support(f, media) {
  return page(f, media, {
    route: '/support', title: 'Support', heading: 'Support',
    lead: `Something not working in ${f.name}, or a question about it? Write to us.`,
    description: `Help with ${f.name}: answers to common questions, and how to reach us.`,
    body: html`<div class="wrap prose page">
    <p class="contact">${mail(f)}</p>
    <h2>What helps us answer</h2>
    <ul><li>Your device and its system version</li><li>The version of ${f.name}</li><li>What you did, what you expected and what happened instead</li></ul>${f.faq.length > 0 && html`
    <h2>Questions and answers</h2>
    <div class="faq">${f.faq.map((q) => html`<details id="faq-${q.id}"><summary>${q.question}</summary>${q.answer.split(/\n{2,}/).map((p) => html`<p>${p}</p>`)}</details>`)}</div>`}
  </div>`,
  });
}

function press(f, media) {
  const on = [
    f.stores.apple && `${STORE_NAMES.apple}: ${and([f.devices.mainTarget, 'phone', 'tablet'].filter((d, i, l) => l.indexOf(d) === i && f.devices.apple.includes(d)).map((d) => APPLE_WORDS[d]))}${f.stores.apple.url ? '' : ' (coming)'}`,
    f.stores.play && `${STORE_NAMES.play}: Android ${and([f.devices.mainTarget, 'phone', 'tablet'].filter((d, i, l) => l.indexOf(d) === i && f.devices.play.includes(d)).map((d) => DEVICE_WORDS[d]))}${f.stores.play.url ? '' : ' (coming)'}`,
  ].filter(Boolean);
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  const facts = [
    ['Name', f.name],
    f.genre && ['Kind', f.genre[0].toUpperCase() + f.genre.slice(1)],
    ['Available on', on.map((line, i) => html`${i > 0 && html`<br>`}${line}`)],
    f.price && ['Price', f.price],
    ['Languages', and(f.languages.map((l) => names.of(l)))],
    ['Press contact', mail(f)],
  ].filter(Boolean);
  const download = (x, what) => html`<a href="${x.url}" download>${what}${x.width && html` <span class="soft">${x.width} \u00d7 ${x.height}</span>`}</a>`;
  return page(f, media, {
    route: '/press', title: 'Press kit', heading: 'Press kit', lead: f.summary,
    description: `Facts, icon, screenshots${media.video ? ' and video' : ''} of ${f.name} for the press.`,
    body: html`<div class="wrap page">
    <section class="prose"><h2>Facts</h2><dl class="facts">${facts.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl></section>
    <section class="prose"><h2>About</h2>${aboutBlocks(f.about)}</section>
    <section><h2>Icon${media.video && ' and video'}</h2><div class="kit">
      <figure class="icon"><img src="${media.icon.url}" width="192" height="192" alt="${f.name} icon" loading="lazy"><figcaption>${download(media.icon.press, 'Icon')}</figcaption></figure>${media.video && html`
      <figure class="film-small"><img src="${media.video.poster}" width="${media.video.width}" height="${media.video.height}" alt="A moment from the video of ${f.name}" loading="lazy"><figcaption>${download({ url: media.video.press }, 'Video')}</figcaption></figure>`}</div></section>${media.shots.map((g) => html`
    <section><h2>Screenshots, ${DEVICE_WORDS[g.device]}</h2><div class="kit ${g.shots[0].landscape ? 'kit-wide' : 'kit-tall'}">${g.shots.map((s, i) => html`
      <figure>${image(s, s.landscape ? '(min-width: 60rem) 22rem, 90vw' : '(min-width: 60rem) 12rem, 42vw')}<figcaption>${download(s.press, `Screenshot ${i + 1}`)}</figcaption></figure>`)}</div></section>`)}
  </div>`,
  });
}

const lost = (f, media) => page(f, media, {
  route: '/404', title: 'Page not found', heading: 'This page does not exist', lead: 'The address may have changed.',
  description: `${f.name}: page not found.`, body: html`<div class="wrap prose page"><p><a href="/">Go to the start page</a></p></div>`,
});

// {file name: text}
export const pages = (facts, media, { today }) => ({
  'index.html': home(facts, media),
  'privacy.html': privacy(facts, media, { today }),
  'support.html': support(facts, media),
  'press.html': press(facts, media),
  '404.html': lost(facts, media),
});
