// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Small helpers for building the page.
/** h('button.primary', { onclick }, 'Play') — text is always inserted as text, never as HTML. */
export function h(spec, props, ...children) {
  if (props instanceof Node || typeof props !== 'object' || Array.isArray(props)) {
    if (props !== null && props !== undefined) children.unshift(props);
    props = null;
  }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.classList.add(...value.split(' ').filter(Boolean));
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

/** Like h, for SVG elements. */
export function svg(tag, attributes, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

/** A short message at the edge of the screen. `actions` are buttons, each { label, run }. */
export function toast(message, { actions = [], ms = 4500 } = {}) {
  const close = () => el.remove();
  const el = h('div.toast', h('span', message),
    actions.map(({ label, run }) => h('button.small', { type: 'button', onclick: () => { close(); run?.(); } }, label)));
  document.getElementById('toasts').append(el);
  setTimeout(close, ms);
  return close;
}

/** Opens a modal and resolves with whatever `done` is called with (undefined if dismissed). */
export function ask(title, build) {
  return new Promise((resolve) => {
    let answer;
    const dialog = h('dialog', { 'aria-label': title });
    const done = (value) => { answer = value; dialog.close(); };
    dialog.append(h('h2', title), ...[build(done)].flat());
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Asks yes or no. Resolves with true only if they press `yes`. */
export const confirmAction = (title, text, yes, no = 'Cancel') => ask(title, (done) => [
  h('p', text),
  h('div.row.end',
    h('button', { type: 'button', onclick: () => done(false) }, no),
    h('button.primary', { type: 'button', onclick: () => done(true) }, yes)),
]);

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "+12" or "−8" after a rated game, and nothing for a game that did not count. */
export const ratingChange = (n) => (n === null || n === undefined ? null
  : h('span.change', { class: n > 0 ? 'up' : '', title: 'Rating change', 'aria-label': `Rating ${n < 0 ? 'down' : 'up'} ${Math.abs(n)}` },
    `${n < 0 ? '−' : '+'}${Math.abs(n)}`));

/** 95000 -> "1:35", and from an hour up "5h 10m". */
export function duration(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A row of radio buttons drawn as tiles. `choices` is [value, label] pairs. */
export function picker(legend, name, choices, value, onpick) {
  return h('fieldset.picker', h('legend', legend), choices.map(([v, label]) => h('label',
    h('input', { type: 'radio', name, value: v, checked: v === value, onchange: () => onpick(v) }), h('span', label))));
}
