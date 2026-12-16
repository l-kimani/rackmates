// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// A rating line: one point per rated game, with a crosshair, keyboard access and a table.
import { h, ratingChange, svg } from './dom.js';

const START = 1200;
const HEIGHT = 190;
const PAD = { top: 18, right: 52, bottom: 26, left: 44 };

const day = (at) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

export function ratingChart(name, history) {
  const points = [{ rating: history[0].rating - history[0].change }, ...history];
  const ratings = points.map((p) => p.rating);
  const { ticks, low, high } = scale(Math.min(...ratings), Math.max(...ratings));
  const tip = h('div.tip', { hidden: true });
  const plot = h('div.plot', {
    tabindex: 0, role: 'img',
    'aria-label': `Rating over the last ${history.length} rated games, from ${ratings[0]} to ${ratings.at(-1)}. Use the left and right arrow keys to step through them.`,
  }, tip);
  let width = 0;
  let picked = null;
  let x;
  let y;
  let cross;

  function draw() {
    const right = width - PAD.right;
    const bottom = HEIGHT - PAD.bottom;
    x = (i) => PAD.left + (i / (points.length - 1)) * (right - PAD.left);
    y = (r) => bottom - ((r - low) / (high - low)) * (bottom - PAD.top);
    const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.rating).toFixed(1)}`).join('');
    const text = (tx, ty, value, anchor, cls = '') => svg('text', { x: tx, y: ty, 'text-anchor': anchor, class: cls }, String(value));
    cross = svg('g', { class: 'cross', visibility: 'hidden' },
      svg('line', { y1: PAD.top, y2: bottom }), svg('circle', { r: 5 }));
    const chart = svg('svg', { width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, 'aria-hidden': 'true' },
      ...ticks.flatMap((t) => [
        svg('line', { x1: PAD.left, x2: right, y1: y(t), y2: y(t), class: 'grid' }), text(PAD.left - 8, y(t) + 4, t, 'end')]),
      svg('path', { d: `${line}L${x(points.length - 1)} ${bottom}L${PAD.left} ${bottom}Z`, class: 'wash' }),
      svg('path', { d: line, class: 'line' }),
      svg('circle', { cx: x(points.length - 1), cy: y(ratings.at(-1)), r: 5, class: 'end' }),
      text(x(points.length - 1) + 10, y(ratings.at(-1)) + 5, ratings.at(-1), 'start', 'now'),
      text(PAD.left, HEIGHT - 6, day(history[0].at), 'start'),
      day(history[0].at) !== day(history.at(-1).at) ? text(right, HEIGHT - 6, day(history.at(-1).at), 'end') : '',
      cross);
    plot.replaceChildren(chart, tip);
    if (picked !== null) pick(picked);
  }

  function pick(i) {
    picked = i;
    const p = points[i];
    cross.setAttribute('visibility', 'visible');
    cross.firstChild.setAttribute('x1', x(i));
    cross.firstChild.setAttribute('x2', x(i));
    cross.lastChild.setAttribute('cx', x(i));
    cross.lastChild.setAttribute('cy', y(p.rating));
    tip.replaceChildren(h('b', p.rating), ' ', i ? ratingChange(p.change) : '', h('div.muted', i ? day(p.at) : p.rating === START ? 'Starting rating' : 'Before these games'));
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(x(i), half), width - half)}px`;
    tip.style.top = `${y(p.rating) > 80 ? y(p.rating) - tip.offsetHeight - 12 : y(p.rating) + 14}px`;
  }
  function clear() {
    picked = null;
    tip.hidden = true;
    cross?.setAttribute('visibility', 'hidden');
  }

  const follow = (event) => {
    const at = (event.clientX - plot.getBoundingClientRect().left - PAD.left) / (width - PAD.left - PAD.right);
    pick(Math.min(points.length - 1, Math.max(0, Math.round(at * (points.length - 1)))));
  };
  plot.addEventListener('pointermove', follow);
  plot.addEventListener('pointerdown', follow);
  plot.addEventListener('pointerleave', clear);
  plot.addEventListener('blur', clear);
  plot.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    pick(Math.min(points.length - 1, Math.max(0, (picked ?? points.length - 1 - step) + step)));
  });
  new ResizeObserver(() => {
    if (plot.clientWidth && plot.clientWidth !== width) { width = plot.clientWidth; draw(); }
  }).observe(plot);

  return h('div.chart', plot, h('details', h('summary', 'Show as a table'),
    h('div.scroll', h('table', { 'aria-label': `${name}’s rating after each game` },
      h('thead', h('tr', h('th', { scope: 'col' }, 'Date'), h('th.num', { scope: 'col' }, 'Change'), h('th.num', { scope: 'col' }, 'Rating'))),
      h('tbody', [...history].reverse().map((p) => h('tr', h('td', day(p.at)), h('td.num', ratingChange(p.change)), h('td.num', p.rating))))))));
}

/** Round tick values that cover the data with a little room either side. */
function scale(min, max) {
  const span = Math.max(max - min, 40);
  const step = [10, 20, 50, 100, 200, 500, 1000].find((s) => span / s <= 4) ?? 1000;
  const low = Math.floor((min - span * 0.08) / step) * step;
  const high = Math.ceil((max + span * 0.08) / step) * step;
  const ticks = [];
  for (let t = low; t <= high; t += step) ticks.push(t);
  return { ticks, low, high };
}
