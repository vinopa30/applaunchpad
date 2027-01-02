// Draws the desk and sends the owner's marks. Every value is set as text, never as HTML.
const $ = (id) => document.getElementById(id);
const NAMES = { site: 'Site', release: 'Release', care: 'Care', content: 'Content', ads: 'Ads', upkeep: 'Upkeep', tests: 'Tests' };
const drafts = new Map(); // what is typed or picked but not sent, so a redraw keeps it
let view = null;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'data') Object.assign(node.dataset, v);
    else if (k.startsWith('aria-')) node.setAttribute(k, v);
    else node[k] = v;
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

async function call(url, value) {
  const res = await fetch(url, value && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

async function act(url, value, id) {
  $('status').textContent = '';
  try {
    view = await call(url, value);
    drafts.delete(id);
  } catch (err) {
    $('status').textContent = err.message;
    view = await call('/api/desk').catch(() => view);
  }
  draw();
}

function card({ ask, state, changed, choice, note, seen, media, unusable }) {
  const draft = drafts.get(ask.id) ?? {};
  const keep = (part) => drafts.set(ask.id, { ...drafts.get(ask.id), ...part });
  const text = ask.text === undefined ? null : el('textarea', { rows: 5, value: draft.text ?? ask.text, 'aria-label': 'Text' });
  const save = text && el('button', { textContent: 'Save text', disabled: text.value === ask.text });
  text?.addEventListener('input', () => { keep({ text: text.value }); save.disabled = text.value === ask.text; });
  save?.addEventListener('click', () => act('/api/text', { id: ask.id, text: text.value }, ask.id));
  const noteBox = el('textarea', { className: 'note', rows: 2, value: draft.note ?? note, placeholder: 'What should change?', 'aria-label': 'Note' });
  noteBox.addEventListener('input', () => keep({ note: noteBox.value }));
  const picked = () => drafts.get(ask.id)?.choice ?? choice;
  const button = (name, label) => {
    const b = el('button', { textContent: label, data: { state: name }, 'aria-pressed': String(state === name) });
    b.addEventListener('click', () => {
      if (text && text.value !== ask.text) { $('status').textContent = 'Save your text first.'; return; }
      // from what was typed, not from the box: a redraw may have put a new box in its place
      const typed = drafts.get(ask.id)?.note ?? note;
      if (name === 'change' && state !== name && typed.trim() === '') { $('status').textContent = 'Say what should change first.'; noteBox.focus(); return; }
      act('/api/mark', { id: ask.id, state: state === name ? null : name, note: typed, choice: picked() ?? undefined, seen }, ask.id);
    });
    return b;
  };
  return el('article', { className: `item${state ? ` is-${state}` : ''}`, id: `ask-${ask.id}` },
    el('h4', { textContent: ask.title }),
    changed ? el('p', { className: 'blocked', textContent: 'This changed after you marked it. Please look again.' }) : null,
    ask.warning ? el('p', { className: 'warning', textContent: ask.warning }) : null,
    ask.money ? el('p', { className: 'money', textContent: new Intl.NumberFormat('en-US', { style: 'currency', currency: ask.money.currency }).format(ask.money.cents / 100) }) : null,
    media.length ? el('div', { className: 'media' }, ...media.map((m) => (m.video
      ? el('video', { src: m.url, controls: true, preload: 'metadata' }) : el('img', { src: m.url, alt: ask.title, loading: 'lazy' })))) : null,
    ask.facts?.length ? el('dl', {}, ...ask.facts.flatMap((f) => [el('dt', { textContent: f.label }), el('dd', { textContent: f.value })])) : null,
    ask.why ? el('p', { className: 'soft', textContent: `Why: ${ask.why}` }) : null,
    ask.choices ? el('fieldset', { className: 'choices', 'aria-label': 'Choices' }, ...ask.choices.map((c) => {
      const radio = el('input', { type: 'radio', name: `choice-${ask.id}`, value: c.id, checked: picked() === c.id });
      radio.addEventListener('change', () => keep({ choice: c.id }));
      return el('label', {}, radio, el('span', { textContent: c.note ? `${c.label} (${c.note})` : c.label }));
    })) : null,
    text, text ? el('p', { className: `count${unusable ? ' over' : ''}`, textContent: `${[...ask.text].length}${ask.textLimit ? ` of ${ask.textLimit}` : ''} characters${unusable ? '. Too long to approve.' : ''}` }) : null,
    save ? el('div', { className: 'buttons' }, save) : null,
    ask.answerBy ? el('p', { className: 'soft', textContent: `Answer by ${ask.answerBy}` }) : null,
    noteBox,
    el('div', { className: 'buttons' }, button('ok', 'OK'), button('change', 'Change'), button('no', 'No')));
}

function draw() {
  const showAll = $('all').checked;
  $('app').textContent = `${view.app}: desk`;
  document.title = `${view.app}: desk`;
  $('mode').textContent = view.live.length ? `Live: ${view.live.join(', ')}` : 'Rehearsal';
  const open = view.asks.filter((a) => a.state === null);
  $('count').textContent = `${open.length} waiting for you, ${view.asks.length} in all`;
  const shown = showAll ? view.asks : open;
  const parts = Object.keys(NAMES).filter((p) => shown.some((a) => a.ask.part === p));
  $('parts').replaceChildren(...parts.map((p) => el('a', { href: `#part-${p}`, textContent: NAMES[p] })));
  const stuck = view.unfinished.length ? [el('section', {}, el('h2', { textContent: 'Started, result not known' }),
    el('ul', {}, ...view.unfinished.map((u) => el('li', { textContent: `${u.key} (${u.at ?? 'time not known'}). Check by hand before trying again.` }))))] : [];
  $('main').replaceChildren(...stuck, ...parts.map((p) => el('section', { id: `part-${p}` }, el('h2', { textContent: NAMES[p] }),
    ...shown.filter((a) => a.ask.part === p).map(card))));
  if (shown.length === 0) $('main').append(el('p', { className: 'soft', textContent: 'Nothing is waiting for you.' }));
}

$('all').addEventListener('change', draw);
try {
  view = await call('/api/desk');
  draw();
} catch (err) {
  $('status').textContent = err.message;
}
