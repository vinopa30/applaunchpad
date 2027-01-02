// The dashboard as one HTML file: no scripts, nothing loaded from anywhere, all text escaped.

const STORE = { apple: 'App Store', play: 'Google Play' };
const SECTION = { store: 'Store page', site: 'Site', release: 'Release', dashboard: 'Dashboard', care: 'Care', content: 'Posts', ads: 'Ads', upkeep: 'Upkeep', tests: 'Tests' };
const SURE = { 'split-test': 'proven by a split test', 'before-after': 'seen before and after', pattern: 'only a pattern so far' };
const PERIOD_NAMES = { week: '7 days', month: '30 days', all: 'All time' };
const MARK = { under: ['ok', 'under break-even'], near: ['soon', 'near break-even'], over: ['late', 'over break-even'] };
const LEVEL = { ok: 'OK', soon: 'Soon', late: 'Late' };
const NONE = '<span class="none">no data yet</span>';

const CSS = `
:root { color-scheme: light dark; --back: #f6f6f4; --card: #fff; --text: #1c1c1a; --soft: #5f5f59; --line: #dcdcd6; --bar: #257de0; --ok: #1f7a45; --soon: #945000; --late: #b3261e; --link: #2457c5; }
@media (prefers-color-scheme: dark) { :root { --back: #161615; --card: #201f1e; --text: #ececea; --soft: #aaaaa3; --line: #3a3936; --bar: #338ced; --ok: #63c48c; --soon: #f0a453; --late: #f28b82; --link: #8ab0ff; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--back); color: var(--text); font: 15px/1.5 system-ui, sans-serif; overflow-wrap: break-word; }
header, main, footer { max-width: 1040px; margin: 0 auto; padding: 0 1.25rem; }
header { padding-top: 1.5rem; }
h1 { font-size: 1.3rem; margin: 0; }
h2 { font-size: 1.2rem; margin: 0; }
h3 { font-size: .95rem; margin: 0 0 .5rem; }
p { margin: .35rem 0; }
a { color: var(--link); }
:focus-visible { outline: 3px solid var(--link); outline-offset: 2px; border-radius: 2px; }
.soft, .none { color: var(--soft); }
.none { font-weight: 400; font-size: .85rem; }
.small, .from { font-size: .8rem; color: var(--soft); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 1rem 1.15rem; margin: 1rem 0; }
.card > h3:not(:first-child) { margin-top: .9rem; }
.app { margin: 2.25rem 0; scroll-margin-top: 1rem; }
.head { display: flex; flex-wrap: wrap; gap: .25rem 1.25rem; align-items: flex-end; justify-content: space-between; }
.parts { columns: 2 380px; column-gap: 1rem; }
.parts .card { margin: 0 0 1rem; break-inside: avoid; }
.head + .parts { margin-top: .75rem; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { text-align: right; vertical-align: top; padding: .32rem 0 .32rem .6rem; border-top: 1px solid var(--line); font-weight: 400; }
thead th { border-top: 0; color: var(--soft); font-size: .8rem; white-space: nowrap; }
th:first-child, td:first-child { text-align: left; padding-left: 0; }
tr.sum > * { font-weight: 600; }
tr.part th { padding-left: .8rem; color: var(--soft); }
.wide { overflow-x: auto; }
.tag { display: inline-block; font-size: .78rem; font-weight: 600; white-space: nowrap; }
.tag::before { content: ""; display: inline-block; width: .55em; height: .55em; margin-right: .35em; background: currentColor; }
.ok { color: var(--ok); } .ok::before { border-radius: 50%; }
.soon { color: var(--soon); } .soon::before { transform: rotate(45deg); }
.late { color: var(--late); }
.alert { border-color: var(--late); }
.trend { display: block; width: 100%; max-width: 300px; height: 44px; }
.trend rect { fill: var(--bar); } .trend .gap { fill: var(--line); } .trend line { stroke: var(--line); }
ul { margin: .25rem 0; padding: 0; list-style: none; }
li { padding: .45rem 0; border-top: 1px solid var(--line); }
li:first-child { border-top: 0; }
details { margin-top: .5rem; } summary { cursor: pointer; color: var(--soft); font-size: .85rem; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: .15rem .9rem; margin: .25rem 0; } dt { color: var(--soft); } dd { margin: 0; }
footer { padding-bottom: 3rem; }
@media (max-width: 480px) { header, main, footer { padding-left: .8rem; padding-right: .8rem; } .card { padding: .85rem .8rem; } th, td { padding-left: .4rem; } thead th { white-space: normal; vertical-align: bottom; } }
`;

const count = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const money = (value, currency) => {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value);
  } catch {
    return `${currency} ${count.format(value)}`;
  }
};
const share = (part, whole) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format((part / whole) * 100)}%`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const unique = (list) => [...new Set(list)];

const LOCAL_PATH = /(?:\/(?:Users|home|private|var|tmp|mnt|opt|Volumes|root)\/|[A-Za-z]:\\|~\/)[^\s"'<>,;)]*/g;

// publishable: a copy for a private page elsewhere. No path of this machine, and no error text, which can
// name an account.
export function renderPage(view, { publishable = false } = {}) {
  const esc = (text) => (publishable ? String(text ?? '').replace(LOCAL_PATH, '[a file on the Mac]') : String(text ?? ''))
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const nice = (date) => {
    let text = String(date);
    // a moment is shown as the day it was here, not the day it was in Greenwich
    if (text.length > 10 && !Number.isNaN(Date.parse(text))) text = new Date(Date.parse(text) - new Date(text).getTimezoneOffset() * 60_000).toISOString();
    const [y, m, d] = text.slice(0, 10).split('-').map(Number);
    if (!MONTHS[m - 1]) return esc(date);
    const near = Math.abs(Date.parse(text.slice(0, 10)) - Date.parse(view.today)) < 300 * 86_400_000;
    return `${d} ${MONTHS[m - 1]}${near ? '' : ` ${y}`}`;
  };
  const estimated = (list) => (list.some((v) => v?.estimated) ? ' <abbr class="small" title="estimated until the store closes the month">est.</abbr>' : '');
  const cell = (v, show = (n) => count.format(n)) => (v ? show(v.value) : NONE);
  // a period with days nobody read says so beside its number
  const holes = (v) => (v?.unread > 0 ? `<br><span class="small">${v.unread} ${v.unread === 1 ? 'day' : 'days'} missing</span>` : '');
  const tag = (level, text) => `<span class="tag ${level}">${esc(text)}</span>`;
  // "App Store sales report, to 30 Dec, read 1 Jan"
  const from = (...values) => {
    const known = values.flat().filter((v) => v?.asOf);
    if (known.length === 0) return '';
    const lines = new Map();
    for (const v of known) {
      const source = (v.sources ?? [v.source]).join(', ');
      const at = { to: v.to ?? v.date ?? v.asOf, asOf: v.asOf };
      const before = lines.get(source);
      lines.set(source, before ? { to: [before.to, at.to].sort().at(-1), asOf: [before.asOf, at.asOf].sort().at(-1) } : at);
    }
    return `<p class="from">${[...lines].map(([source, v]) => `${esc(source)}, to ${nice(v.to)}, read ${nice(v.asOf)}`).join('. ')}.</p>`;
  };
  const head = (first) => `<thead><tr><th scope="col">${esc(first)}</th>${Object.values(PERIOD_NAMES).map((p) => `<th scope="col">${p}</th>`).join('')}</tr></thead>`;
  const row = (title, cells, kind = '') => `<tr${kind ? ` class="${kind}"` : ''}><th scope="row">${title}</th>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const periods = Object.keys(PERIOD_NAMES);
  const nothing = (v) => periods.every((p) => !v[p]);

  // one thing that is counted, per store and together
  const counted = (title, app, field) => {
    const rows = app.stores.map((s) => [STORE[s.store], s[field]]);
    const whole = app.totals[field];
    const parts = rows.length > 1 ? rows.map(([name, v]) => row(name, periods.map((p) => cell(v[p]) + holes(v[p])), 'part')).join('') : '';
    const sum = (v) => (v ? `${count.format(v.value)}${v.missing.length > 0 && rows.length > 1 ? `<br><span class="small">without ${v.missing.map((s) => STORE[s]).join(', ')}</span>` : ''}` : NONE);
    return row(rows.length === 1 ? `${title}, ${rows[0][0]}` : title, periods.map((p) => sum(whole[p]) + (rows.length === 1 ? holes(rows[0][1][p]) : '')), 'sum') + parts;
  };
  const amounts = (title, app, field) => {
    const rows = app.stores.flatMap((s) => s[field].map((c) => ({ s, c })));
    if (rows.length === 0) return row(title, periods.map(() => NONE), 'sum');
    const shown = rows.slice(0, 6);
    const line = ({ s, c }) => row(`${STORE[s.store]}, ${esc(c.currency)}${estimated(periods.map((p) => c[p]))}`, periods.map((p) => cell(c[p], (n) => money(n, c.currency))), 'part');
    return `<tr class="sum"><th scope="rowgroup" colspan="4">${title}</th></tr>${shown.map(line).join('')}`
      + (rows.length > 6 ? `<tr><td colspan="4" class="small">and ${rows.length - 6} more currencies: ${rows.slice(6).map(({ c }) => (c.all ? money(c.all.value, c.currency) : esc(c.currency))).join(', ')} (all time)</td></tr>` : '');
  };

  function salesCard(app) {
    const first = app.stores.flatMap((s) => [s.units.all, s.downloads.all]).filter(Boolean).map((v) => v.from).sort()[0];
    const refunds = app.stores.some((s) => s.has('sales.refunds'));
    const iap = app.stores.some((s) => s.iap.length > 0);
    const closed = app.stores.flatMap((s) => s.payouts.slice(-1).map((c) => `${STORE[s.store]} closed the month to ${nice(c.to)}: ${money(c.value, c.currency)}`));
    const rows = [
      app.sold ? counted('Sold', app, 'units') : '', app.downloads ? counted('Downloads', app, 'downloads') : '',
      refunds ? app.stores.map((s) => (nothing(s.refunds) ? '' : row(`Refunded, ${STORE[s.store]}`, periods.map((p) => cell(s.refunds[p])), 'part'))).join('') : '',
      app.sold || app.stores.some((s) => s.proceeds.length > 0) ? amounts('Proceeds', app, 'proceeds') : '', iap ? amounts('In-app income', app, 'iap') : '',
    ].join('');
    const all = app.stores.flatMap((s) => [...(app.sold ? [s.units.all] : []), ...(app.downloads ? [s.downloads.all] : []), ...s.proceeds.map((c) => c.all), ...s.iap.map((c) => c.all)]);
    return card('Sales', `<div class="wide"><table>${head('')}<tbody>${rows}</tbody></table></div>${closed.map((c) => `<p class="small">${c}</p>`).join('')}${first ? `<p class="from">All time is since ${nice(first)}, the first day collected.</p>` : ''}${from(all)}`);
  }

  function storeCard(app) {
    const rows = app.stores.map((s) => row(STORE[s.store], periods.map((p) => (s.views[p] ? `${count.format(s.views[p].value)}${s.buyers[p] && s.views[p].value > 0 ? `<br><span class="small">${share(s.buyers[p].value, s.views[p].value)} ${app.sold ? 'buy' : 'download'}</span>` : ''}${holes(s.views[p])}` : NONE)))).join('');
    const ratings = app.stores.map((s) => `<dt>${STORE[s.store]}</dt><dd>${s.ratings.length === 0 ? NONE : s.ratings.map((r) => `${r.average.value.toFixed(1)} of 5${r.country ? ` in ${esc(r.country)}` : ''}${r.count ? `, ${count.format(r.count.value)} ratings` : ', number of ratings not given'}`).join('<br>')}</dd>`).join('');
    const reviews = app.reviews.map((r) => `<li><strong>${'★'.repeat(Math.min(5, Math.max(0, Math.round(r.stars))))}<span class="soft">${'☆'.repeat(5 - Math.min(5, Math.max(0, Math.round(r.stars))))}</span></strong> ${esc(r.title)}<br>${esc(r.text.length > 280 ? `${r.text.slice(0, 280)}…` : r.text)}<br><span class="small">${STORE[r.store] ?? ''}${r.from ? `, ${esc(r.from)}` : ''}, ${nice(r.at)}</span></li>`).join('');
    return card('Store page', `<div class="wide"><table>${head('Page views')}<tbody>${rows}</tbody></table></div>${from(app.stores.map((s) => s.views.all))}
      <h3>Rating</h3><dl>${ratings}</dl>${from(app.stores.flatMap((s) => s.ratings.map((r) => r.average)))}
      <h3>Newest reviews</h3>${reviews ? `<ul>${reviews}</ul>` : `<p>${NONE}</p>`}`);
  }

  const marked = (c) => (c.mark ? `<br>${tag(MARK[c.mark][0], MARK[c.mark][1])}` : '');
  const cost = (c) => (c.cost !== null ? `${money(c.cost, c.currency)}${marked(c)}` : c.buyers?.value === 0 ? `no buyers${marked(c)}` : NONE);
  const buyers = (c) => (c.buyers ? `${count.format(c.buyers.value)}${c.buyers.byTag ? ' <abbr class="small" title="counted by the store, by the tag in the ad\'s link; very small counts are left out">by tag</abbr>' : ''}` : '<span class="none">not counted</span>');

  function adsTables(ads) {
    const head4 = '<thead><tr><th scope="col">30 days</th><th scope="col">Spend</th><th scope="col">Buyers</th><th scope="col">Per buyer</th></tr></thead>';
    const month = ads.platforms.flatMap((p) => p.month.map((c) => row(esc(p.name), [c.spend ? money(c.spend.value, c.currency) : NONE, buyers(c), cost(c)]))).join('');
    const week = ads.platforms.flatMap((p) => p.week.map((c) => row(esc(p.name), [c.spend ? money(c.spend.value, c.currency) : NONE, buyers(c), cost(c)]))).join('');
    const totals = (list) => list.map((t) => row(list.length > 1 ? `All, ${esc(t.currency)}` : 'All', [money(t.value, t.currency), '', ''], 'sum')).join('');
    const tags = ads.tags.length === 0 ? '' : `<details><summary>Store visits by campaign tag, 30 days</summary><table><thead><tr><th scope="col">Tag</th><th scope="col">Views</th><th scope="col">Buyers</th></tr></thead><tbody>${ads.tags.map((t) => row(esc(t.tag), [cell(t.views), cell(t.buyers)])).join('')}</tbody></table><p class="from">The stores leave out very small counts.</p>${from(ads.tags.flatMap((t) => [t.views, t.buyers]))}</details>`;
    return `<table>${head4}<tbody>${month}${totals(ads.total.month)}</tbody></table>
      <table>${head4.replace('30 days', '7 days')}<tbody>${week}${totals(ads.total.week)}</tbody></table>
      ${from(ads.platforms.flatMap((p) => p.month.map((c) => c.spend)))}${tags}`;
  }

  function adsCard(app) {
    const { ads, even } = app;
    if (ads.platforms.length === 0) return card('Ads', `<p>${NONE}</p>`);
    const one = (name, a) => (a ? `<dt>${name}</dt><dd>${esc(a.name)} <span class="small">(${esc(ads.platforms.find((p) => p.platform === a.platform).name)})</span>, ${money(a.spend.value, a.currency)} spent, ${cost(a).replace('<br>', `${a.cost === null ? '' : ' per buyer'} `)}</dd>` : '');
    const limit = even ? `<p class="small">Break-even per buyer: ${money(even.low.net, even.currency)} at a ${even.low.cut}% store cut, ${money(even.high.net, even.currency)} at ${even.high.cut}%.</p>`
      : '<p class="small">No break-even: the app has no price on record here.</p>';
    const b = app.blended;
    return card('Ads', `${adsTables(ads)}${limit}<dl>${one('Best ad', ads.best)}${one('Worst ad', ads.worst)}${b?.spend ? `<dt>Blended</dt><dd>${cost(b).replace('<br>', ' ')} <span class="small">(all ad spend ÷ all sales, ${nice(b.spend.from)} to ${nice(b.spend.to)})</span></dd>` : ''}</dl>`);
  }

  function postsCard(app) {
    if (app.posts.length === 0) return '';
    const rows = app.posts.map((c) => row(`${esc(c.channel)} <span class="small">(${c.posts})</span>`, [cell(c.views), cell(c.likes), cell(c.comments)])).join('');
    const best = app.posts.filter((c) => c.best).map((c) => `<p class="small">Most seen on ${esc(c.channel)}: ${esc(c.best.post)}, ${count.format(c.best.views)} views</p>`).join('');
    return card('Posts', `<table><thead><tr><th scope="col">Channel (posts)</th><th scope="col">Views</th><th scope="col">Likes</th><th scope="col">Comments</th></tr></thead><tbody>${rows}</tbody></table>${best}${from(app.posts.flatMap((c) => [c.views, c.likes, c.comments]))}`);
  }

  function siteCard(app) {
    if (!app.site) return '';
    const { visits, clicks } = app.site;
    return card('Site', `<table>${head('')}<tbody>${row('Visits', periods.map((p) => cell(visits[p])))}${row('Store clicks', periods.map((p) => cell(clicks[p])))}</tbody></table>${from(visits.all, clicks.all)}`);
  }

  function panelCard(title, panel) {
    if (!panel) return '';
    const rows = panel.rows.map((r) => `<li>${r.level ? `${tag(r.level, LEVEL[r.level])} ` : ''}<strong>${esc(r.title)}</strong>${r.value ? ` ${esc(r.value)}` : ''}${r.note ? `<br><span class="small">${esc(r.note)}</span>` : ''}</li>`).join('');
    return card(title, `${rows ? `<ul>${rows}</ul>` : panel.problem ? '' : '<p class="soft">Nothing listed.</p>'}${panel.problem ? `<p>${tag('late', panel.problem)}</p>` : ''}`);
  }

  const words = (v) => {
    if (v === null || typeof v !== 'object') return String(v);
    return Array.isArray(v) ? v.map(words).join('; ') : Object.entries(v).map(([k, x]) => `${k}: ${words(x)}`).join(', ');
  };

  function learningCards(app) {
    if (app.learnings.length === 0) return '';
    return app.learnings.map((s) => card(`Learnings: ${SECTION[s.section] ?? s.section}`, `<dl>
      <dt>Started</dt><dd>${s.started ? `${esc(words(s.started.numbers))} <span class="small">(${nice(s.started.date)})</span>` : NONE}</dd>
      <dt>Now</dt><dd>${s.now ? `${esc(words(s.now.numbers))} <span class="small">(${nice(s.now.date)})</span>` : NONE}</dd></dl>
      ${s.latest.length === 0 ? '' : `<ul>${s.latest.slice(0, 3).map((e) => `<li>${esc(e.seen)}<br>${esc(e.concluded)} <span class="small">(${SURE[e.sureness] ?? ''})</span><br><strong>Done:</strong> ${e.changed ? esc(e.changed) : 'nothing'}<br><span class="small">${nice(e.date)}, from ${esc(e.source)}. ${e.after ? `After: ${esc(words(e.after))}` : 'Not measured again yet.'}</span></li>`).join('')}</ul>`}`)).join('');
  }

  const card = (title, body) => `<section class="card"><h3>${esc(title)}</h3>${body}</section>`;

  // the last 30 days as bars; a day never read is a grey stub, not an empty place that looks like 0
  function trend(app) {
    const list = app.trend;
    const known = list.filter((d) => d.value !== null);
    if (known.length === 0) return '';
    const top = Math.max(1, ...known.map((d) => d.value));
    const bars = list.map((d, i) => {
      const h = d.value === null ? 2 : d.value === 0 ? 0 : Math.max(1.5, (d.value / top) * 38);
      return `<rect${d.value === null ? ' class="gap"' : ''} x="${i * 10 + 1}" y="${(41 - h).toFixed(1)}" width="8" height="${h.toFixed(1)}" rx="1"><title>${nice(d.date)}: ${d.value === null ? 'no data yet' : count.format(d.value)}</title></rect>`;
    }).join('');
    const sum = known.reduce((n, d) => n + d.value, 0);
    const what = app.sold ? 'sold' : 'downloads';
    return `<figure style="margin:0"><svg class="trend" viewBox="0 0 300 44" preserveAspectRatio="none" role="img" aria-label="${count.format(sum)} ${what} from ${nice(list[0].date)} to ${nice(list.at(-1).date)}, most on one day ${count.format(top)}"><line x1="0" x2="300" y1="42" y2="42"/>${bars}</svg>
      <figcaption class="small">${what === 'sold' ? 'Sold' : 'Downloads'} a day, ${nice(list[0].date)} to ${nice(list.at(-1).date)}, at most ${count.format(known.length ? Math.max(...known.map((d) => d.value)) : 0)}</figcaption></figure>
      <details><summary>Day by day</summary><table><tbody>${list.slice().reverse().map((d) => row(nice(d.date), [d.value === null ? NONE : count.format(d.value)])).join('')}</tbody></table></details>`;
  }

  const appSection = (app) => `<section class="app" id="app-${esc(app.key)}" aria-labelledby="h-${esc(app.key)}">
    <div class="head"><h2 id="h-${esc(app.key)}">${esc(app.name)}</h2><div>${trend(app)}</div></div>
    ${app.problems.map((p) => `<p>${tag('late', p)}</p>`).join('')}
    <div class="parts">${salesCard(app)}${storeCard(app)}${adsCard(app)}${postsCard(app)}${siteCard(app)}${panelCard('Renewals', app.renewals)}${panelCard('Tests', app.tests)}${learningCards(app)}</div></section>`;

  function overview() {
    const one = (app) => {
      const unit = (p) => {
        const list = [app.totals.units[p], app.totals.downloads[p]].filter(Boolean);
        const part = list.some((v) => v.missing.length > 0) ? '<br><span class="small">one store</span>' : '';
        return list.length === 0 ? NONE : `${count.format(list.reduce((n, v) => n + v.value, 0))}${part}`;
      };
      const spend = app.ads.total.month.map((t) => money(t.value, t.currency)).join('<br>');
      return row(`<a href="#app-${esc(app.key)}">${esc(app.name)}</a>`, [unit('week'), unit('month'), unit('all'), spend || NONE]);
    };
    return `<section class="card"><h3>All apps</h3><div class="wide"><table><thead><tr><th scope="col">Sold and downloads</th><th scope="col">7 days</th><th scope="col">30 days</th><th scope="col">All time</th><th scope="col">Ads, 30 days</th></tr></thead><tbody>${view.apps.map(one).join('')}</tbody></table></div><p class="from">Sources and dates stand under each app below.</p></section>`;
  }

  function sources() {
    if (view.sources.length === 0) return '';
    const state = (s) => (s.state === 'stale' ? tag('late', `Stale: ${s.why}`) : s.error ? tag('soon', 'Failed last time') : s.state === 'waiting' ? tag('soon', 'Waiting') : tag('ok', 'OK'));
    const rows = view.sources.map((s) => `<li><strong>${esc(s.source)}</strong>, ${esc(s.label)}: ${state(s)}<br><span class="small">${s.newest ? `Newest day ${nice(s.newest)}. ` : ''}${s.lastOk ? `Last read ${nice(s.lastOk)}.` : 'Never read.'}${publishable ? '' : `${s.error ? ` ${esc(s.error)}.` : ''}${s.notes.map((n) => ` ${esc(n)}.`).join('')}`}</span></li>`).join('');
    return `<section class="card" id="sources"><h2>Sources</h2><ul>${rows}</ul></section>`;
  }

  const stale = view.sources.filter((s) => s.state === 'stale');
  const warning = stale.length === 0 ? '' : `<section class="card alert"><h3>Not up to date</h3><ul>${stale.map((s) => `<li>${esc(s.source)}, ${esc(s.label)}: ${esc(s.why)}</li>`).join('')}</ul><p class="small"><a href="#sources">See the sources</a></p></section>`;
  const empty = view.apps.length > 0 ? '' : `<section class="card"><p>No apps yet. ${view.anyOn ? 'The next run will look for them.' : 'No source is switched on.'}</p></section>`;
  const loose = view.unmatched ? `<section class="app" id="unmatched"><h2>Ads not matched to an app</h2><p class="small">Name their app in the settings file, under "campaigns". They are in no app's numbers.</p><div class="parts">${card('Ads', `${adsTables(view.unmatched)}<details><summary>Campaigns</summary><ul>${unique(view.unmatched.platforms.flatMap((p) => p.each.map((a) => a.campaign))).map((n) => `<li>${esc(n)}</li>`).join('')}</ul></details>`)}</div></section>` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="referrer" content="no-referrer">
<title>App numbers</title>
<link rel="icon" href="data:,">
<style>${CSS}</style>
</head>
<body>
<header><h1>App numbers</h1><p class="small">Made ${nice(view.today)}. The stores report one to three days late, so each period ends on the newest day a store has given.</p></header>
<main>
${view.sample ? `<p>${tag('soon', 'Made-up numbers, to show the page')}</p>` : ''}${warning}${empty}${view.apps.length > 1 ? overview() : ''}
${view.apps.map(appSection).join('\n')}
${loose}${sources()}
</main>
</body>
</html>
`;
}

