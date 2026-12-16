// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Columns for a number counted each day, with a tooltip and keyboard access.
import { h, svg } from './dom.js';

const HEIGHT = 130;
const PAD = { top: 14, right: 4, bottom: 24, left: 30 };
const DAY = 24 * 60 * 60 * 1000;

export const dayName = (at) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** `since` is midnight on the first day. `unit` is how to say a value, such as (n) => '3 players'. */
export function dailyChart(title, since, values, unit) {
  const dayOf = (i) => since + i * DAY + DAY / 2; // midday, so that clock changes can't move it to another date
  const top = niceTop(Math.max(...values));
  const tip = h('div.tip', { hidden: true });
  const plot = h('div.plot.daily', {
    tabindex: 0, role: 'img',
    'aria-label': `${title}, ${dayName(dayOf(0))} to ${dayName(dayOf(values.length - 1))}. Today: ${unit(values.at(-1))}. Use the left and right arrow keys to step through the days.`,
  }, tip);
  let width = 0;
  let picked = null;
  let columns = [];

  const slot = () => (width - PAD.left - PAD.right) / values.length;
  const bottom = HEIGHT - PAD.bottom;
  const y = (n) => bottom - (n / top) * (bottom - PAD.top);

  function draw() {
    const right = width - PAD.right;
    const wide = Math.max(2, slot() - 2);
    const text = (x, at, value, anchor) => svg('text', { x, y: at, 'text-anchor': anchor }, String(value));
    columns = values.map((n, i) => {
      const x = PAD.left + i * slot() + 1;
      const r = Math.min(4, wide / 2, bottom - y(n));
      return svg('path', { class: 'column', d: n
        ? `M${x} ${bottom}V${y(n) + r}q0 ${-r} ${r} ${-r}h${wide - 2 * r}q${r} 0 ${r} ${r}V${bottom}z` : '' });
    });
    plot.replaceChildren(svg('svg', { width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, 'aria-hidden': 'true' },
      ...[top, 0].flatMap((n) => [svg('line', { x1: PAD.left, x2: right, y1: y(n), y2: y(n), class: 'grid' }), text(PAD.left - 8, y(n) + 4, n, 'end')]),
      ...columns, text(PAD.left, HEIGHT - 6, dayName(dayOf(0)), 'start'), text(right, HEIGHT - 6, 'Today', 'end')), tip);
    if (picked !== null) pick(picked);
  }

  function pick(i) {
    picked = Math.min(values.length - 1, Math.max(0, i));
    columns.forEach((c, k) => c.classList.toggle('faded', k !== picked));
    tip.replaceChildren(h('b', unit(values[picked])), h('div.muted', dayName(dayOf(picked))));
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(PAD.left + (picked + 0.5) * slot(), half), width - half)}px`;
    tip.style.top = `${Math.max(-30, y(values[picked]) - tip.offsetHeight - 8)}px`;
  }
  function clear() {
    picked = null;
    tip.hidden = true;
    for (const c of columns) c.classList.remove('faded');
  }

  const follow = (event) => pick(Math.floor((event.clientX - plot.getBoundingClientRect().left - PAD.left) / slot()));
  plot.addEventListener('pointermove', follow);
  plot.addEventListener('pointerdown', follow);
  plot.addEventListener('pointerleave', clear);
  plot.addEventListener('blur', clear);
  plot.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    pick(picked === null ? values.length - 1 : picked + step);
  });
  new ResizeObserver(() => {
    if (plot.clientWidth && plot.clientWidth !== width) { width = plot.clientWidth; draw(); }
  }).observe(plot);
  return h('figure.days', h('figcaption', title), plot);
}

/** A round number at or above the highest value, for the top line. */
function niceTop(max) {
  for (let size = 1; ; size *= 10) for (const n of [1, 2, 3, 4, 5, 6, 8]) if (n * size >= max) return n * size;
}
