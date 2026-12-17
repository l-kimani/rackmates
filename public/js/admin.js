// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// The admin pages: /admin and /admin/player/NAME. Anyone can load this file, but the server only answers a signed-in admin.
import { avatar } from './avatar.js';
import { ratingChart } from './chart.js';
import { dailyChart, dayName } from './daily-chart.js';
import { confirmAction, h, plural, ratingChange, toast } from './dom.js';
import { api as ask } from './net.js';
import { addPasskey, canUsePasskeys, usePasskey } from './passkeys.js';
import { KEEP_ACTIVITY_DAYS, clockFor } from '../shared/options.js';

const DAY = 24 * 60 * 60 * 1000;
const KINDS = { private: 'With friends', random: 'Random', computer: 'Computer' };
const DEVICES = { phone: 'Phone', tablet: 'Tablet', computer: 'Computer' };

const IDLE_MS = 30 * 60 * 1000; // as in src/admin-auth.js

let signedOut = () => {}; // shows the sign-in in place of whatever is on screen
let idle;

/** Ask the server. When the sign-in has ended, or nothing has been asked for half an hour, what is on screen is put away. */
async function api(path, body) {
  try {
    const answer = await ask(path, body);
    clearTimeout(idle);
    idle = setTimeout(() => signedOut('You were signed out because nothing happened for 30 minutes.'), IDLE_MS);
    return answer;
  } catch (error) {
    if (error.status === 401) signedOut();
    throw error;
  }
}

// ---------------------------------------------------------------- words for things

const countries = new Intl.DisplayNames(undefined, { type: 'region', fallback: 'code' });
/** Cloudflare uses a few codes that aren't countries, such as T1 for the Tor network. */
function countryName(code) {
  if (!code) return 'Unknown';
  if (code === 'T1') return 'Tor network';
  try { return countries.of(code); } catch { return code; }
}
const place = (p) => [p.city, p.region !== p.city && p.region, p.country && countryName(p.country)].filter(Boolean).join(', ') || 'Unknown place';
const deviceName = (d) => [d.browser, d.system && `on ${d.system}`].filter(Boolean).join(' ') || 'Unknown device';

const clock = (at) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** "14:05", "Yesterday 14:05" or "12 Dec 14:05". */
function moment(at) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);
  const words = days === 0 ? clock(at) : days === 1 ? `Yesterday ${clock(at)}`
    : `${new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined })} ${clock(at)}`;
  return h('time', { datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString() }, words);
}
function lasted(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : plural(Math.round(minutes / 1440), 'day');
}
/** Screen time is always in hours and minutes, because nobody looks at a screen for "2 days". */
function screenTime(seconds) {
  const minutes = Math.round(seconds / 60);
  return seconds && !minutes ? 'under a minute' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const sum = (list) => list.reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------- shared pieces

const query = (page, values = {}) => `admin/${page}?${new URLSearchParams({ offset: -new Date().getTimezoneOffset(), ...values })}`;
const link = (href, ...children) => h('a', { href, 'data-link': true }, ...children);
const who = (p) => h('a.who', { href: `/admin/player/${p.name}`, 'data-link': true }, avatar(p, 'small'), h('span', p.name));
const figures = (list) => h('dl.record', list.map(([value, label]) => h('div', h('dd', value), h('dt', label))));
const table = (label, head, rows) => h('div.scroll', h('table', { 'aria-label': label },
  h('thead', h('tr', head.map(([text, cls = '']) => h('th', { scope: 'col', class: cls }, text)))), h('tbody', rows)));

/** A list that grows: `fetchMore(last)` gets the next items and whether there are more after them. */
function growing(list, draw, { items, more }, fetchMore) {
  const add = (found) => list.append(...found.map(draw));
  add(items);
  let last = items.at(-1);
  const button = h('button.small', {
    type: 'button', hidden: !more,
    async onclick() {
      button.disabled = true;
      try {
        const next = await fetchMore(last);
        add(next.items);
        last = next.items.at(-1) ?? last;
        button.hidden = !next.more;
      } catch (error) { toast(error.message); }
      button.disabled = false;
    },
  }, 'Show more');
  return button;
}

/** A chart of screen time, in hours once there is enough of it. */
function screenChart(since, days) {
  const [size, name] = Math.max(...days) >= 7200 ? [3600, 'hours'] : [60, 'minutes'];
  return dailyChart(`Time on screen (${name})`, since, days.map((s) => s / size), (n) => screenTime(Math.round(n * size)));
}

const RESULTS = { '': 'All results', win: 'Won', loss: 'Lost', tie: 'Tied', playing: 'In progress' };

/** A player's games and how each one went. `first` is the first page, already loaded. */
function matchesCard(name, first) {
  const body = h('div.stack');
  const result = h('select', { 'aria-label': 'Result', onchange: load }, Object.entries(RESULTS).map(([value, text]) => h('option', { value }, text)));
  const get = (before) => api(query('matches', { name, result: result.value, ...(before && { before }) }));
  const row = (m) => {
    const practice = m.others.some((o) => o.computer);
    // Anyone who drops out is last whatever their score, so a loss with the top score can only mean that
    const dropped = m.outcome === 'loss' && m.others.length > 0 && m.others.every((o) => o.score < m.score);
    return h('tr', h('td', moment(m.at)),
      h('th', { scope: 'row' }, h(`span.outcome.${m.outcome ?? 'playing'}`, m.finishedAt ? RESULTS[m.outcome] : RESULTS.playing),
        dropped && h('span.muted', { title: 'Left the game or ran out of time' }, ' (dropped out)')),
      h('td.num', m.score ?? '–'),
      h('td', m.others.length ? m.others.map((o, k) => [k > 0 && ', ', o.computer ? o.name : link(`/admin/player/${o.name}`, o.name), m.finishedAt && ` (${o.score})`]) : 'Nobody'),
      h('td', KINDS[m.kind] ?? m.kind), h('td', clockFor(m.pace)?.label ?? ''), h('td', m.finishedAt ? lasted(m.finishedAt - m.startedAt) : '–'),
      h('td.num', ratingChange(m.ratingChange) ?? h('span.muted', !m.finishedAt ? '–' : practice ? 'Practice' : 'Not rated')));
  };
  function show(page) {
    const rows = table('Matches', [['When'], ['Result'], ['Score', 'num'], ['Against'], ['Kind'], ['Clock'], ['Lasted'], ['Rating', 'num']], []);
    const button = growing(rows.querySelector('tbody'), row, page, (last) => get(last.at));
    body.replaceChildren(...(page.items.length ? [rows, button] : [h('p.muted', result.value ? 'No matches with that result.' : 'No matches yet.')]));
  }
  async function load() {
    const wanted = result.value;
    try {
      const page = await get();
      if (wanted === result.value) show(page);
    } catch (error) { if (wanted === result.value) body.replaceChildren(h('p.problem', error.message)); }
  }
  show(first);
  return h('section.card', h('div.row', h('h2', 'Matches'), h('span.grow'), h('div.find', result)), body);
}

/** Sign-ins, visits and games, newest first. Names are left out on a player's own page. */
function activityCard(first, name) {
  const list = h('ul.activity');
  const subject = (item) => (name ? null : [who(item), ' ']);
  const say = {
    signup: (i) => [subject(i), name ? 'Created the account' : 'created an account'],
    signin: (i) => [subject(i), name ? 'Signed in' : 'signed in'],
    'signin-failed': (i) => ['Someone typed the wrong password', !name && [' for ', who(i)]],
    signout: (i) => [subject(i), name ? 'Signed out' : 'signed out'],
    visit: (i) => [subject(i), name ? 'Visited' : 'visited', i.here ? ', and is still here' : ` for ${lasted(i.until - i.at)}`],
    started: (i) => ['Game started: ', people(i)],
    finished: (i) => ['Game finished: ', people(i)],
  };
  const people = (i) => i.players.map((p, k) => [k > 0 && ', ', p.computer ? p.name : link(`/admin/player/${p.name}`, p.name),
    i.what === 'finished' && p.score !== null && p.score !== undefined && ` (${p.score})`]);
  const about = (i) => (i.code ? [KINDS[i.game] ?? i.game, clockFor(i.pace)?.label, i.code]
    : [i.device && deviceName(i), place(i), i.ip]).filter(Boolean).join(' · ');
  const draw = (i) => h('li', { class: i.what === 'signin-failed' ? 'warn' : '' },
    h('div.grow', h('div', say[i.what]?.(i) ?? i.what), h('div.muted', about(i))), moment(i.at));
  const button = growing(list, draw, first, (last) => api(query('activity', { before: last.at, ...(name && { name }) })));
  return h('section.card', h('h2', 'Activity'), first.items.length ? list : h('p.muted', 'Nothing yet.'), button,
    h('p.muted', `Visits, sign-ins, screen time and addresses are deleted after ${KEEP_ACTIVITY_DAYS} days.`));
}

// ---------------------------------------------------------------- pages

/** Fills `main`. Returns a function to call when leaving, so that a slow answer can't draw over the next screen. */
export function adminView(main, name) {
  let left = false;
  const box = h('div.admin', h('p.loading', 'Loading…'));
  main.replaceChildren(box);
  document.title = 'Admin · Rackmates';
  const load = async () => {
    try {
      const page = await api(query(name ? 'player' : 'overview', name && { name }));
      if (!left) box.replaceChildren(...(name ? playerPage(page) : frontPage(page, load)).filter(Boolean));
    } catch (error) {
      if (!left && error.status !== 401) box.replaceChildren(h('section.card', h('p.problem', error.message), link(name ? '/admin' : '/', 'Back')));
    }
  };
  signedOut = (why) => { clearTimeout(idle); if (!left) { document.title = 'Admin · Rackmates'; box.replaceChildren(signInCard(load, why)); } };
  load();
  return () => { left = true; clearTimeout(idle); };
}

/** Signing in with a passkey, or adding one with a setup code. */
function signInCard(done, why) {
  const problem = h('p.problem', { role: 'alert' });
  const buttons = [];
  const attempt = (action) => async (event) => {
    event.preventDefault();
    problem.textContent = '';
    for (const b of buttons) b.disabled = true;
    try {
      await action();
      await done();
    } catch (error) { problem.textContent = error.message; }
    for (const b of buttons) b.disabled = false;
  };
  const button = (cls, ...rest) => { const b = h(`button${cls}`, ...rest); buttons.push(b); return b; };
  if (!canUsePasskeys()) return h('section.card.admin-signin', h('h1', 'Admin'), h('p.problem', 'This browser can’t use passkeys. Try an up-to-date Chrome, Safari, Edge or Firefox.'));

  const code = h('input', { name: 'code', type: 'password', autocomplete: 'off', required: true, maxlength: 200 });
  return h('section.card.admin-signin',
    h('h1', 'Admin'),
    why && h('p', { role: 'status' }, why),
    h('p.muted', 'This is for the people who run Rackmates. Player accounts don’t work here.'),
    button('.primary.big', { type: 'button', onclick: attempt(async () => {
      const options = await ask('admin/signin-options', {});
      await ask('admin/signin', { response: await usePasskey(options) });
    }) }, 'Sign in with a passkey'),
    problem,
    h('details', h('summary', 'Add a passkey'),
      h('form', { onsubmit: attempt(async () => {
        const options = await ask('admin/setup-options', { code: code.value });
        await ask('admin/setup', { code: code.value, response: await addPasskey(options) });
      }) },
      h('label', 'Setup code', code),
      h('p.muted', 'The code set as ADMIN_SETUP_CODE in Cloudflare. Each code adds one passkey.'),
      button('', { type: 'submit' }, 'Add a passkey'))));
}

const LOG = {
  setup: 'Added a passkey', signin: 'Signed in', 'signin-failed': 'A passkey was refused', 'setup-failed': 'A setup code was refused',
  signout: 'Signed out', 'signout-all': 'Signed out everywhere', removed: 'Removed a passkey',
};

const signOutButton = (words, path) => h('button.small', {
  type: 'button',
  async onclick() {
    try {
      await api(path, {});
      signedOut('You’re signed out.');
    } catch (error) { if (error.status !== 401) toast(error.message); }
  },
}, words);

/** Who can open these pages, where they are signed in, and what has been tried. */
function securityCard() {
  const body = h('div.stack.access', h('p.muted', 'Loading…'));
  const remove = async (id) => {
    if (!(await confirmAction('Remove this passkey?', 'It will stop working straight away. You’d need a new setup code to add it again.', 'Remove'))) return;
    try {
      await api('admin/remove-passkey', { id });
      load();
    } catch (error) { if (error.status !== 401) toast(error.message); }
  };
  const about = (d) => [deviceName(d), place(d), d.ip].filter(Boolean).join(' · ');
  const line = (title, detail, end) => h('li', h('div.grow', h('div', title), h('div.muted', detail)), end);
  async function load() {
    try {
      const { passkeys, sessions, log } = await api('admin/security');
      body.replaceChildren(
        h('h3', 'Passkeys'),
        h('ul.activity', passkeys.map((p) => line(`Added with ${p.label}`, [p.host, ' · Last used ', moment(p.usedAt)],
          p.yours ? h('span.yours', 'In use') : h('button.small', { type: 'button', onclick: () => remove(p.id) }, 'Remove')))),
        h('h3', 'Signed in now'),
        h('ul.activity', sessions.map((s) => line(about(s), ['Since ', moment(s.at)], s.yours && h('span.yours', 'This browser')))),
        h('div.row', signOutButton('Sign out everywhere', 'admin/signout-all')),
        h('details', h('summary', 'Latest sign-ins and changes'),
          h('ul.activity', log.map((i) => h('li', { class: i.what.endsWith('-failed') ? 'warn' : '' },
            h('div.grow', h('div', LOG[i.what] ?? i.what, i.passkey && i.what !== 'signout' && ` (${i.passkey})`), h('div.muted', about(i))), moment(i.at))))),
      );
    } catch (error) { if (error.status !== 401) body.replaceChildren(h('p.problem', error.message)); }
  }
  load();
  return h('section.card', h('h2', 'Admin access'), body);
}

function frontPage(page, reload) {
  const { totals, days, online, playing } = page;
  const refresh = h('button.small', { type: 'button', onclick() { refresh.disabled = true; reload(); } }, 'Refresh');
  const players = (n) => plural(n, 'player');
  const games = (n) => plural(n, 'game');
  return [
    h('section.card',
      h('div.row', h('h1', 'Admin'), h('span.grow'), h('span.muted', 'As of ', moment(page.now)), refresh, signOutButton('Sign out', 'admin/signout')),
      figures([[totals.players, 'players'], [online.length, 'online now'], [totals.today, 'active today'], [totals.week, 'active in 7 days'],
        [totals.month, 'active in 30 days'], [totals.joined, 'joined in 7 days'], [playing, 'games in progress'], [totals.finished, 'games finished in 7 days']]),
      online.length > 0 && h('div.online', h('h2', 'Online now'), h('ul', online.map((p) => h('li', who(p)))))),
    h('section.card', h('h2', 'Last 30 days'),
      h('div.charts',
        dailyChart('Active players', days.since, days.active, players),
        dailyChart('New players', days.since, days.joined, players),
        dailyChart('Games finished', days.since, days.finished, games),
        screenChart(days.since, days.screen)),
      page.trackedSince > days.since && h('p.muted', `Activity has been recorded since ${dayName(page.trackedSince)}, so earlier days show no active players.`),
      h('details', h('summary', 'Show as a table'), table('Each of the last 30 days',
        [['Day'], ['Active players', 'num'], ['New players', 'num'], ['Games finished', 'num'], ['Time on screen', 'num']],
        days.active.map((n, i) => h('tr', h('td', dayName(days.since + i * DAY + DAY / 2)), [n, days.joined[i], days.finished[i], screenTime(days.screen[i])].map((v) => h('td.num', v)))).reverse()))),
    playersCard(),
    h('section.card', h('h2', 'Where and how people play'), h('p.muted', 'Devices used in the last 30 days.'),
      h('div.shares',
        shares('Players by country', page.countries, countryName), shares('Kind of device', page.kinds, (k) => DEVICES[k] ?? 'Unknown'),
        shares('System', page.systems), shares('Browser', page.browsers))),
    activityCard(page),
    securityCard(),
  ];
}

/** Counts as labelled bars, the longest first. */
function shares(title, list, say = (name) => name ?? 'Unknown') {
  const most = Math.max(...list.map((s) => s.n));
  return h('div', h('h3', title), list.length ? h('ul', list.map(({ name, n }) => {
    const bar = h('i', { 'aria-hidden': 'true' });
    bar.style.width = `${(n / most) * 100}%`;
    return h('li', h('span', say(name)), h('b', n), bar);
  })) : h('p.muted', 'Nothing yet.'));
}

const ORDERS = { seen: 'Last seen', joined: 'Newest', rating: 'Rating', games: 'Most games', time: 'Most time' };

/** Everyone, with a search box. Typing waits a moment before asking, and only the latest answer is shown. */
function playersCard() {
  const body = h('div.stack');
  const search = h('input', { type: 'search', placeholder: 'Find a player', 'aria-label': 'Find a player', maxlength: 16, autocapitalize: 'none', spellcheck: 'false', oninput: () => load(200) });
  const order = h('select', { 'aria-label': 'Order', onchange: () => load() }, Object.entries(ORDERS).map(([value, text]) => h('option', { value }, text)));
  const row = (p) => h('tr', h('th', { scope: 'row' }, who(p)),
    h('td', p.online ? h('span.yours', 'Online') : p.lastSeen ? moment(p.lastSeen) : h('span.muted', 'Not yet')),
    h('td', p.lastSeen ? place(p) : '–'), h('td', p.lastSeen ? deviceName(p) : '–'),
    h('td.num', screenTime(p.screen)), h('td.num', p.played), h('td.num', p.games ? p.rating : '–'), h('td', dayName(p.joined)));
  let asked = 0;
  async function load(wait = 0) {
    const mine = ++asked;
    await new Promise((done) => { setTimeout(done, wait); });
    if (mine !== asked) return;
    const values = { q: search.value.trim(), order: order.value };
    let shown = 0;
    const get = async () => {
      const { players, more } = await api(query('players', { ...values, from: shown }));
      shown += players.length;
      return { items: players, more };
    };
    try {
      const first = await get();
      if (mine !== asked) return;
      const rows = table('Players', [['Player'], ['Last seen'], ['Place'], ['Device'], ['Time, 30 days', 'num'], ['Games', 'num'], ['Rating', 'num'], ['Joined']], []);
      const button = growing(rows.querySelector('tbody'), row, first, get);
      body.replaceChildren(...(first.items.length ? [rows, button] : [h('p.muted', 'No players match that.')]));
    } catch (error) { if (mine === asked) body.replaceChildren(h('p.problem', error.message)); }
  }
  load();
  return h('section.card', h('div.row', h('h2', 'Players'), h('span.grow'), h('div.find', search, order)), body);
}

function playerPage(page) {
  const { player, kinds, devices, history, badges, screen } = page;
  const total = (key) => sum(kinds.map((k) => k[key]));
  const lost = total('games') - total('won') - total('tied');
  document.title = `${player.name} · Admin · Rackmates`;
  const share = (won, games) => (games ? `${Math.round((won / games) * 100)}%` : '–');
  return [
    h('section.card',
      h('div.row', link('/admin', '← Admin')),
      h('div.row', avatar(player, 'large'), h('div', h('h1', player.name), h('p.muted', page.online ? 'Online now' : devices.length ? ['Last seen ', moment(devices[0].last_at)] : 'Not seen yet',
        ' · Joined ', dayName(page.joined))), h('span.grow'), link(`/player/${player.name}`, 'Public profile')),
      figures([[player.rating, player.rank ? `rating, #${player.rank} overall` : 'starting rating'], [total('games'), `matches finished, ${page.playing} in progress`],
        [total('won'), total('tied') ? `won, ${total('tied')} tied` : 'won'], [lost, 'lost'],
        [screenTime(screen.days.at(-1)), 'on screen today'], [screenTime(sum(screen.days.slice(-7))), 'on screen in 7 days'],
        [screenTime(sum(screen.days)), 'on screen in 30 days'], [page.activeDays, 'days active of the last 30']]),
      h('p.muted', `${plural(badges.length, 'badge')} · Favourited by ${plural(page.fans, 'player')} · Blocked by ${plural(page.blockedBy, 'player')}`)),
    matchesCard(player.name, page.matches),
    h('section.card', h('h2', 'Progress'),
      history.length ? ratingChart(player.name, history) : h('p.muted', 'No rated games yet.'),
      kinds.length > 0 && table('Finished games by kind', [['Finished games'], ['Played', 'num'], ['Won', 'num'], ['Lost', 'num'], ['Tied', 'num'], ['Win rate', 'num'], ['Average score', 'num'], ['Best score', 'num']],
        kinds.map((k) => h('tr', h('th', { scope: 'row' }, KINDS[k.kind] ?? k.kind), h('td.num', k.games), h('td.num', k.won), h('td.num', k.games - k.won - k.tied), h('td.num', k.tied), h('td.num', share(k.won, k.games)),
          h('td.num', k.average ?? '–'), h('td.num', k.best ?? '–')))),
      player.bestWord && h('p.muted', `Best word in a rated game: ${player.bestWord}, for ${player.bestWordScore}.`)),
    h('section.card', h('h2', 'Screen time'),
      screenChart(screen.since, screen.days),
      h('p.muted', `${sum(screen.days) ? `${Math.round((screen.playing / sum(screen.days)) * 100)}% of it was in games. ` : ''}Counts only while Rackmates is showing and has been touched in the last five minutes.`)),
    h('section.card', h('h2', 'Devices'),
      devices.length ? h('ul.devices', devices.map(deviceRow)) : h('p.muted', 'None yet. Devices are listed from the player’s next visit.'),
      devices.length > 0 && h('p.muted', 'Places are worked out from the address, so they can be the wrong town, or anywhere at all for someone using a VPN.')),
    activityCard(page, player.name),
  ];
}

function deviceRow(d) {
  const fact = (label, value) => value && h('div', h('dt', label), h('dd', value));
  return h('li',
    h('div.row', h('b', deviceName(d)), d.kind && h('span.muted', DEVICES[d.kind]), h('span.grow'),
      d.here ? h('span.yours', 'Here now') : h('span.muted', d.signedIn ? 'Signed in' : 'Signed out')),
    h('dl.facts', fact('IP address', d.ip), fact('Place', place(d)), fact('Network', d.network), fact('Time zone', d.timezone), fact('Language', d.language),
      fact('Browser version', d.version), fact('First seen', moment(d.first_at)), fact('Last seen', moment(d.last_at))));
}
