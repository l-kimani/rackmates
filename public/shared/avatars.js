// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Avatars are saved as "colour-mark", such as "indigo-star" or "rose-M". Anyone who hasn't picked one gets one from their name.
export const COLOURS = ['indigo', 'plum', 'rose', 'brick', 'ochre', 'forest', 'ocean', 'slate'];
export const PICTURES = ['star', 'heart', 'moon', 'sun', 'bolt', 'leaf', 'crown', 'gem', 'drop', 'flower', 'cat', 'ghost', 'dots', 'stripes', 'checks'];

export function validAvatar(text) {
  if (typeof text !== 'string') return false;
  const [colour, mark, extra] = text.split('-');
  return extra === undefined && COLOURS.includes(colour) && (PICTURES.includes(mark) || /^[A-Z0-9]$/.test(mark ?? ''));
}

export function avatarFor(name, saved) {
  if (validAvatar(saved)) {
    const [colour, mark] = saved.split('-');
    return { colour, mark };
  }
  const total = [...name.toLowerCase()].reduce((sum, ch) => sum * 31 + ch.charCodeAt(0) >>> 0, 7);
  return { colour: COLOURS[total % COLOURS.length], mark: (name.match(/[a-z0-9]/i)?.[0] ?? 'R').toUpperCase() };
}
