// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Small pieces shared by the admin pages: words for places, devices and times, and ways to lay out numbers.
import { avatar } from './avatar.js';
import { h, plural } from './dom.js';

const DAY = 24 * 60 * 60 * 1000;
export const KINDS = { private: 'With friends', random: 'Random', computer: 'Computer' };
export const DEVICES = { phone: 'Phone', tablet: 'Tablet', computer: 'Computer' };

// ---------------------------------------------------------------- words for things

const countries = new Intl.DisplayNames(undefined, { type: 'region', fallback: 'code' });
/** Cloudflare uses a few codes that aren't countries, such as T1 for the Tor network. */
export function countryName(code) {
  if (!code) return 'Unknown';
  if (code === 'T1') return 'Tor network';
  try { return countries.of(code); } catch { return code; }
}
export const place = (p) => [p.city, p.region !== p.city && p.region, p.country && countryName(p.country)].filter(Boolean).join(', ') || 'Unknown place';
export const deviceName = (d) => [d.browser, d.system && `on ${d.system}`].filter(Boolean).join(' ') || 'Unknown device';

const clock = (at) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** "14:05", "Yesterday 14:05" or "12 Dec 14:05". */
export function moment(at) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);
  const words = days === 0 ? clock(at) : days === 1 ? `Yesterday ${clock(at)}`
    : `${new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined })} ${clock(at)}`;
  return h('time', { datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString() }, words);
}
export function lasted(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : plural(Math.round(minutes / 1440), 'day');
}
/** Screen time is always in hours and minutes, because nobody looks at a screen for "2 days". */
export function screenTime(seconds) {
  const minutes = Math.round(seconds / 60);
  return seconds && !minutes ? 'under a minute' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
export const sum = (list) => list.reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------- layout

export const link = (href, ...children) => h('a', { href, 'data-link': true }, ...children);
export const who = (p) => h('a.who', { href: `/admin/player/${p.name}`, 'data-link': true }, avatar(p, 'small'), h('span', p.name));
export const figures = (list) => h('dl.record', list.map(([value, label]) => h('div', h('dd', value), h('dt', label))));
export const table = (label, head, rows) => h('div.scroll', h('table', { 'aria-label': label },
  h('thead', h('tr', head.map(([text, cls = '']) => h('th', { scope: 'col', class: cls }, text)))), h('tbody', rows)));

/** Counts as labelled bars, with a title unless it is ''. `say` names each one, and `value` says how many. */
export function shares(title, list, say = (name) => name ?? 'Unknown', value = (n) => n) {
  const most = Math.max(1, ...list.map((s) => s.n));
  return h('div', title && h('h3', title), list.length ? h('ul', list.map(({ name, n }) => {
    const bar = h('i', { 'aria-hidden': 'true' });
    bar.style.width = `${(n / most) * 100}%`;
    bar.hidden = !n;
    return h('li', h('span', say(name)), h('b', value(n)), bar);
  })) : h('p.muted', 'Nothing yet.'));
}
