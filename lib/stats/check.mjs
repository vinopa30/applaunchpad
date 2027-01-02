// Are the shown sums the sums of their parts? The page's own numbers are compared with the shared
// layer's total(), which adds the day files up in its own way, and the parts with their whole.
import { readApps, readNumbers, total } from '../stats.mjs';
import { dimsKey } from './days.mjs';
import { PERIODS } from './view.mjs';

const close = (a, b) => Math.abs(a - b) < 0.005;

export function checkView(view, root) {
  const wrong = [];
  let checked = 0;
  const equal = (what, shown, right) => {
    checked += 1;
    if (!close(shown, right)) wrong.push(`${what}: shown ${shown}, the parts make ${right}`);
  };
  for (const app of view.apps) {
    const sum = (metric, cell, dims) => total(app.key, metric, { from: cell.from, to: cell.to, dims, root })?.value ?? 0;
    for (const s of app.stores) {
      const where = { store: s.store };
      for (const period of Object.keys(PERIODS)) {
        for (const [field, metric, dims] of [['units', 'sales.units', {}], ['downloads', 'sales.downloads', {}], ['refunds', 'sales.refunds', { kind: 'app' }], ['views', 'page.views', {}], ['buyers', 'page.buyers', {}]]) {
          if (s[field][period]) equal(`${app.name}, ${s.store}, ${field}, ${period}`, s[field][period].value, sum(metric, s[field][period], { ...where, ...dims }));
        }
        for (const [field, metric] of [['proceeds', 'sales.proceeds'], ['iap', 'iap.proceeds']]) {
          for (const c of s[field]) if (c[period]) equal(`${app.name}, ${s.store}, ${field} in ${c.currency}, ${period}`, c[period].value, sum(metric, c[period], { ...where, currency: c.currency }));
        }
      }
    }
    for (const field of ['units', 'downloads']) {
      for (const period of Object.keys(PERIODS)) {
        const whole = app.totals[field][period];
        if (whole) equal(`${app.name}, ${field}, both stores, ${period}`, whole.value, app.stores.reduce((n, s) => n + (s[field][period]?.value ?? 0), 0));
      }
    }
    for (const period of ['week', 'month']) {
      for (const t of app.ads.total[period]) {
        const parts = app.ads.platforms.flatMap((p) => p[period].filter((c) => c.currency === t.currency && c.spend).map((c) => sum('ads.spend', c.spend, { platform: p.platform, currency: t.currency })));
        equal(`${app.name}, ad spend in ${t.currency}, ${period}`, t.value, parts.reduce((a, b) => a + b, 0));
      }
    }
    for (const p of app.ads.platforms) {
      const only = p.month.length === 1 ? p.month[0] : null;
      if (only?.spend) equal(`${app.name}, ${p.name}, ads against the platform`, p.each.reduce((n, a) => n + a.spend.value, 0), only.spend.value);
    }
  }
  // the same day told by two sources would be counted twice
  for (const app of readApps({ root })) {
    const seen = new Map();
    for (const n of readNumbers(app.key, { root }).filter((x) => /^(sales|iap|ads|page)\./.test(x.metric))) {
      const { currency, file, country, kind, campaign, ad, account, ...where } = n.dims;
      const id = `${n.date} ${n.metric} ${dimsKey(where)}`;
      const before = seen.get(id);
      if (before && before !== n.source) wrong.push(`${app.name}: ${n.metric} of ${n.date} comes from both "${before}" and "${n.source}"`);
      seen.set(id, n.source);
    }
  }
  return { ok: wrong.length === 0, checked, wrong: [...new Set(wrong)] };
}
