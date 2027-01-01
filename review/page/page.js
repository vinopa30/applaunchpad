// Draws the run once, then keeps the controls in step with what the server says. Every rule is the server's.
const $ = (selector) => document.querySelector(selector);

// Text only ever goes in as text: nothing read from a file is treated as markup.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === null || value === undefined) continue;
    if (name in node && typeof value !== 'string') node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}

let view;
const cards = new Map(); // item id -> { node, apply(item) }
let queue = Promise.resolve(); // saves run one at a time, in the order they were made
const pending = new Map(); // item id -> saves not yet answered

const itemsOf = (v) => v.sections.flatMap((s) => s.groups.flatMap((g) => g.items));
const find = (id) => itemsOf(view).find((i) => i.id === id);

async function ask(url, body) {
  const res = await fetch(url, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const value = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(value.error ?? `the server answered ${res.status}`);
  return value;
}

function say(node, text) {
  node.textContent = text;
  node.hidden = text === '';
}

// Send one change. On failure the control goes back to what is saved, and says why.
function save(id, url, body, lost) {
  const card = cards.get(id);
  pending.set(id, (pending.get(id) ?? 0) + 1);
  card.node.setAttribute('aria-busy', 'true');
  queue = queue.then(async () => {
    let failed = null;
    try {
      const answer = await ask(url, body);
      view = answer.view;
      say(card.error, '');
    } catch (err) {
      failed = err;
      say(card.error, `Not saved: ${err.message}.${lost ? ` Your text was: ${lost}` : ''}`);
    }
    pending.set(id, pending.get(id) - 1);
    if (pending.get(id) === 0) {
      card.node.removeAttribute('aria-busy');
      card.apply(find(id), failed !== null);
    }
    applyAll();
  });
}

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

const problemLines = (item) => item.problems.map((p) => el('p', { class: 'problem' }, p));

// A text box saves shortly after typing stops, and at once when it is left.
function autosave(box, send) {
  let timer;
  const flush = () => {
    clearTimeout(timer);
    if (box.value === box.dataset.sent) return;
    box.dataset.sent = box.value;
    send(box.value);
  };
  box.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(flush, 600);
  });
  box.addEventListener('change', flush);
  return () => clearTimeout(timer);
}

// A box being typed in is left alone, unless its save failed.
function fill(box, text, force) {
  if (!force && document.activeElement === box) return;
  box.value = text;
  box.dataset.sent = text;
}

function itemCard(item, body, { onApply, extraClass = '' } = {}) {
  const ok = el('button', { type: 'button', 'data-state': 'ok', 'aria-pressed': 'false' }, 'OK');
  const change = el('button', { type: 'button', 'data-state': 'change', 'aria-pressed': 'false' }, 'Change');
  const note = el('textarea', { class: 'note', rows: '2', 'aria-label': `Note for ${item.title}`, placeholder: 'What to change' });
  const blocked = el('p', { class: 'blocked' });
  const changed = el('p', { class: 'blocked changed' });
  const error = el('p', { class: 'error', role: 'alert' });
  say(error, '');
  // an edit changes what is wrong with an item, so these are redrawn with it
  const problems = el('div', {}, ...problemLines(item));

  const stopNote = autosave(note, (text) => save(item.id, '/api/decision', { itemId: item.id, state: 'change', note: text }, text));
  const press = (state) => {
    stopNote();
    const next = find(item.id).state === state && !pending.get(item.id) ? null : state;
    ok.setAttribute('aria-pressed', String(next === 'ok'));
    change.setAttribute('aria-pressed', String(next === 'change'));
    note.hidden = next !== 'change';
    note.dataset.sent = note.value;
    save(item.id, '/api/decision', { itemId: item.id, state: next, ...(next === 'change' ? { note: note.value } : {}) });
  };
  ok.addEventListener('click', () => press('ok'));
  change.addEventListener('click', () => press('change'));

  const node = el('article', { class: `item ${extraClass}`, 'data-item': item.id },
    el('div', { class: 'content' },
      el('h4', {}, item.title),
      ...body,
      item.why ? el('p', { class: 'soft why' }, `Why: ${item.why}`) : null,
      problems),
    changed,
    blocked,
    el('div', { class: 'buttons' }, ok, change),
    note,
    error);

  const apply = (now, force = false) => {
    node.classList.remove('is-ok', 'is-change', 'is-blocked');
    if (now.state) node.classList.add(`is-${now.state}`);
    ok.setAttribute('aria-pressed', String(now.state === 'ok'));
    change.setAttribute('aria-pressed', String(now.state === 'change'));
    ok.disabled = change.disabled = now.blockedBy !== null;
    say(blocked, now.blockedBy ? `Blocked: ${now.blockedBy}` : '');
    const was = { ok: 'OK', change: 'change', blocked: 'blocked' }[now.changed];
    say(changed, was ? `Changed since you marked it (was: ${was})` : '');
    note.hidden = now.state !== 'change';
    fill(note, now.note, force);
    problems.replaceChildren(...problemLines(now));
    onApply?.(now, force);
  };
  cards.set(item.id, { node, apply, error });
  apply(item);
  return node;
}

const fullSize = (url, alt) => el('a', { href: url, target: '_blank', rel: 'noopener', title: 'Open full size' },
  el('img', { src: url, alt }));

const KINDS = {
  picture: (item, group) => itemCard(item, item.files.map((f) => fullSize(f.url, `${group.title}, ${item.title}`)), { extraClass: 'shot' }),

  video: (item) => itemCard(item, [
    ...item.files.map((f) => el('video', { src: f.url, controls: true, preload: 'metadata' })),
    el('p', {}, `Preset ${item.preset}, ${item.seconds} s, `,
      el('span', { class: item.valid ? 'valid' : 'problem' }, item.valid ? 'passed its checks' : 'failed its checks')),
    item.contact ? el('p', {}, el('a', { href: item.contact, target: '_blank', rel: 'noopener' }, 'Contact sheet')) : null,
  ]),

  icon: (item) => {
    const radios = [];
    const choices = item.choices.map((choice) => {
      const radio = el('input', { type: 'radio', name: 'icon', value: choice.id, disabled: choice.url === null });
      radio.addEventListener('change', () => save('icon', '/api/icon-choice', { id: choice.id }));
      radios.push(radio);
      const label = choice.id === 'current' ? 'Current' : `Option ${choice.id}`;
      return el('label', {},
        choice.url ? el('img', { class: 'big', src: choice.url, alt: label }) : null,
        choice.url ? el('img', { class: 'small', src: choice.url, alt: `${label} at 60 px` }) : null,
        el('span', {}, radio, ` ${label}`),
        choice.why ? el('span', { class: 'soft' }, choice.why) : null);
    });
    return itemCard(item, [el('fieldset', { class: 'icons' }, el('legend', { class: 'soft' }, 'Pick one'), ...choices)], {
      onApply: (now) => radios.forEach((r) => { r.checked = r.value === now.choice; }),
    });
  },

  copy: (item) => {
    const long = item.count.max > 80;
    const box = el(long ? 'textarea' : 'input', {
      class: 'text', 'aria-label': `${item.store} ${item.field}`, ...(long ? { rows: item.count.max > 500 ? '10' : '3' } : { type: 'text' }),
    });
    const count = el('p', { class: 'count' });
    const show = () => {
      const { max, unit } = item.count;
      // counted the way the checker counts: characters as a person sees them
      const used = unit === 'bytes' ? new TextEncoder().encode(box.value).length : [...segmenter.segment(box.value)].length;
      count.textContent = `${used} / ${max} ${unit}`;
      count.classList.toggle('over', used > max);
    };
    box.addEventListener('input', show);
    autosave(box, (text) => save(item.id, '/api/copy', { store: item.store, field: item.field, text }, text));
    return itemCard(item, [box, count], {
      onApply: (now, force) => {
        fill(box, now.text, force);
        box.disabled = now.blockedBy !== null;
        show();
      },
    });
  },

  form: (item) => {
    const answer = (a) => (typeof a === 'object' ? JSON.stringify(a) : String(a));
    return itemCard(item, [el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Field'), el('th', {}, 'Answer'), el('th', {}, 'Rests on'))),
      el('tbody', {}, ...item.rows.map((r) => el('tr', {}, el('td', {}, r.field), el('td', {}, answer(r.answer)), el('td', {}, r.from)))))]);
  },

  price: (item) => itemCard(item, [
    el('ul', {}, ...item.summary.map((line) => el('li', {}, line))),
    el('p', {}, item.amount === null ? 'No price yet.' : `${item.amount} ${item.currency ?? ''}`,
      item.decidedOn ? `, decided ${item.decidedOn}` : ', not decided yet'),
  ]),
};

const LEVELS = [['BLOCKER', 'Blockers', true], ['NEEDS_OWNER', 'Needs the owner', true], ['OK', 'OK', false]];

const lineList = (lines) => el('ul', {}, ...lines.map((l) => el('li', {},
  l.store ? `${l.store}: ` : '', l.text, l.fix ? el('div', { class: 'soft' }, `Fix: ${l.fix}`) : null)));

function sectionBody(section) {
  if (section.id === 'readiness') {
    return LEVELS.map(([level, title, open]) => {
      const lines = section.lines.filter((l) => l.level === level);
      return lines.length === 0 ? null
        : el('details', { open }, el('summary', { class: level === 'BLOCKER' ? 'problem' : '' }, `${title} (${lines.length})`), lineList(lines));
    });
  }
  if (section.id === 'hand') return section.lines.length === 0 ? [] : [lineList(section.lines)];
  const wide = ['icon', 'copy', 'forms', 'price'].includes(section.id);
  return section.groups.filter((g) => g.title || g.items.length > 0).map((group) => el('div', group.slot ? { 'data-slot': group.slot } : {},
    group.title ? el('h3', {}, group.title) : null,
    group.note ? el('p', { class: 'soft' }, group.note) : null,
    el('div', { class: wide ? 'stack' : 'grid' }, ...group.items.map((item) => KINDS[item.kind](item, group)))));
}

function applyHeader() {
  $('#count').textContent = `${view.marked} of ${view.total} marked`;
  $('#approve').disabled = !view.canApprove || view.approvedAt !== null || [...pending.values()].some((n) => n > 0);
  say($('#approved'), view.approvedAt ? `Approved ${new Date(view.approvedAt).toLocaleString()}. Marking anything withdraws it.` : '');
}

// Items another save moved (an approval withdrawn, a blocker that came or went) follow too.
function applyAll() {
  for (const item of itemsOf(view)) {
    if (!pending.get(item.id)) cards.get(item.id)?.apply(item);
  }
  applyHeader();
}

function draw() {
  document.title = `Review: ${view.app} ${view.run}`;
  $('#app').textContent = view.app;
  $('#run').textContent = `run ${view.run}, ${view.mainTarget} first`;
  $('#rehearsal').hidden = !view.rehearsal;
  $('#approve').textContent = view.rehearsal ? 'Approve (rehearsal)' : 'Approve and push drafts';
  $('#nav').replaceChildren(...view.sections.map((s) => el('a', { href: `#${s.id}` }, s.title)));
  $('#sections').replaceChildren(...view.sections.map((section) => {
    const body = sectionBody(section).filter(Boolean);
    return el('section', { id: section.id }, el('h2', {}, section.title),
      ...(body.length > 0 ? body : [el('p', { class: 'soft' }, 'Nothing here.')]));
  }));
  applyHeader();
}

$('#approve').addEventListener('click', () => {
  $('#approve').disabled = true;
  queue = queue.then(async () => {
    try {
      view = (await ask('/api/approve', {})).view;
      say($('#status'), '');
      applyAll();
    } catch (err) {
      say($('#status'), `Not approved: ${err.message}.`);
      view = await ask('/api/run').catch(() => view);
      applyAll();
    }
  });
});

try {
  view = await ask('/api/run');
  draw();
} catch (err) {
  say($('#status'), `The run cannot be shown: ${err.message}`);
}
