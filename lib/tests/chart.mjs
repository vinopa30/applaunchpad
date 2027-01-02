// The one chart this part needs: for each row a line from its low to its high end, a dot at the middle, and
// the zero line. `colours` are plain values for a picture, or var(--x) for the page.
export const PAPER = Object.freeze({ surface: '#ffffff', ink: '#191919', quiet: '#666666', grid: '#d9d9d9', mark: '#257de0' });

export const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

// A round step that gives about four ticks.
function ticks(low, high) {
  const raw = (high - low) / 4;
  const ten = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * ten).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(low / step - 1e-9) * step; v <= high + step * 1e-9; v += step) out.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return out;
}

// rows: [{label, low, mid, high, text}]; format turns a value into a tick's words.
export function rangeChart(rows, { title, format, colours = PAPER, width = 640 }) {
  if (rows.length === 0) throw new Error('there is nothing to draw');
  const c = colours;
  const pad = 24;
  let low = Math.min(0, ...rows.map((r) => r.low));
  let high = Math.max(0, ...rows.map((r) => r.high));
  if (low === high) high = low + 1;
  const room = (high - low) * 0.04;
  [low, high] = [low < 0 ? low - room : low, high > 0 ? high + room : high];
  const x = (v) => Number((pad + ((v - low) / (high - low)) * (width - 2 * pad)).toFixed(1));
  const [top, each] = [44, 52];
  const bottom = top + rows.length * each;
  const text = (at, y, words, { fill = c.ink, size = 13, anchor = 'start', weight = 400 } = {}) => `<text x="${at}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${escape(words)}</text>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${bottom + 32}" role="img" aria-label="${escape(title)}" font-family="system-ui, Helvetica, Arial, sans-serif">`,
    `<rect width="100%" height="100%" fill="${c.surface}"/>`, text(pad, 24, clip(title, 84), { size: 15, weight: 600 }),
    ...ticks(low, high).map((v) => `<line x1="${x(v)}" x2="${x(v)}" y1="${top}" y2="${bottom}" stroke="${v === 0 ? c.quiet : c.grid}" stroke-width="1"/>${text(x(v), bottom + 18, format(v), { fill: c.quiet, size: 12, anchor: x(v) > width - 50 ? 'end' : x(v) < 50 ? 'start' : 'middle' })}`),
    ...rows.map((r, i) => {
      const y = top + i * each;
      const words = `${r.label}: ${r.text}`;
      return `<g><title>${escape(words)}</title><rect x="0" y="${y}" width="${width}" height="${each}" fill="transparent"/>`
        + `<rect x="${pad}" y="${y + 5}" width="${Math.min(width - 2 * pad, clip(words, 88).length * 7)}" height="18" fill="${c.surface}"/>${text(pad, y + 19, clip(words, 88))}`
        + `<line x1="${x(r.low)}" x2="${x(r.high)}" y1="${y + 36}" y2="${y + 36}" stroke="${c.mark}" stroke-width="2" stroke-linecap="round"/>`
        + `<circle cx="${x(r.mid)}" cy="${y + 36}" r="5" fill="${c.mark}" stroke="${c.surface}" stroke-width="2"/></g>`;
    }),
    '</svg>',
  ].join('\n');
}
