// Small DOM helpers shared by the UI modules: elements, downloads, toasts and in-app questions.
export const $ = (s) => document.querySelector(s);

export function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

export function download(name, text, type = 'application/octet-stream') {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// Short note at the bottom. With an action (e.g. { label: 'Rückgängig', run }) it stays longer.
let toastTimer;
export function toast(text, action = null) {
  const t = $('#toast');
  t.replaceChildren(el('span', { textContent: text }));
  if (action) t.append(el('button', { type: 'button', textContent: action.label, onclick: () => { t.hidden = true; action.run(); } }));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 6000 : 2500);
}
export const hideToast = () => { $('#toast').hidden = true; };

// In-app question instead of prompt()/confirm()/alert(), one at a time.
// buttons: [label, value, className?]; the first one is the default for Enter.
// Resolves to { value, password, text }; value '' = cancelled (also Esc).
let asking = Promise.resolve();
export function ask(opts) {
  const next = asking.then(() => showAsk(opts));
  asking = next.catch(() => {});
  return next;
}
function showAsk({ title, text = '', password = false, input = null, label = '', maxLength = 40, buttons }) {
  const d = $('#ask');
  $('#ask-title').textContent = title;
  $('#ask-text').textContent = text;
  $('#ask-pw-wrap').hidden = !password;
  $('#ask-pw').value = '';
  $('#ask-input-wrap').hidden = input === null;
  $('#ask-input-label').textContent = label;
  $('#ask-input').value = input ?? '';
  $('#ask-input').maxLength = maxLength;
  $('#ask-buttons').replaceChildren(...buttons.map(([text, value, className], i) =>
    el('button', { textContent: text, value, className: className ?? (i === 0 ? 'primary' : '') })));
  d.returnValue = '';
  d.showModal();
  if (password) $('#ask-pw').focus();
  else if (input !== null) $('#ask-input').select();
  else if (buttons[0][2] === 'danger') $('#ask-buttons').lastElementChild.focus(); // Enter/Space must not delete by accident
  return new Promise((resolve) => d.addEventListener('close', () =>
    resolve({ value: d.returnValue, password: $('#ask-pw').value, text: $('#ask-input').value }), { once: true }));
}

export const confirmed = async (title, text, yes = 'OK', danger = false) =>
  (await ask({ title, text, buttons: [[yes, 'ok', danger ? 'danger' : 'primary'], ['Abbrechen', '']] })).value === 'ok';

// Text input; null = cancelled.
export async function promptText(title, label, value = '', maxLength = 40) {
  const r = await ask({ title, input: value, label, maxLength, buttons: [['OK', 'ok'], ['Abbrechen', '']] });
  return r.value ? r.text : null;
}

export const notify = (title, text = '') => ask({ title, text, buttons: [['OK', 'ok']] });
