// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Movement. Everything here does nothing for people who ask their device for less motion, or while the page is hidden.
import { h } from './dom.js';

const calm = matchMedia('(prefers-reduced-motion: reduce)');
/** Whether to skip movement just now. */
export const still = () => calm.matches || document.hidden;

/** Play one animation. Returns null if movement is off, so callers must not rely on it finishing. */
export function move(el, frames, options) {
  if (!el || still()) return null;
  return el.animate(frames, { easing: 'cubic-bezier(.2, .8, .3, 1)', fill: 'backwards', ...options });
}

/** Counts from one number to another, calling `show` with each step and always finishing on `to`. */
export function count(from, to, show, ms = 600) {
  if (from === to || still()) { show(to); return; }
  const start = performance.now();
  const step = (now) => {
    const done = Math.min(1, Math.max(0, (now - start) / ms));
    show(Math.round(from + (to - from) * (1 - (1 - done) ** 3)));
    if (done < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** A tile landing on the board. */
export const drop = (el, delay) => move(el, [
  { transform: 'translateY(-26px) scale(1.5)', opacity: 0, zIndex: 5 },
  { transform: 'translateY(2px) scale(.96)', opacity: 1, zIndex: 5, offset: 0.75 },
  { transform: 'none', opacity: 1, zIndex: 5 },
], { duration: 300, delay });

/** A word lighting up in its player's colour. */
export const glow = (el, delay) => move(el, [
  { filter: 'none', boxShadow: '0 0 0 0 transparent', zIndex: 2 },
  { filter: 'brightness(1.14)', boxShadow: '0 0 0 3px var(--p), 0 0 18px 3px var(--p)', zIndex: 2, offset: 0.25 },
  { filter: 'none', boxShadow: '0 0 0 0 transparent', zIndex: 2 },
], { duration: 1300, delay, easing: 'ease-out', fill: 'none' });

/** A quick "no", for a refused word. */
export const shake = (el) => move(el, [0, -5, 5, -4, 4, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 320, easing: 'linear' });

/** Points floating up from where a word was played. */
export function floatUp(board, square, text, delay) {
  if (still()) return;
  const el = h('span.points', { 'aria-hidden': 'true' }, text);
  board.append(el);
  el.style.left = `${Math.min(Math.max(square.offsetLeft + square.offsetWidth / 2, el.offsetWidth / 2), board.clientWidth - el.offsetWidth / 2)}px`;
  el.style.top = `${Math.max(square.offsetTop, 34)}px`;
  const rise = move(el, [
    { transform: 'translate(-50%, 0) scale(.6)', opacity: 0 },
    { transform: 'translate(-50%, -70%) scale(1)', opacity: 1, offset: 0.2 },
    { transform: 'translate(-50%, -90%) scale(1)', opacity: 1, offset: 0.75 },
    { transform: 'translate(-50%, -140%) scale(1)', opacity: 0 },
  ], { duration: 1700, delay });
  rise.onfinish = rise.oncancel = () => el.remove();
}

/** A short shower of letter tiles. */
export function celebrate() {
  if (still()) return;
  const layer = h('div.shower', { 'aria-hidden': 'true' });
  document.body.append(layer);
  const letters = 'RACKMATESWINNER';
  const falls = Array.from({ length: innerWidth < 600 ? 26 : 44 }, (_, k) => {
    const tile = h(`span.tile.p${k % 4}`, letters[k % letters.length]);
    tile.style.left = `${Math.random() * 100}%`;
    layer.append(tile);
    const turn = (Math.random() - 0.5) * 500;
    return move(tile, [
      { transform: `translate(0, -60px) rotate(${turn}deg)`, opacity: 1 },
      { opacity: 1, offset: 0.8 },
      { transform: `translate(${(Math.random() - 0.5) * 160}px, ${innerHeight + 60}px) rotate(0deg)`, opacity: 0.4 },
    ], { duration: 1900 + Math.random() * 1300, delay: Math.random() * 700, easing: 'cubic-bezier(.35, .1, .7, 1)', fill: 'both' });
  });
  Promise.allSettled(falls.map((f) => f.finished)).then(() => layer.remove());
}
