// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// The whole site apart from the game screen: which page to show, signing in, home, leaderboard and profiles.
// Screens are functions that fill <main>. See docs/how-it-works.md for how they are kept up to date.
import { BADGES } from '../shared/badges.js';
import { CUSTOM, KEEP_ACTIVITY_DAYS, LEVEL_NAMES, MOVED, PACES, clockFor, customPace } from '../shared/options.js';
import { accountCard, confirmView, finishView, forgotView, googleButton, resetView, showNote } from './account.js';
import { alertState, turnOffAlerts, turnOnAlerts } from './alerts.js';
import { avatar, chooseAvatar } from './avatar.js';
import { ratingChart } from './chart.js';
import { confirmAction, duration, h, picker, plural, ratingChange, toast } from './dom.js';
import { mark } from './icons.js';
import { api, connect } from './net.js';
import { trackScreenTime } from './screen-time.js';
import { gameView } from './game-view.js';

const main = document.getElementById('main');
const header = document.getElementById('header');

/** What every screen shares. The game screen is handed this too, which is why some functions are on it. */
const app = {
  user: null,
  hub: null,
  favourites: new Map(), // lower-case name -> { name, online }
  blocked: new Set(), // lower-case names
  queue: null, // { size, waiting, since } while looking for players
  offers: { google: false, email: false }, // ways to sign in that this copy of Rackmates has been set up for
  go, signedIn, toast, setFavourite, inviteTo, newGame, playComputer, starButton, alertButton, headerButton,
};
let leaveView = null; // cleans up the current screen
let refresh = null; // redraws the current screen when favourites or the queue change
let reload = null; // fetches the current screen's data again

// ---------------------------------------------------------------- routes

/** Move to another page without loading the site again. Links with data-link come through here. */
function go(path) {
  if (path !== location.pathname) history.pushState(null, '', path);
  route();
}
window.addEventListener('popstate', route);
document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a[data-link]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  go(link.getAttribute('href'));
});

/** Leave the current screen and show the one for this address. */
function route() {
  leaveView?.();
  leaveView = null;
  refresh = null;
  reload = null;
  document.title = 'Rackmates';
  document.body.className = '';
  drawHeader();
  const path = location.pathname;
  const game = path.match(/^\/game\/([A-Za-z0-9]+)\/?$/);
  const player = path.match(/^\/player\/([A-Za-z0-9_]+)\/?$/);

  const admin = path.match(/^\/admin(?:\/(insights)|\/player\/([A-Za-z0-9_]+))?\/?$/);

  if (path === '/leaderboard') leaderboardView();
  else if (path === '/privacy') privacyView();
  else if (path === '/finish') finishView(main, app);
  else if (path === '/forgot') forgotView(main, app);
  else if (path === '/reset') resetView(main, app);
  else if (path === '/confirm') confirmView(main);
  else if (player) playerView(player[1]);
  else if (admin) openAdmin(admin[2], !!admin[1]);
  else if (!app.user) authView(game?.[1].toUpperCase());
  else if (game) {
    if (app.queue) stopQueue();
    document.body.className = 'in-game';
    const view = gameView(app, game[1].toUpperCase());
    main.replaceChildren(view.el);
    refresh = view.refresh;
    leaveView = view.close;
  } else homeView();
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

/** The admin pages have their own sign-in, nothing to do with players, and are fetched only when someone opens them. */
async function openAdmin(name, insights) {
  let close = null;
  let left = false;
  leaveView = () => { left = true; close?.(); };
  main.replaceChildren(h('p.loading', 'Loading…'));
  try {
    const { adminView } = await import('./admin.js');
    if (!left) close = adminView(main, name, insights);
  } catch { if (!left) main.replaceChildren(h('p.problem', 'Could not load this page. Check your connection and try again.')); }
}

const link = (href, ...children) => h('a', { href, 'data-link': true }, ...children);
/** A player's avatar and name, linking to their profile. */
const who = (player) => h('a.who', { href: `/player/${player.name}`, 'data-link': true }, avatar(player, 'small'), h('span', player.name));

function drawHeader() {
  const here = (path) => (location.pathname === path ? 'page' : undefined);
  header.replaceChildren(
    h('a.brand', { href: '/', 'data-link': true, 'aria-label': 'Rackmates home' },
      h('span.mark', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), h('span', 'Rackmates')),
    h('nav',
      h('a', { href: '/leaderboard', 'data-link': true, 'aria-current': here('/leaderboard') }, 'Leaderboard'),
      location.pathname.startsWith('/admin') && h('a', { href: '/admin', 'data-link': true, 'aria-current': here('/admin') }, 'Admin'),
      app.user
        ? h('a.me', { href: `/player/${app.user.name}`, 'data-link': true, 'aria-current': here(`/player/${app.user.name}`) }, avatar(app.user, 'small'), h('span', app.user.name))
        : h('a', { href: '/', 'data-link': true }, 'Sign in')),
  );
}

/** Put a button of the current screen's own in the header. It goes when the screen does. */
function headerButton(button) { header.querySelector('nav').prepend(button); }

// ---------------------------------------------------------------- signing in

/** The name of the site that had the link to Rackmates, if there was one. Not the page: only its name. */
const foundOn = (() => {
  try { const { hostname } = new URL(document.referrer); return hostname === 'accounts.google.com' ? null : hostname; } catch { return null; }
})(); // coming back from signing in with Google doesn't count

/** Sign up or sign in. Opening a game link while signed out comes here first, then carries on to the game. */
function authView(gameCode) {
  let mode = 'signup';
  const draw = (keep = {}) => {
    const creating = mode === 'signup';
    const problem = h('p.problem', { role: 'alert' });
    const name = h('input', {
      name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', maxlength: 16, required: true, value: keep.name ?? '',
    });
    const password = h('input', {
      name: 'password', type: 'password', autocomplete: creating ? 'new-password' : 'current-password', maxlength: 200, required: true,
    });
    const email = creating && app.offers.email && h('input', { name: 'email', type: 'email', autocomplete: 'email', maxlength: 254, value: keep.email ?? '' });
    const button = h('button.primary.big', { type: 'submit' }, creating ? 'Create account' : 'Sign in');
    const from = gameCode ? 'invite' : foundOn;
    const submit = async (event) => {
      event.preventDefault();
      button.disabled = true;
      problem.textContent = '';
      try {
        const { user } = await api(mode, { name: name.value.trim(), password: password.value, ...(creating && { from }) });
        signedIn(user);
        route();
        if (email?.value) {
          api('email', { email: email.value }).then(() => toast('Check your email for a link to confirm your address.', { ms: 7000 }), (error) => toast(error.message));
        }
      } catch (error) {
        problem.textContent = error.message;
        button.disabled = false;
      }
    };
    main.replaceChildren(h('div.welcome',
      h('section',
        h('h1', gameCode ? 'You’ve been invited to a game.' : 'A word game for you and your mates.'),
        h('p.lead', gameCode
          ? `Pick a username and you’ll go straight to game ${gameCode}.`
          : 'Two to four players, one board, live turns. Share a link with friends or get matched with someone new.'),
        sampleBoard()),
      h('form.card', { onsubmit: submit },
        h('h2', creating ? 'Pick a username' : 'Welcome back'),
        app.offers.google && [googleButton({ from }), h('p.or', 'or')],
        h('label', 'Username', name, creating && h('small', '3 to 16 letters, numbers or underscores. It’s yours alone.')),
        h('label', 'Password', password, creating && h('small', app.offers.email ? 'At least 8 characters.' : 'At least 8 characters. We can’t reset it yet, so save it somewhere safe.')),
        email && h('label', 'Email (optional)', email, h('small', 'So you can reset your password if you forget it.')),
        !creating && app.offers.email && h('p.switch', link('/forgot', 'Forgot your password?')),
        problem,
        button,
        h('p.switch', creating ? 'Already have an account? ' : 'New here? ',
          h('button.link', { type: 'button', onclick: () => { mode = creating ? 'signin' : 'signup'; draw({ name: name.value, email: email?.value }); } },
            creating ? 'Sign in' : 'Create an account')),
        h('p.muted', 'Rackmates notes when and where you visit from. ', link('/privacy', 'What we keep'))),
    ));
    if (matchMedia('(hover: hover)').matches) name.focus();
  };
  draw();
}

/** What a game looks like: each word in the colour of whoever played it. */
function sampleBoard() {
  const letters = ['.R....', 'MATES.', '.C..H.', '.K.DAY', '....R.', '..THEM'].join('');
  const owners = ['.0....', '10111.', '.0..2.', '.0.323', '....2.', '..0020'].join('');
  return h('div.sample', { 'aria-hidden': 'true' },
    [...letters].map((ch, i) => (ch === '.' ? h('span') : h(`span.tile.p${owners[i]}`, ch))));
}

/** Open the live connection that says we are online and brings invitations and turns. */
function signedIn(user) {
  app.user = user;
  app.hub?.close();
  app.hub = connect('/ws/hub', {
    onstatus(up) { if (up && app.queue) app.hub.send({ type: 'queue', size: app.queue.size }); },
    onmessage: fromHub,
    onend(code) { if (code === 4401) signedOut(); },
  });
  loadFavourites();
}

async function signOut() {
  await turnOffAlerts();
  await api('signout', {}).catch(() => {});
  signedOut();
}

function signedOut() {
  app.hub?.close();
  Object.assign(app, { hub: null, user: null, queue: null });
  app.favourites.clear();
  app.blocked.clear();
  go('/');
}

// ---------------------------------------------------------------- live messages

/** Messages that can arrive on any screen. */
function fromHub(message) {
  if (message.type === 'queued') {
    if (!app.queue) return;
    app.queue.waiting = message.waiting;
    refresh?.();
  } else if (message.type === 'matched') {
    app.queue = null;
    go(`/game/${message.code}`);
  } else if (message.type === 'queue-failed') {
    app.queue = null;
    toast(message.message);
    refresh?.();
  } else if (message.type === 'invite') {
    if (location.pathname === `/game/${message.code}`) return;
    toast(`${message.from} invited you to a game.`, {
      ms: 30_000,
      actions: [{ label: 'Join', run: () => go(`/game/${message.code}`) }, { label: 'Not now' }],
    });
  } else if (message.type === 'turn') {
    if (location.pathname === `/game/${message.code}`) return;
    reload?.();
    toast(`It’s your turn against ${message.against.join(', ')}.`, {
      ms: 15_000, actions: [{ label: 'Play', run: () => go(`/game/${message.code}`) }, { label: 'Later' }],
    });
  } else if (message.type === 'invited') {
    toast(message.ok ? `Invite sent to ${message.to}.` : `${message.to} isn’t online. Send them the link instead.`);
  } else if (message.type === 'presence') {
    const favourite = app.favourites.get(message.name.toLowerCase());
    if (favourite) { favourite.online = message.online; refresh?.(); }
  }
}

// ---------------------------------------------------------------- favourites, games, queue

async function loadFavourites() {
  try { useHome(await api('home')); } catch { /* the home screen reports its own errors */ }
}

function useHome({ favourites, blocked }) {
  app.blocked = new Set(blocked.map((name) => name.toLowerCase()));
  useFavourites(favourites);
}

function useFavourites(list) {
  app.favourites = new Map(list.map((f) => [f.name.toLowerCase(), f]));
  refresh?.();
}

async function setFavourite(name, on) {
  try { useFavourites((await api('favourite', { name, on })).favourites); } catch (error) { toast(error.message); }
}

/** A star that adds or removes a favourite, then replaces itself with its new state. */
function starButton(name) {
  const on = app.favourites.has(name.toLowerCase());
  const button = h('button.star', {
    type: 'button', 'aria-pressed': String(on), title: on ? 'Remove from favourites' : 'Add to favourites',
    'aria-label': `${on ? 'Remove' : 'Add'} ${name} ${on ? 'from' : 'to'} favourites`,
    async onclick() {
      button.disabled = true;
      await setFavourite(name, !on);
      if (button.isConnected) button.replaceWith(starButton(name));
    },
  }, on ? '★' : '☆');
  return button;
}

/** Start a private game and ask `invitees` to join. */
async function newGame(invitees = [], pace = chosenPace(chosen.friends)) {
  if (!pace) return;
  try {
    const { code } = await api('games', { pace });
    for (const name of invitees) inviteTo(name, code);
    go(`/game/${code}`);
  } catch (error) { toast(error.message); }
}

async function playComputer(computer = chosen.level, pace = chosenPace(chosen.computer)) {
  if (!pace) return;
  if (app.queue) stopQueue();
  try { go(`/game/${(await api('games', { computer, pace })).code}`); } catch (error) { toast(error.message); }
}

/** A button that turns "it's your turn" notifications on, or explains why it can't. Empty once they are on. */
function alertButton() {
  const box = h('div.alerts');
  alertState().then((state) => {
    if (state === 'off') {
      const button = h('button', {
        type: 'button',
        async onclick() {
          button.disabled = true;
          try { await turnOnAlerts(); toast('Done. We’ll tell you when it’s your turn.'); box.replaceChildren(); } catch (error) { toast(error.message); button.disabled = false; }
        },
      }, 'Tell me when it’s my turn');
      box.append(button);
    } else if (state === 'install') {
      box.append(h('p.muted', 'To get turn alerts on an iPhone or iPad, tap Share, then Add to Home Screen, and open Rackmates from there.'));
    } else if (state === 'blocked') {
      box.append(h('p.muted', 'Turn alerts are blocked in your browser’s settings for this site.'));
    }
  });
  return box;
}

function inviteTo(name, code) {
  if (!app.hub?.send({ type: 'invite', to: name, code })) toast('You’re offline just now. Try again in a moment.');
}

/** Look for a random game. If the connection drops, signedIn() joins the queue again once it is back. */
function startQueue(size) {
  app.queue = { size, waiting: 1, since: Date.now() };
  if (!app.hub.send({ type: 'queue', size })) toast('Reconnecting. We’ll look for players as soon as you’re back.');
  refresh?.();
}

function stopQueue() {
  app.queue = null;
  app.hub?.send({ type: 'unqueue' });
  refresh?.();
}

// ---------------------------------------------------------------- home

const OFFER_COMPUTER_MS = 30_000;
// Remembered while the page is open. `minutes` and `kind` describe the custom clock.
const chosen = {
  against: 'anyone', size: 2, level: 'easy',
  friends: { pace: 'turn', minutes: '3', kind: 'turn' },
  computer: { pace: 'day', minutes: '3', kind: 'turn' },
};
const paces = [...Object.entries(PACES).map(([key, { label }]) => [key, label]), ['custom', 'Custom']];

/** The clock picked on a card, or null (after saying why) if the custom one won't do. */
function chosenPace({ pace, minutes, kind }) {
  if (pace !== 'custom') return pace;
  const { min, max } = CUSTOM[kind];
  const custom = customPace(kind, Number(minutes));
  if (!custom) toast(`Pick from ${min} to ${max} minutes ${kind === 'turn' ? 'a turn' : 'each'}. Half minutes are fine.`);
  return custom;
}

/** One line saying which clock is set, with a button that opens the choices. Picking Custom shows boxes for the minutes. */
function clockPicker(name, choice) {
  const now = h('b');
  const describe = () => {
    now.textContent = choice.pace === 'custom'
      ? clockFor(customPace(choice.kind, Number(choice.minutes)))?.label ?? 'Custom' : PACES[choice.pace].label;
  };
  const minutes = h('input', {
    type: 'number', 'aria-label': 'Minutes', step: 0.5, inputmode: 'decimal', value: choice.minutes,
    oninput: () => { choice.minutes = minutes.value; describe(); },
  });
  const limits = () => { minutes.min = CUSTOM[choice.kind].min; minutes.max = CUSTOM[choice.kind].max; };
  const kind = h('select', { 'aria-label': 'How the minutes count', onchange: () => { choice.kind = kind.value; limits(); describe(); } },
    Object.entries(CUSTOM).map(([value, { unit }]) => h('option', { value, selected: value === choice.kind }, unit)));
  limits();
  const custom = h('div.custom', { hidden: choice.pace !== 'custom' }, minutes, kind);
  const options = h('div.clock-options', { id: `${name}-options`, hidden: !choice.open }, picker('Choose a clock', name, paces, choice.pace, (pace) => {
    choice.pace = pace;
    custom.hidden = pace !== 'custom';
    describe();
    if (pace === 'custom') minutes.focus();
  }), custom);
  const toggle = h('button.link', {
    type: 'button', 'aria-expanded': String(!!choice.open), 'aria-controls': `${name}-options`,
    onclick() {
      choice.open = !choice.open;
      options.hidden = !choice.open;
      toggle.textContent = choice.open ? 'Done' : 'Change';
      toggle.setAttribute('aria-expanded', String(choice.open));
    },
  }, choice.open ? 'Done' : 'Change');
  describe();
  return h('div.clock-picker', h('p', 'Clock: ', now, ' ', toggle), options);
}
const levels = Object.entries(LEVEL_NAMES);

/** The Play panel, games in progress, favourites and your record. */
async function homeView() {
  const playNow = h('section.card.now');
  const playing = h('section.card.playing', { hidden: true });
  const favourites = h('section.card.mates');
  const rest = h('div.stack.rest');
  let searching = '';

  const drawPlay = () => {
    if (app.queue) {
      playNow.dataset.showing = 'queue';
      const { size, waiting, since } = app.queue;
      const slow = Date.now() - since >= OFFER_COMPUTER_MS;
      playNow.replaceChildren(
        h('h2', 'Looking for players'),
        h('div.seats', { role: 'img', 'aria-label': `${waiting} of ${size} players found` },
          Array.from({ length: size }, (_, k) => h(`span.tile.p${k}`, { class: k < waiting ? '' : 'empty' }, k < waiting ? '✓' : ''))),
        h('p', `${waiting} of ${size} here. The game starts by itself once everyone’s in.`),
        slow && h('p', { role: 'status' }, 'It’s quiet right now. Fancy a game against the computer instead?') || '',
        h('div.row', slow && levels.map(([level, name]) => h('button.small', { type: 'button', onclick: () => playComputer(level, 'turn') }, name)),
          h('button.small', { type: 'button', onclick: stopQueue }, 'Stop looking')),
      );
      return;
    }
    // Leave the panel alone while someone is using it: only its tabs and the queue redraw it.
    if (playNow.dataset.showing === chosen.against) return;
    playNow.dataset.showing = chosen.against;
    playNow.replaceChildren(
      h('h2', 'Play'),
      picker('Who do you want to play?', 'against', [['anyone', 'Anyone'], ['friends', 'Friends'], ['computer', 'Computer']], chosen.against, (against) => {
        chosen.against = against;
        drawPlay();
        playNow.querySelector('input[name=against]:checked').focus();
      }),
      ...{ anyone: playAnyone, friends: playFriends, computer: playAgainstComputer }[chosen.against]());
  };

  const list = h('div');
  const drawFavourites = () => {
    const people = [...app.favourites.values()].sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
    list.replaceChildren(people.length
      ? h('ul.people', people.map((p) => personRow(p, p.online && h('button.small', { type: 'button', onclick: () => newGame([p.name]) }, 'Invite'))))
      : h('p.muted', 'Star the players you like and you’ll see here when they’re online.'));
  };
  const found = h('div');
  const search = h('input', {
    type: 'search', placeholder: 'Find a player by username', 'aria-label': 'Find a player by username', maxlength: 16, autocapitalize: 'none', spellcheck: 'false',
    async oninput() {
      const q = searching = search.value.trim();
      if (!q) { found.replaceChildren(); return; }
      await new Promise((r) => setTimeout(r, 200));
      if (q !== searching) return;
      try {
        const { players } = await api(`players?q=${encodeURIComponent(q)}`);
        if (q !== searching) return;
        found.replaceChildren(players.length ? h('ul.people.found', players.map((p) => personRow(p))) : h('p.muted', `No usernames start with “${q}”.`));
      } catch (error) { found.replaceChildren(h('p.problem', error.message)); }
    },
  });
  favourites.append(h('h2', 'Favourites'), search, found, list);

  main.replaceChildren(h('div.home', playNow, playing, favourites, rest));
  const mine = refresh = () => { drawPlay(); drawFavourites(); };
  refresh();
  // Once someone has waited a while, offer a game against the computer.
  const nudge = setInterval(() => {
    if (app.queue && !app.queue.offered && Date.now() - app.queue.since >= OFFER_COMPUTER_MS) { app.queue.offered = true; drawPlay(); }
  }, 1000);
  leaveView = () => clearInterval(nudge);

  const load = reload = async () => {
    try {
      const home = await api('home');
      if (refresh !== mine) return; // moved to another screen while loading
      useHome(home);
      playing.hidden = !home.playing.length;
      playing.replaceChildren(h('h2', 'Carry on playing'), h('ul.games', home.playing.map(gameInPlay)),
        home.playing.some((g) => clockFor(g.pace).slow) ? alertButton() : '');
      rest.replaceChildren(
        h('section.card', h('h2', 'Your record'), record(home.me)),
        h('section.card', h('h2', 'Recent games'), recentGames(home.recent, 'Your finished games will show up here.')),
      );
    } catch (error) {
      if (refresh === mine) rest.replaceChildren(h('section.card', h('p.problem', error.message)));
    }
  };
  await load();
}

// What the Play panel holds for each kind of game

const playAnyone = () => [
  picker('Players', 'size', [2, 3, 4].map((n) => [n, n]), chosen.size, (n) => { chosen.size = n; }),
  h('p', `We’ll match you with whoever’s around. Clock: ${PACES.turn.label}.`),
  h('button.primary.big', { type: 'button', onclick: () => startQueue(chosen.size) }, 'Find players'),
];

function playFriends() {
  const code = h('input', { 'aria-label': 'Game code', placeholder: 'Have a game code?', maxlength: 6, autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' });
  return [
    h('p', 'Start a game and share the link. Up to four can join.'),
    clockPicker('pace', chosen.friends),
    h('button.primary.big', { type: 'button', onclick: () => newGame() }, 'Start a game'),
    h('form.row', {
      onsubmit(event) {
        event.preventDefault();
        const value = code.value.trim().toUpperCase();
        if (/^[A-Z0-9]{6}$/.test(value)) go(`/game/${value}`);
        else toast('Game codes have six letters and numbers.');
      },
    }, code, h('button', { type: 'submit' }, 'Join')),
  ];
}

const playAgainstComputer = () => [
  picker('Level', 'level', levels, chosen.level, (level) => { chosen.level = level; }),
  clockPicker('computer-pace', chosen.computer),
  h('button.primary.big', { type: 'button', onclick: () => playComputer() }, 'Play the computer'),
  h('p', 'These games don’t change your rating.'),
];

function gameInPlay(g) {
  const left = g.deadline - Date.now();
  return h('li',
    h('span.faces', g.others.map((o) => avatar(o))),
    h('span.grow', names(g.others), h('div.muted',
      g.yourTurn === null ? clockFor(g.pace).label : g.yourTurn ? `${duration(left)} left` : 'Waiting for their turn')),
    g.yourTurn && h('span.yours', 'Your turn'),
    link(`/game/${g.code}`, g.yourTurn ? 'Play' : 'Open'));
}

/** One person in a list, with whether they are online and a star. */
function personRow(person, action) {
  return h('li',
    h('span.dot', { class: person.online ? 'on' : '', title: person.online ? 'Online' : 'Offline' }),
    who(person),
    h('span.sr', person.online ? 'online' : 'offline'),
    h('span.grow'), action, starButton(person.name));
}

const names = (others) => others.map((o) => o.name).join(', ') || 'nobody';

function record(me) {
  const stat = (value, label) => h('div', h('dd', value), h('dt', label));
  return h('dl.record',
    stat(me.rating, me.rank ? `rating, #${me.rank} overall` : 'starting rating'),
    stat(me.wins, 'won'),
    stat(me.losses, 'lost'),
    me.ties > 0 && stat(me.ties, 'tied'),
    stat(me.games ? me.bestGame : '–', 'best game'),
    stat(me.bestWord ? me.bestWordScore : '–', me.bestWord ? `best word, ${me.bestWord}` : 'best word'));
}

function recentGames(games, empty) {
  if (!games.length) return h('p.muted', empty);
  const word = { win: 'Won', loss: 'Lost', tie: 'Tied' };
  return h('ul.games', games.map((g) => {
    const practice = g.others.some((o) => o.computer);
    return h('li',
      h(`span.outcome.${g.outcome}`, g.counted || practice ? word[g.outcome] : 'Not counted'),
      h('span.grow', `${g.score} against `, g.others.map((o, k) => [k > 0 && ', ', o.computer ? o.name : link(`/player/${o.name}`, o.name), ` (${o.score})`])),
      practice ? h('span.muted', 'Practice') : ratingChange(g.ratingChange),
      h('time.muted', { datetime: new Date(g.at).toISOString() }, new Date(g.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })));
  }));
}

// ---------------------------------------------------------------- leaderboard and player pages

const BOARDS = [['all', 'All time'], ['month', 'This month'], ['week', 'This week']];
let board = 'all';

/** All time, this month or this week. The choice is remembered while the site is open. */
async function leaderboardView() {
  const note = h('p.muted');
  const body = h('div.stack');
  main.replaceChildren(h('section.card.wide', h('h1', 'Leaderboard'),
    picker('Show', 'board', BOARDS, board, (value) => { board = value; load(); }), note, body));
  let data;
  const draw = () => {
    if (!data) return;
    const { players, you, newcomers = [], until } = data;
    const period = until !== undefined;
    const mine = app.user?.name;
    note.textContent = period
      ? `Ranked by rating gained ${board === 'week' ? 'since Monday' : 'since the 1st'}. Everyone starts level again ${startsAgain(until)}.`
      : 'Ranked by rating. Everyone starts at 1200. Win to go up, lose to go down, and beating a stronger player is worth more.';
    const row = (p, rank) => h('tr', { class: p.name === mine ? 'me' : '' },
      h('td.num', rank),
      h('th', { scope: 'row' }, who(p), mine && p.name !== mine && starButton(p.name)),
      h('td.num', period ? ratingChange(p.gained) : h('b', p.rating)), h('td.num', p.wins), h('td.num', p.losses),
      period && h('td.num.extra', p.rating), h('td.num.extra', p.bestGame),
      !period && h('td.extra', p.bestWord ? `${p.bestWord} ` : '–', p.bestWord && h('span.muted', p.bestWordScore)));
    const head = [['#', 'num'], ['Player', ''], [period ? 'Gained' : 'Rating', 'num'], ['Won', 'num'], ['Lost', 'num'],
      period && ['Rating', 'num extra'], ['Best game', 'num extra'], !period && ['Best word', 'extra']].filter(Boolean);
    const listed = players.some((p) => p.name === mine);
    body.replaceChildren(
      players.length
        ? h('div.scroll', h('table',
          h('thead', h('tr', head.map(([text, cls]) => h('th', { scope: 'col', class: cls }, text)))),
          h('tbody', players.map((p, k) => row(p, k + 1)), you && !listed && row(you, you.rank))))
        : h('p', period ? `Nobody has finished a rated game this ${board} yet. The top spot is yours for the taking. ` : 'Nobody has finished a rated game yet. The top spot is yours for the taking. ', link('/', 'Play a game')),
      newcomers.length > 0 ? h('div.stack.newcomers', h('h2', 'Not ranked yet'),
        h('p.muted', 'New players join the leaderboard after their first rated game.'),
        h('ul', newcomers.map((p) => h('li', who(p))))) : '');
  };
  const current = refresh = draw;
  async function load() {
    const wanted = board;
    if (!data) body.replaceChildren(h('p.loading', 'Loading…'));
    try {
      const fresh = await api(wanted === 'all' ? 'leaderboard' : `leaderboard?period=${wanted}`);
      if (refresh !== current || wanted !== board) return;
      data = fresh;
      draw();
    } catch (error) { if (refresh === current) body.replaceChildren(h('p.problem', error.message)); }
  }
  await load();
}

function startsAgain(until) {
  const hours = Math.ceil((until - Date.now()) / 3_600_000);
  return hours <= 24 ? `in ${plural(hours, 'hour')}` : `in ${plural(Math.ceil(hours / 24), 'day')}`;
}

/** Anyone's profile. Your own also has sign out, your avatar and the people you've blocked. */
async function playerView(name) {
  const box = h('div.profile', h('section.card', h('p.loading', 'Loading…')));
  main.replaceChildren(box);
  const current = refresh = () => {};
  const load = async () => {
    try {
      const page = await api(`player?name=${encodeURIComponent(name)}`);
      if (refresh !== current) return;
      const { player, badges, history, rivals, versusYou, blocked, recent } = page;
      document.title = `${player.name} · Rackmates`;
      const other = app.user && !player.you;
      box.replaceChildren(...[
        h('section.card',
          h('div.row', avatar(player, 'large'), h('h1', player.name), other && !player.blocked && starButton(player.name), h('span.grow'),
            player.you && h('button', { type: 'button', onclick: () => changeAvatar(player) }, 'Change avatar'),
            player.you && h('button', { type: 'button', onclick: signOut }, 'Sign out'),
            other && player.online && h('button.primary', { type: 'button', onclick: () => newGame([player.name]) }, 'Invite to a game')),
          player.you ? h('p.muted', 'This is you.') : player.blocked ? h('p.muted', 'You’ve blocked this player.')
            : app.user ? h('p.muted', player.online ? 'Online now' : 'Offline') : '',
          record(player)),
        (player.you || badges.length > 0) && badgeCard(badges, player.you),
        history.length > 0 && h('section.card', h('h2', 'Rating'), ratingChart(player.name, history)),
        rivals.length > 0 && h('section.card', h('h2', 'Head to head'),
          versusYou && h('p', versusText(player.name, versusYou)),
          h('div.scroll', h('table',
            h('thead', h('tr', h('th', { scope: 'col' }, `${player.name} against`), ['Games', 'Ahead', 'Behind', 'Tied'].map((t) => h('th.num', { scope: 'col' }, t)))),
            h('tbody', rivals.map((r) => h('tr', { class: r.name === app.user?.name ? 'me' : '' },
              h('th', { scope: 'row' }, who(r)), h('td.num', r.games), h('td.num', r.ahead), h('td.num', r.behind), h('td.num', r.level)))))),
          h('p.muted', 'Who finished higher in the rated games they shared.')),
        h('section.card', h('h2', 'Recent games'), recentGames(recent, 'No finished games yet.'),
          app.user ? '' : h('p', link('/', 'Sign up or sign in'), ' to play and save your favourites.')),
        player.you && accountCard(),
        player.you && blocked.length > 0 && h('section.card', h('h2', 'Blocked players'),
          h('ul.people', blocked.map((b) => h('li', link(`/player/${b}`, b), h('span.grow'),
            h('button.small', { type: 'button', onclick: () => block(b, false) }, 'Unblock'))))),
        other && h('button.quiet', { type: 'button', onclick: () => block(player.name, !player.blocked) },
          player.blocked ? `Unblock ${player.name}` : `Block ${player.name}`),
        player.you && h('p.muted', link('/privacy', 'What Rackmates keeps about you')),
      ].filter(Boolean));
    } catch (error) { if (refresh === current) box.replaceChildren(h('section.card', h('p.problem', error.message), link('/', 'Back to home'))); }
  };

  async function changeAvatar(player) {
    const chosen = await chooseAvatar(player);
    if (!chosen) return;
    try {
      app.user = (await api('avatar', { avatar: chosen })).user;
      drawHeader();
      toast('Your new avatar is saved.');
      load();
    } catch (error) { toast(error.message); }
  }

  async function block(name, on) {
    if (on && !(await confirmAction(`Block ${name}?`, 'They won’t be able to invite you, join your games or be matched with you, and you won’t see their reactions. They aren’t told.', 'Block'))) return;
    try {
      useHome(await api('block', { name, on }));
      toast(on ? `${name} is blocked.` : `${name} is unblocked.`);
      load();
    } catch (error) { toast(error.message); }
  }
  await load();
}

/** Badges earned, newest first. On your own page the ones still to earn are listed too. */
function badgeCard(earned, mine) {
  const when = new Map(earned.map((b) => [b.badge, b.at]));
  const all = Object.keys(BADGES);
  const got = all.filter((b) => when.has(b)).sort((a, b) => when.get(b) - when.get(a));
  const item = (b) => h('li', { class: when.has(b) ? '' : 'locked' },
    h(`span.tile.badge-art.p${all.indexOf(b) % 4}`, { 'aria-hidden': 'true' }, mark(BADGES[b].art)),
    h('div', h('b', BADGES[b].name), !when.has(b) && h('span.sr', ' (not earned yet)'), h('div.muted', BADGES[b].how)));
  return h('section.card', h('div.row', h('h2', 'Badges'), h('span.muted', `${got.length} of ${all.length}`)),
    h('ul.badges', got.map(item), mine && all.filter((b) => !when.has(b)).map(item)));
}

/** `v` counts how often the player on this page finished ahead of you. */
function versusText(name, v) {
  const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
  const level = v.level ? ` You’ve tied ${times(v.level)}.` : '';
  if (!v.ahead && !v.behind) return `You and ${name} have only ever tied.`;
  if (v.ahead === v.behind) return `You and ${name} are level: each has finished ahead ${times(v.ahead)}.${level}`;
  return v.behind > v.ahead
    ? `You lead ${name} ${v.behind}–${v.ahead}.${level}` : `${name} leads you ${v.ahead}–${v.behind}.${level}`;
}

// ---------------------------------------------------------------- privacy

/** Has to match what the server really does: see src/activity.js, public/js/screen-time.js, src/room.js and src/new-words.js. */
function privacyView() {
  document.title = 'Privacy · Rackmates';
  const part = (title, ...items) => [h('h2', title), h('ul', items.map((text) => h('li', text)))];
  main.replaceChildren(h('section.card.wide.privacy',
    h('h1', 'What Rackmates keeps'),
    h('p', 'Rackmates has no adverts and doesn’t sell or share your information. This is everything it keeps, and who can see it.'),
    part('Anyone can see',
      'Your username, avatar, rating, badges, results and best words. They’re on your profile and the leaderboards.',
      'Signed-in players can also see whether you’re online, unless one of you has blocked the other.'),
    part('Only the people who run Rackmates can see',
      'When you create an account, sign in, sign out or visit, and when someone types the wrong password for your account.',
      'The internet address (IP address) you used, with the town, region, country, time zone and network it seems to belong to. It isn’t your exact location.',
      'The kind of device, system, browser and language you used.',
      'How long you had Rackmates on your screen each hour, and on which pages.',
      'How you found Rackmates: a friend’s game link, or the name of the website that linked here.',
      'Who you’ve favourited and blocked, which games you’re in and who you’re playing.',
      'When someone uses, or tries to use, the sign-in for the people who run Rackmates, with their address and device.'),
    h('p', `Addresses, devices, visits, screen time and admin sign-ins are deleted after ${KEEP_ACTIVITY_DAYS} days. They’re used to see how the site is doing, understand what players enjoy, fix problems and spot misuse.`),
    part('Kept to make the site work',
      'One cookie, which keeps you signed in for up to 90 days. There are no tracking cookies. The people who run Rackmates have one more, for their own sign-in.',
      'Your password, scrambled so that nobody can read it.',
      'If you sign in with Google, the number Google uses for your account, so that we know it’s you next time. Google also tells us your email address when you sign in, but we don’t keep it. Google learns that you use Rackmates.',
      'Your email address, if you add one. It’s used only to reset your password and to tell you about changes to your account. You can remove it from your profile at any time. The emails are sent for us by a company called Resend.',
      'A second cookie for up to 15 minutes while you sign in with Google.',
      'An address for sending turn alerts to your device, if you turn them on.',
      'The moves in each game, deleted 30 days after it ends. Your scores and results stay with your account.',
      'Words the game refused, kept for 120 days without your name, so that missing words can be added.'),
    h('p.muted', 'The site runs on Cloudflare, which handles every visit. The code is public, so you can ',
      h('a', { href: 'https://github.com/l-kimani/rackmates' }, 'check how it works or ask a question on GitHub'), '.')));
}

/** The page on screen, as counted for screen time. The admin pages aren't, because that isn't someone playing. */
function pageNow() {
  if (document.body.classList.contains('in-game')) return 'game';
  const [, first] = location.pathname.split('/');
  return first === 'admin' ? null : { '': 'home', leaderboard: 'leaderboard', player: 'profile' }[first] ?? 'other';
}

// ---------------------------------------------------------------- start

try {
  if (location.origin === MOVED.from) {
    location.replace(`/api/move?${new URLSearchParams({ to: location.pathname + location.search })}`);
    await new Promise(() => {}); // leaving, so don't start the game here
  }
  const { user, offers } = await api('me');
  app.offers = offers;
  showNote();
  if (user) signedIn(user);
  trackScreenTime((time) => app.hub?.send({ type: 'screen', ...time }), pageNow);
  route();
} catch (error) {
  drawHeader();
  main.replaceChildren(h('section.card.wide', h('p.problem', error.message),
    h('button', { type: 'button', onclick: () => location.reload() }, 'Try again')));
}
