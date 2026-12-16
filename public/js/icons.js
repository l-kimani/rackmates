// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Small pictures for avatars, badges and buttons, drawn on a 24 by 24 grid.
import { h, svg } from './dom.js';

const dot = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const spread = (xs, ys, draw) => ys.flatMap((y, row) => xs.map((x) => draw(x, y, row))).join('');

const PATHS = {
  star: 'M12 2.5l2.9 6.1 6.6.9-4.8 4.6 1.2 6.6L12 17.5l-5.9 3.2 1.2-6.6L2.5 9.5l6.6-.9z',
  heart: 'M12 20.5S3.5 15.4 3.5 9.3A4.7 4.7 0 0 1 12 6.6a4.7 4.7 0 0 1 8.5 2.7c0 6.1-8.5 11.2-8.5 11.2z',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  sun: `${dot(12, 12, 4.6)}M11 1.5h2V5h-2zM11 19h2v3.5h-2zM1.5 11H5v2H1.5zM19 11h3.5v2H19zM4.2 5.6l1.4-1.4 2.5 2.5-1.4 1.4zM15.9 17.3l1.4-1.4 2.5 2.5-1.4 1.4zM18.4 4.2l1.4 1.4-2.5 2.5-1.4-1.4zM6.7 15.9l1.4 1.4-2.5 2.5-1.4-1.4z`,
  bolt: 'M13.5 2L5 13.5h5.5L9.5 22 19 10h-6z',
  leaf: 'M20.5 3.5C9.5 3.5 4 8.5 4 14.5c0 1.7.5 3.2 1.3 4.4C7.8 14 11.5 10.8 16 9c-4 2.7-7 6.5-8.7 11.5 9.2 1.5 14-5.5 13.2-17z',
  crown: 'M3 7l4.5 4L12 4l4.5 7L21 7l-2 12.5H5z',
  gem: 'M6.5 4h11L22 9.5 12 21 2 9.5z',
  drop: 'M12 2.5s7 7.6 7 12.3a7 7 0 0 1-14 0C5 10.1 12 2.5 12 2.5z',
  flower: `${dot(12, 6.3, 3.6)}${dot(17.6, 10.4, 3.6)}${dot(15.5, 17, 3.6)}${dot(8.5, 17, 3.6)}${dot(6.4, 10.4, 3.6)}`,
  cat: `M4 3.5L9 7h6l5-3.5v10.3a8 7.2 0 0 1-16 0z${dot(8.8, 12.5, 1.3)}${dot(15.2, 12.5, 1.3)}`,
  ghost: `M5 21V10a7 7 0 0 1 14 0v11l-2.3-2-2.4 2-2.3-2-2.3 2-2.4-2z${dot(9.4, 10.5, 1.3)}${dot(14.6, 10.5, 1.3)}`,
  // Patterns fill the whole avatar
  dots: spread([2, 8.67, 15.33, 22], [2, 8.67, 15.33, 22], (x, y) => dot(x, y, 1.7)),
  stripes: [-18, -10, -2, 6, 14, 22].map((x) => `M${x} 24L${x + 24} 0h4L${x + 4} 24z`).join(''),
  checks: spread([0, 12], [0, 6, 12, 18], (x, y, row) => `M${x + (row % 2) * 6} ${y}h6v6h-6z`),
  // Badges and buttons
  trophy: 'M7 3h10v2h4v3a4.5 4.5 0 0 1-4.6 4.5A5 5 0 0 1 13.2 15v3H16v3H8v-3h2.8v-3a5 5 0 0 1-3.2-2.5A4.5 4.5 0 0 1 3 8V5h4zM5 7v1a2.5 2.5 0 0 0 2 2.4V7zM19 7h-2v3.4A2.5 2.5 0 0 0 19 8z',
  flame: 'M12.5 1.8c.7 4.2 6 6.2 6 12.4a6.5 6.5 0 0 1-13 0c0-2.6 1.2-4.3 2.5-5.7.3 1.7.9 2.6 1.9 3C9.3 8 10.2 4.3 12.5 1.8z',
  mountain: 'M1.5 20L9 6l4.2 7.6L15.5 10l7 10z',
  robot: `M11 2h2v3.5h-2zM6 5.5h12a2.5 2.5 0 0 1 2.5 2.5v9.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5V8A2.5 2.5 0 0 1 6 5.5z${dot(8.5, 11, 1.6)}${dot(15.5, 11, 1.6)}M8 15.2h8v1.8H8z`,
  sound: 'M4 9h4l5-4.5v15L8 15H4zM15.5 8.3l1.2-1.2a7 7 0 0 1 0 9.8l-1.2-1.2a5.2 5.2 0 0 0 0-7.4z',
  muted: 'M4 9h4l5-4.5v15L8 15H4zM15.2 9.7l1.2-1.2 2.3 2.3L21 8.5l1.2 1.2-2.3 2.3 2.3 2.3-1.2 1.2-2.3-2.3-2.3 2.3-1.2-1.2 2.3-2.3z',
};
const PATTERNS = ['dots', 'stripes', 'checks'];

export const icon = (name) => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: PATTERNS.includes(name) ? 'icon pattern' : 'icon' },
  svg('path', { d: PATHS[name], 'fill-rule': PATTERNS.includes(name) ? 'nonzero' : 'evenodd' }));

/** A picture if there is one by that name, otherwise the letter or number itself. */
export const mark = (name) => (PATHS[name] ? icon(name) : h('span', name));
