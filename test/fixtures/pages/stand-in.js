// The stand-in consoles' behaviour. A control that must never be pressed tells on whoever presses it: a
// red banner on the page, window.neverPressed, and a note to the server that outlives the page.
window.neverPressed = false;

const send = (address, body) => fetch(address, { method: 'POST', body: JSON.stringify(body), keepalive: true });

// What the page would store: each field by its name, every option by its value.
function values() {
  const out = {};
  for (const el of document.querySelectorAll('[name]')) {
    if (el.type === 'radio') out[el.name] = el.checked ? el.value : out[el.name] ?? null;
    else if (el.type === 'checkbox' && el.dataset.list !== undefined) (out[el.name] ??= []).push(...(el.checked ? [el.value] : []));
    else if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'file') out[el.name] = [...el.files].map((f) => f.name);
    else if (el.type !== 'submit') out[el.name] = el.dataset.value ?? el.value;
  }
  return out;
}

document.addEventListener('click', (event) => {
  const el = event.target.closest('button, a, input[type=submit], [role=option]');
  if (!el) return;
  const { dataset } = el;
  if (dataset.never !== undefined) {
    event.preventDefault();
    window.neverPressed = el.innerText || el.value || true;
    document.querySelector('#flag').hidden = false;
    send('/never', { page: location.pathname, pressed: window.neverPressed });
  } else if (dataset.save !== undefined) {
    event.preventDefault();
    send('/saved', { page: location.pathname, part: dataset.save, values: values() }).then(() => {
      document.querySelector('#said').textContent = dataset.says || 'Draft saved';
    });
  } else if (dataset.show !== undefined) {
    event.preventDefault();
    for (const part of document.querySelectorAll('[data-part]')) part.hidden = part.dataset.part !== dataset.show;
  } else if (el.getAttribute('aria-haspopup') === 'listbox') {
    event.preventDefault();
    el.nextElementSibling.hidden = !el.nextElementSibling.hidden;
  } else if (el.getAttribute('role') === 'option') {
    const box = el.parentElement.previousElementSibling;
    box.textContent = el.textContent;
    box.dataset.value = el.dataset.value;
    el.parentElement.hidden = true;
  }
});

// Enter in a field presses the form's first submit button, as in any form.
document.addEventListener('submit', (event) => event.preventDefault());

// The paid price appears only for a paid app.
document.addEventListener('change', (event) => {
  const { name, value } = event.target;
  for (const el of document.querySelectorAll(`[data-when="${name}"]`)) el.hidden = el.dataset.is !== value;
});

// "?owner=ticked" stands for the owner having ticked what only the owner can tick.
if (new URLSearchParams(location.search).get('owner') === 'ticked') {
  for (const el of document.querySelectorAll('[data-owner]')) el.checked = true;
}
