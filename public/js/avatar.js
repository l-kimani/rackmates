// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Draws players' avatars, and the window where you change yours.
import { COLOURS, PICTURES, avatarFor } from '../shared/avatars.js';
import { ask, h } from './dom.js';
import { icon, mark } from './icons.js';

const draw = (colour, sign, size) => h(`span.avatar.a-${colour}`, { class: size, 'aria-hidden': 'true' }, mark(sign));

/** `player` needs a name, and may have a saved avatar or be a computer. Sizes: "small", "" or "large". */
export function avatar(player, size = '') {
  if (player.computer) return h('span.avatar.a-slate', { class: size, 'aria-hidden': 'true' }, icon('robot'));
  const { colour, mark: sign } = avatarFor(player.name, player.avatar);
  return draw(colour, sign, size);
}

/** Resolves with the new avatar, or undefined if they changed their mind. */
export function chooseAvatar(player) {
  let { colour, mark: sign } = avatarFor(player.name, player.avatar);
  const preview = h('div.preview');
  const show = () => preview.replaceChildren(draw(colour, sign, 'large'), h('b', player.name));
  const group = (legend, name, values, current, look, onpick) => h(`fieldset.options.${name}`, h('legend', legend),
    values.map((value) => h('label',
      h('input', { type: 'radio', name, value, checked: value === current(), 'aria-label': value, onchange: () => { onpick(value); show(); } }), look(value))));
  const signs = (legend, values) => group(legend, 'sign', values, () => sign, (v) => h('span.choice', mark(v)), (v) => { sign = v; });
  show();
  return ask('Change your avatar', (done) => [
    preview,
    group('Colour', 'colour', COLOURS, () => colour, (v) => h(`span.choice.a-${v}`), (v) => { colour = v; }),
    signs('Picture', PICTURES),
    signs('Or a letter', [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']),
    h('div.row.end',
      h('button', { type: 'button', onclick: () => done() }, 'Cancel'),
      h('button.primary', { type: 'button', onclick: () => done(`${colour}-${sign}`) }, 'Save')),
  ]);
}
