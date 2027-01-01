// Reading a page: what it says, which fields it has and what each holds, and what its buttons are called.
// readInPage runs inside the page, so it can use nothing from this file.

function readInPage() {
  const clean = (s) => String(s ?? '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  const shown = (el) => el.checkVisibility({ visibilityProperty: true })
    && (getComputedStyle(el).display === 'contents' || el.getClientRects().length > 0);
  const byIds = (el, attr) => (el.getAttribute(attr) ?? '').split(/\s+/).filter((id) => id && id !== el.id)
    .map((id) => el.getRootNode().getElementById?.(id)).filter(Boolean);
  // the words around a control, without what the control itself holds
  const words = (el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('input, select, textarea, button, [role="combobox"], script, style').forEach((x) => x.remove());
    return clean(copy.textContent);
  };
  const named = (el) => clean(byIds(el, 'aria-labelledby').map(words).join(' ')) || clean(el.getAttribute('aria-label'));
  const labelOf = (el) => named(el) || clean([...(el.labels ?? [])].map(words).join(' '))
    || (['radio', 'checkbox', 'option', 'switch'].includes(el.getAttribute('role')) ? clean(el.innerText) : '')
    || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) || clean(el.getAttribute('name'));
  const drawn = (el) => ['::before', '::after'].map((p) => getComputedStyle(el, p).content)
    .filter((c) => /^["']/.test(c)).map((c) => clean(c.slice(1, -1)));

  const INTERACTIVE = 'button, a[href], summary, input, [role="button"], [role="link"], [role="tab"], [role="menuitem"]';
  // everything that could tell a person what pressing this does
  const textsOf = (el) => {
    const own = (x) => [
      byIds(x, 'aria-labelledby').map((y) => y.textContent).join(' '), x.getAttribute('aria-label'),
      x.innerText, x.textContent, x.getAttribute('value'), x.value, x.title, x.getAttribute('alt'),
      [...(x.labels ?? [])].map((l) => l.textContent).join(' '),
      byIds(x, 'aria-describedby').map((y) => y.textContent).join(' '), ...drawn(x),
      ...[...x.querySelectorAll('[aria-label], [title], [alt]')]
        .flatMap((y) => [y.getAttribute('aria-label'), y.getAttribute('title'), y.getAttribute('alt')]),
      ...[...x.querySelectorAll('*')].flatMap(drawn),
    ];
    const outer = el.parentElement?.closest(INTERACTIVE);
    return [...new Set([...own(el), ...(outer ? own(outer) : [])].map(clean).filter(Boolean))];
  };

  const TEXT_TYPES = ['text', 'email', 'url', 'tel', 'number', 'search', 'password', 'date', 'datetime-local', 'month', 'week', 'time', 'color', 'range'];
  const kindOf = (el) => {
    const tag = el.localName;
    const role = el.getAttribute('role');
    if (tag === 'select') return 'select';
    if (role === 'combobox' || (tag === 'button' && el.getAttribute('aria-haspopup') === 'listbox')) return 'combobox';
    if (tag === 'textarea') return 'text';
    if (tag === 'input') {
      if (el.type === 'hidden') return null;
      if (['radio', 'checkbox', 'file'].includes(el.type)) return el.type;
      return TEXT_TYPES.includes(el.type) ? 'text' : 'button';
    }
    if (role === 'radio' || role === 'option') return role;
    if (role === 'checkbox' || role === 'switch') return 'checkbox';
    if (['textbox', 'searchbox', 'spinbutton'].includes(role) || el.isContentEditable) return 'text';
    if (tag === 'button' || tag === 'summary' || (tag === 'a' && el.hasAttribute('href'))) return 'button';
    return ['button', 'link', 'tab', 'menuitem'].includes(role) ? 'button' : null;
  };
  const valueOf = (el, kind) => {
    if (kind === 'select') return el.value === '' ? '' : clean(el.selectedOptions[0]?.textContent);
    if (kind === 'file') return [...el.files].map((f) => f.name).join(', ');
    if (kind === 'combobox') return clean(el.value ?? '') || clean(el.innerText);
    return el.value ?? el.innerText;
  };

  const els = [];
  const items = [];
  const control = (el, kind, inScope) => {
    const box = el.closest('fieldset, [role="radiogroup"], [role="group"]');
    const legend = box?.querySelector('legend');
    const raw = labelOf(el);
    const rawGroup = box ? named(box) || (legend ? words(legend) : '') : '';
    const isButton = kind === 'button';
    els.push(el);
    items.push({
      type: 'control', kind, i: els.length - 1, inScope, hidden: !shown(el),
      label: isButton ? '' : raw,
      group: rawGroup,
      name: isButton ? named(el) || clean(el.innerText) || clean(el.value) || clean(el.title) || clean(el.querySelector('img')?.alt) : raw,
      texts: textsOf(el),
      face: isButton ? clean(el.innerText) || clean(el.value) : '',
      password: el.type === 'password',
      code: el.getAttribute('autocomplete') === 'one-time-code',
      search: el.type === 'search' || el.getAttribute('role') === 'searchbox',
      value: el.type === 'password' ? '' : ['button', 'radio', 'checkbox', 'option'].includes(kind) ? '' : valueOf(el, kind),
      options: kind === 'select' ? [...el.options].filter((o) => o.value !== '').map((o) => clean(o.textContent)) : undefined,
      checked: el.checked ?? el.getAttribute('aria-checked') === 'true',
      disabled: el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true',
      required: el.required === true || el.getAttribute('aria-required') === 'true'
        || box?.getAttribute('aria-required') === 'true' || raw.includes('*') || rawGroup.includes('*'),
    });
  };

  const all = (selector) => {
    const found = [];
    const look = (root) => {
      found.push(...root.querySelectorAll(selector));
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) look(el.shadowRoot);
    };
    look(document);
    return found.filter(shown);
  };
  // an open dialog is what the page is about; otherwise its main part
  const scope = all('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]').at(-1)
    ?? all('main, [role="main"]')[0] ?? document.body;

  const visit = (el, inScope, told) => {
    if (['script', 'style', 'template', 'noscript'].includes(el.localName)) return;
    const here = inScope || el === scope;
    const kind = kindOf(el);
    // a file field is often hidden behind a button, and is still how the file goes in
    if (!shown(el)) {
      if (kind === 'file') control(el, kind, here);
      else el.querySelectorAll?.('input[type="file"]').forEach((f) => control(f, 'file', here || scope.contains(f)));
      return;
    }
    let said = told;
    if (kind) {
      control(el, kind, here);
      if (kind !== 'combobox') return;
      said = true;
    } else if (!told || el.getAttribute('role') === 'alert') {
      const role = el.getAttribute('role');
      const type = role === 'alert' ? 'alert' : /^h[1-6]$/.test(el.localName) || role === 'heading' ? 'heading' : null;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && clean(n.data));
      const isLabel = el.localName === 'label' || el.localName === 'legend';
      if (type || own) {
        const text = clean(el.innerText);
        if (text && !isLabel) items.push({ type: type ?? (role === 'status' ? 'status' : 'text'), text, inScope: here });
        said = true;
      }
    }
    for (const child of el.shadowRoot?.children ?? []) visit(child, here, said);
    for (const child of el.children) visit(child, here, said);
  };
  visit(document.body, false, false);

  const puzzle = all('iframe').some((f) => /recaptcha|hcaptcha|turnstile|arkoselabs|funcaptcha/i.test(`${f.src} ${f.title}`)
    && !/size=invisible/.test(f.src));
  return { view: { title: document.title, url: document.location.href, items, puzzle }, els };
}

// {view, element(i), dispose()}: the page as it is now, with a hold on each control.
export async function readPage(page) {
  const handle = await page.evaluateHandle(readInPage);
  return {
    view: await handle.evaluate((r) => r.view),
    element: async (i) => (await handle.evaluateHandle((r, n) => r.els[n], i)).asElement(),
    dispose: () => handle.dispose().catch(() => {}),
  };
}

// One spelling for a label: no required star, no "(required)", any case.
export const plain = (text) => String(text ?? '').replace(/\*|\(required\)/gi, ' ').replace(/[’‘]/g, "'")
  .replace(/\s+/g, ' ').trim().toLowerCase();

// The fields in the part of the page that matters. Radio buttons of one question are one field, and so are
// tick boxes when isList says their question is one.
export function fieldsOf(view, isList = () => false) {
  const out = [];
  const grouped = new Map();
  for (const item of view.items) {
    if (item.type !== 'control' || !item.inScope || item.search || ['button', 'option'].includes(item.kind)) continue;
    const asList = item.kind === 'radio' || (item.kind === 'checkbox' && item.group && isList(item.group));
    if (!asList) {
      out.push({ ...item, label: item.label });
      continue;
    }
    const key = `${item.kind} ${plain(item.group || item.label)}`;
    if (!grouped.has(key)) {
      grouped.set(key, { kind: item.kind === 'radio' ? 'radio' : 'list', label: item.group || item.label, required: false, options: [] });
      out.push(grouped.get(key));
    }
    const field = grouped.get(key);
    field.required ||= item.required;
    field.options.push({ label: item.label, checked: item.checked, disabled: item.disabled, i: item.i, texts: item.texts });
  }
  return out;
}

// What a field holds now: text, the picked option's label ('' for none), the ticked labels, or true/false.
export function heldBy(field) {
  if (field.kind === 'radio') return field.options.find((o) => o.checked)?.label ?? '';
  if (field.kind === 'list') return field.options.filter((o) => o.checked).map((o) => o.label);
  if (field.kind === 'checkbox') return field.checked;
  if (field.kind === 'combobox' && /^(select|choose|pick)\b/i.test(field.value)) return '';
  return field.value;
}

export const isEmpty = (held) => held === '' || held === false || (Array.isArray(held) && held.length === 0);

const cut = (text, max = 300) => (text.length > max ? `${text.slice(0, max)}...` : text);

// The page as text for the agent: one line per heading, message, control or paragraph, in page order.
export function outline(view) {
  const lines = [];
  let group = '';
  for (const item of view.items) {
    if (item.type !== 'control') {
      lines.push(`${item.type}: ${cut(item.text)}`);
      continue;
    }
    const off = `${item.disabled ? ' (disabled)' : ''}${item.hidden ? ' (not visible)' : ''}`;
    const must = item.required ? ' (required)' : '';
    if (item.kind === 'button') {
      lines.push(`button "${cut(item.name, 80)}"${off}`);
      continue;
    }
    if (item.group && item.group !== group) lines.push(`question "${item.group}"${must}`);
    group = item.group;
    const indent = item.group ? '  ' : '';
    if (['radio', 'checkbox', 'option'].includes(item.kind)) {
      lines.push(`${indent}${item.kind} "${item.label}" ${item.checked ? '[x]' : '[ ]'}${off}`);
    } else {
      const holds = item.password ? '(password, not shown)' : JSON.stringify(cut(item.value));
      const offers = item.options ? `, offers: ${cut(item.options.join(' | '), 400)}` : '';
      lines.push(`${indent}${item.kind} "${item.label}"${must} = ${holds}${off}${offers}`);
    }
  }
  const max = 250;
  return lines.length > max ? [...lines.slice(0, max), `... and ${lines.length - max} more lines`] : lines;
}
