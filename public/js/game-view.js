// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// The game screen: the waiting room, the board, your tiles and the result.
//
// `game` is the last state the server sent and is never changed here. `tiles` is what you are doing with your own tiles,
// which nobody else sees until you press Play. draw() works out the screen from those two.
import {
  CENTRE, PREMIUMS, RACK_SIZE, SIZE, VALUES, evaluatePlay, isBlankTile, tileValue,
} from '../shared/engine.js';
import { BADGES } from '../shared/badges.js';
import { LEVEL_NAMES, REACTIONS, clockFor } from '../shared/options.js';
import { avatar } from './avatar.js';
import { ask, confirmAction, duration, h, plural, ratingChange } from './dom.js';
import { icon, mark } from './icons.js';
import { celebrate, count, drop, floatUp, glow, move, shake, still } from './motion.js';
import { connect } from './net.js';
import { play as sound, setSound, soundOn } from './sound.js';

const touch = matchMedia('(pointer: coarse)').matches;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PREMIUM = {
  l: ['l2', '2L', 'double letter'], L: ['l3', '3L', 'triple letter'],
  w: ['w2', '2W', 'double word'], W: ['w3', '3W', 'triple word'],
};

/** `app` is the shared object from app.js. Returns the element to show, and how to redraw and close it. */
export function gameView(app, code) {
  const el = h('div.game', h('p.loading', 'Joining the game…'));
  let game = null;
  let clockOffset = 0; // the server's time minus ours, in ms
  let online = true;
  let built = false; // whether the table is on screen, rather than the waiting room

  // My tiles. `at` is a square while a tile is laid out but not played; `as` is the letter a blank stands for.
  let tiles = [];
  let nextKey = 1;
  let picked = null; // the rack tile waiting to be put somewhere
  let cursor = null; // where typing goes: { i, down }, plus `first`, the direction it started in
  let order = 0; // when each tile was laid, so Backspace undoes the latest
  let sending = false; // a turn is on its way to the server
  let notice = ''; // a problem to show above the rack
  const squares = [];
  const bubbles = new Map(); // seat -> reaction showing next to their name
  const ui = {}; // the table's elements, made by build()
  let spot = null; // the earlier play being looked at, as its place in the log
  let shown = []; // each seat's score as drawn, while it counts up to the real one

  const socket = connect(`/ws/game/${code}`, {
    onstatus(up) { online = up; if (up) sending = false; if (built) draw(); },
    onmessage(message) {
      if (message.type === 'refused') {
        sending = false;
        notice = message.message;
        if (game?.status === 'waiting') app.toast(notice);
        else {
          draw();
          sound.no();
          for (const t of pending()) shake(squares[t.at]);
        }
      } else if (message.type === 'state') receive(message);
      else if (message.type === 'reaction') showReaction(message);
    },
    onend(status, reason) {
      if (status === 4000) { app.go('/'); return; }
      clearInterval(ticker);
      el.replaceChildren(h('section.card.wide', h('h1', 'You can’t join this game'), h('p', reason || 'The connection closed.'),
        h('a', { href: '/', 'data-link': true }, 'Back to home')));
    },
  });
  const ticker = setInterval(tick, 250);

  /** A new state from the server. Anything you had laid out stays where it was, if it still fits. */
  function receive({ now, game: next }) {
    clockOffset = now - Date.now();
    const turnChanged = game?.turn !== next.turn;
    const wasMine = game && isMine();
    const before = game;
    game = next;
    syncTiles();
    if (turnChanged) { sending = false; notice = ''; spot = null; if (wasMine) cursor = null; }
    if (game.status === 'waiting') { built = false; drawWaiting(); return; }
    if (!built) build();
    if (before?.status !== 'playing') shown = game.players.map((p) => p.score);
    draw();
    if (turnChanged) ui.strip.scrollLeft = 0;
    if (before?.status === 'playing') animate(before);
    else if (isMine()) sound.turn(0.5);
    if (isMine() && !wasMine && document.hidden) navigator.vibrate?.(200);
  }

  /** Act out what changed since the last update. The board is already drawn as it should end up. */
  function animate(before) {
    const played = game.log.slice(before.log.length).findLast((m) => m.type === 'play');
    let wait = 0; // how long the tiles take to land, in ms
    if (played) {
      if (played.seat === game.you) sound.word();
      else {
        const tiles = [...played.squares].sort((a, b) => a - b);
        tiles.forEach((i, k) => { drop(squares[i], k * 90); sound.tile(0.2 + k * 0.09); });
        wait = 200 + tiles.length * 90;
      }
      for (const i of wordSquares(played)) glow(squares[i], wait);
      floatUp(ui.board, squares[played.squares[Math.floor(played.squares.length / 2)]], `+${played.score}${played.usedAll ? ' All seven!' : ''}`, wait);
    }
    game.players.forEach((p, seat) => {
      if (shown[seat] === p.score) return;
      count(shown[seat], p.score, (value) => {
        shown[seat] = value;
        const score = ui.players.children[seat]?.querySelector('.score');
        if (score) score.textContent = value;
      });
    });
    if (game.status === 'finished') {
      move(ui.result, [{ transform: 'translateY(18px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: wait });
      if (game.result.winners.includes(game.you)) { sound.win(); celebrate(); } else sound.end();
    } else if (isMine() && before.current !== game.you) sound.turn(wait / 1000 + 0.15);
  }

  const pace = () => clockFor(game.pace);

  function showReaction({ seat, reaction }) {
    const { name } = game.players[seat];
    if (app.blocked.has(name.toLowerCase())) return;
    if (!built) { app.toast(`${name}: ${REACTIONS[reaction]}`); return; }
    const shown = { text: REACTIONS[reaction] };
    bubbles.set(seat, shown);
    drawPlayers();
    if (seat !== game.you) sound.pop();
    ui.spoken.textContent = `${name}: ${shown.text}`;
    setTimeout(() => { if (bubbles.get(seat) === shown) { bubbles.delete(seat); if (el.isConnected) drawPlayers(); } }, 4500);
  }

  const isMine = () => game.status === 'playing' && game.current === game.you;
  const pending = () => tiles.filter((t) => t.at !== null);
  const face = (t) => (t.letter === '?' ? (t.as ?? '?').toLowerCase() : t.letter);

  /** Match my local tiles to the rack the server says I have, keeping their order and layout. */
  function syncTiles() {
    const me = String(game.you);
    tiles = tiles.filter((t) => !(t.at !== null && game.owners[t.at] === me && game.board[t.at] === face(t)));
    for (const t of tiles) if (t.at !== null && game.board[t.at] !== '.') { t.at = null; t.as = null; }
    const left = [...game.rack];
    tiles = tiles.filter((t) => {
      const at = left.indexOf(t.letter);
      if (at < 0) return false;
      left.splice(at, 1);
      return true;
    });
    left.forEach((letter, k) => tiles.push({ key: nextKey++, letter, at: null, as: null, lands: performance.now() + k * 60 }));
    if (!tiles.includes(picked)) picked = null;
    if (game.status === 'finished') for (const t of tiles) t.at = null;
  }

  // ---------------------------------------------------------------- waiting room

  /** Before the game starts: who is here, and ways to bring in more. */
  function drawWaiting() {
    document.title = 'Waiting for players · Rackmates';
    const url = `${location.origin}/game/${code}`;
    const host = game.host === game.you;
    const here = new Set(game.players.map((p) => p.name.toLowerCase()));
    const mates = [...app.favourites.values()].filter((f) => f.online && !here.has(f.name.toLowerCase()));
    const share = async () => {
      try {
        if (navigator.share && touch) await navigator.share({ title: 'Rackmates', text: 'Join my game', url });
        else { await navigator.clipboard.writeText(url); app.toast('Link copied.'); }
      } catch (error) { if (error.name !== 'AbortError') app.toast(`Copy this link: ${url}`); }
    };
    el.replaceChildren(h('section.card.wide.waiting',
      h('h1', game.players.length > 1 ? 'Ready when you are' : 'Get your mates in'),
      h('p', `Share this link, or read out the code. Clock: ${pace().label}.`),
      h('div.code', { 'aria-label': `Game code ${[...code].join(' ')}` }, [...code].map((ch) => h('span.tile', { 'aria-hidden': 'true' }, ch))),
      h('button', { type: 'button', onclick: share }, touch && navigator.share ? 'Share link' : 'Copy link'),
      h('h2', `${game.players.length} of 4 seats taken`),
      h('ul.people', game.players.map((p, seat) => h('li',
        avatar(p),
        h('span', p.name, seat === game.you && ' (you)'),
        h('span.muted', seat === game.host ? 'Host' : !p.online ? 'Away' : ''),
        h('span.grow'),
        p.computer
          ? host && h('button.small', { type: 'button', 'aria-label': `Remove ${p.name}`, onclick: () => socket.send({ type: 'remove-computer', seat }) }, 'Remove')
          : seat !== game.you && app.starButton(p.name)))),
      host && game.players.length < 4 && h('div.row.computers', h('span', 'Add a computer'),
        Object.entries(LEVEL_NAMES).map(([level, name]) =>
          h('button.small', { type: 'button', 'aria-label': `Add ${name.toLowerCase()} computer`, onclick: () => socket.send({ type: 'add-computer', level }) }, name))),
      game.players.some((p) => p.computer) && h('p.muted', 'Games with a computer don’t change ratings.'),
      mates.length > 0 && [h('h2', 'Favourites online'), h('ul.people', mates.map((f) => h('li',
        h('span.dot.on'), avatar(f, 'small'), h('span', f.name), h('span.grow'),
        h('button.small', { type: 'button', onclick: () => app.inviteTo(f.name, code) }, 'Invite'))))],
      h('div.row',
        host
          ? h('button.primary.big', { type: 'button', disabled: game.players.length < 2, onclick: () => socket.send({ type: 'start' }) },
            game.players.length < 2 ? 'Waiting for one more' : `Start with ${game.players.length} players`)
          : h('p', `Waiting for ${game.players[game.host]?.name ?? 'the host'} to start.`),
        h('span.grow'),
        h('button.quiet', { type: 'button', onclick: () => socket.send({ type: 'leave' }) }, 'Leave')),
    ));
  }

  // ---------------------------------------------------------------- the table

  /** Make the parts of the table once. After this, draw() only fills them in. */
  function build() {
    built = true;
    squares.length = 0;
    for (let i = 0; i < SIZE * SIZE; i++) squares.push(h('div.sq', { 'data-i': i }));
    ui.board = h('div.board', {
      tabindex: 0, role: 'application',
      'aria-label': 'Game board. Use the arrow keys to move, space to change direction, and type to place letters.',
    }, squares);
    ui.players = h('ol.players');
    ui.offline = h('p.offline', { role: 'status', hidden: true }, 'Connection lost. Reconnecting…');
    ui.notice = h('p.notice', { role: 'status', 'aria-live': 'polite' });
    ui.spoken = h('p.sr', { 'aria-live': 'polite' });
    ui.rack = h('div.rack', { 'data-rack': true, 'aria-label': 'Your tiles' });
    const button = (label, run, cls = '') => h('button', { type: 'button', class: cls, onclick: run }, label);
    ui.shuffle = button('Shuffle', shuffle);
    ui.recall = button('Recall', recall);
    ui.swap = button('Swap', swap);
    ui.pass = button('Pass', pass);
    ui.play = button('Play', submit, 'primary play');
    ui.controls = h('div.controls', ui.shuffle, ui.swap, ui.pass, ui.play);
    ui.hand = h('div.hand', ui.notice, ui.rack, ui.controls);
    ui.result = h('section.result', { hidden: true, 'aria-live': 'polite' });
    ui.bag = h('p.bag.grow');
    ui.sound = button('', () => { setSound(!soundOn()); drawSound(); }, 'quiet sound');
    drawSound();
    ui.log = h('ol.log');
    ui.strip = h('ol.strip', { 'aria-label': 'Words played, newest first' });
    ui.reactions = h('div.reactions', { role: 'group', 'aria-label': 'Send a reaction' }, REACTIONS.map((text, reaction) => {
      const [emoji] = text.split(' ');
      return button(emoji, (event) => {
        socket.send({ type: 'react', reaction });
        const all = [...event.currentTarget.parentElement.children];
        for (const b of all) b.disabled = true;
        setTimeout(() => { for (const b of all) b.disabled = false; }, 1600);
      });
    }));
    [...ui.reactions.children].forEach((b, k) => {
      const label = REACTIONS[k].slice(REACTIONS[k].indexOf(' ') + 1);
      b.title = label;
      b.setAttribute('aria-label', label);
    });
    ui.alerts = pace().slow ? app.alertButton() : '';
    ui.quit = button('Quit game', quit, 'small quit');
    app.headerButton(ui.quit); // always in sight there, even on a phone
    el.replaceChildren(
      h('div.table', ui.offline, ui.board, ui.strip, ui.hand, ui.result, ui.spoken),
      h('aside', ui.players, ui.reactions, h('div.row.about', ui.bag, ui.sound), ui.alerts, h('div.history', h('h2', 'Moves'), ui.log)),
    );
  }

  function drawSound() {
    ui.sound.replaceChildren(icon(soundOn() ? 'sound' : 'muted'));
    ui.sound.title = soundOn() ? 'Turn sound off' : 'Turn sound on';
    ui.sound.setAttribute('aria-label', ui.sound.title);
  }

  /** Bring the whole table up to date. Cheap to call after any change: squares that look the same are left alone. */
  function draw() {
    if (!built) return;
    const laid = new Map(pending().map((t) => [t.at, t]));
    const plays = game.log.filter((m) => m.type === 'play');
    const last = new Set(plays.at(-1)?.squares);
    // Marks sit at the end of each player's latest word, or of the one being looked at.
    const spotted = game.log[spot];
    const lit = new Set(spotted && wordSquares(spotted));
    const marks = new Map();
    for (const play of spotted ? [spotted] : game.players.map((_, seat) => plays.findLast((m) => m.seat === seat)).filter(Boolean).sort((a, b) => plays.indexOf(a) - plays.indexOf(b))) {
      marks.set(Math.max(...wordSquares(play)), play);
    }
    ui.board.classList.toggle('spotting', !!spotted);
    const preview = laid.size ? evaluatePlay(game.board, [...laid.values()].map((t) => ({ i: t.at, ch: face(t) }))) : null;
    const badgeAt = preview?.ok ? Math.max(...laid.keys()) : -1;

    squares.forEach((sq, i) => {
      const mine = laid.get(i);
      const ch = mine ? face(mine) : game.board[i];
      const premium = PREMIUM[PREMIUMS[i]];
      const classes = ['sq'];
      if (ch === '.') {
        if (premium) classes.push(premium[0]);
        if (i === CENTRE) classes.push('centre');
      } else {
        classes.push('tile', `p${mine ? game.you : game.owners[i]}`);
        if (mine) classes.push('laid');
        else if (last.has(i)) classes.push('last');
        if (isBlankTile(ch)) classes.push('blank');
        if (lit.has(i)) classes.push('spot');
      }
      if (cursor?.i === i) classes.push('cursor', cursor.down ? 'down' : 'across');
      const look = `${classes.join(' ')}|${ch}|${i === badgeAt ? preview.score : ''}|${marks.has(i) ? `${marks.get(i).seat}:${marks.get(i).score}` : ''}`;
      if (sq.dataset.look === look) return;
      sq.dataset.look = look;
      sq.className = classes.join(' ');
      sq.replaceChildren(...(ch === '.'
        ? [i === CENTRE ? '★' : premium?.[1] ?? '']
        : [ch.toUpperCase(), tileValue(ch) ? h('sub', tileValue(ch)) : '', i === badgeAt ? h('b.badge', preview.score) : marks.has(i) ? h(`b.badge.marks.p${marks.get(i).seat}`, marks.get(i).score) : '']));
    });

    ui.offline.hidden = online;
    drawPlayers();
    ui.bag.textContent = game.status === 'finished' ? ''
      : `${game.bag ? `${plural(game.bag, 'tile')} left in the bag.` : 'The bag is empty. Last tiles!'} Clock: ${pace().label}.`;
    ui.reactions.hidden = game.you < 0 || game.players.every((p, seat) => p.computer || seat === game.you);
    // These lists are rebuilt on every draw, so hand the keyboard focus back to the same word.
    const held = document.activeElement?.closest?.('[data-move]');
    const list = held?.closest('ol');
    ui.log.replaceChildren(...game.log.map(describe).reverse());
    ui.strip.replaceChildren(...game.log.map((m, k) => m.type === 'play' && h('li', moveButton(m, k, `chip.p${m.seat}`,
      h('span', game.players[m.seat].name), h('b', m.words[0]), h('b', m.score)))).filter(Boolean).reverse());
    if (held) list.querySelector(`[data-move="${held.dataset.move}"]`)?.focus({ preventScroll: true });

    const over = game.status === 'finished';
    const playing = !over && game.players[game.you].active;
    ui.hand.hidden = !playing;
    ui.quit.hidden = !playing;
    ui.result.hidden = !over && playing;
    if (over) {
      const first = !ui.result.childElementCount;
      drawResult();
      if (first) requestAnimationFrame(() => ui.result.scrollIntoView({ block: 'nearest' }));
    } else if (!playing && !ui.result.childElementCount) {
      ui.result.replaceChildren(h('h2', iQuit() ? 'You quit this game' : 'You’re out of this game'), h('p', 'The others are playing on. You can stay and watch how it ends.'),
        h('div.row', h('button.primary', { type: 'button', onclick: () => app.go('/') }, 'Back to home')));
    }
    if (over) document.title = 'Game over · Rackmates';
    else document.title = `${isMine() ? 'Your turn' : `${game.players[game.current].name}’s turn`} · Rackmates`;
    if (!playing) return;

    ui.rack.className = `rack p${game.you}`;
    ui.rack.replaceChildren(...tiles.filter((t) => t.at === null).map((t) => h('button.tile', {
      type: 'button', 'data-key': t.key, class: `p${game.you}${t === picked ? ' picked' : ''}${t.letter === '?' ? ' blank' : ''}`,
      'aria-label': t.letter === '?' ? 'Blank tile' : `${t.letter}, ${plural(VALUES[t.letter], 'point')}`, 'aria-pressed': String(t === picked),
    }, t.letter === '?' ? '' : t.letter, t.letter !== '?' && h('sub', VALUES[t.letter]))));

    // The rack is rebuilt on every draw, so newly drawn tiles carry on from wherever their arrival had got to.
    const now = performance.now();
    tiles.filter((t) => t.at === null).forEach((t, k) => {
      if (t.lands + 320 > now) move(ui.rack.children[k], [{ transform: 'translateY(22px) scale(.7)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, delay: t.lands - now });
    });

    const ready = isMine() && online && !sending;
    ui.play.disabled = !ready || !preview?.ok;
    ui.play.textContent = sending ? 'Checking…' : preview?.ok ? `Play for ${preview.score}` : 'Play';
    ui.swap.disabled = !ready || game.bag < RACK_SIZE;
    ui.swap.title = game.bag < RACK_SIZE ? `Needs at least ${RACK_SIZE} tiles in the bag` : '';
    ui.pass.disabled = !ready;
    const first = ui.controls.firstChild;
    const wanted = laid.size ? ui.recall : ui.shuffle;
    if (first !== wanted) first.replaceWith(wanted);
    ui.notice.classList.toggle('bad', !!notice);
    ui.notice.textContent = notice
      || (preview && !preview.ok && laid.size > 1 ? preview.error : '')
      || (isMine() ? (touch ? 'Your turn. Tap a square, then your tiles. Or drag them.' : 'Your turn. Drag a tile, or click a square and type.') : (pace().slow && !game.players[game.current].computer
        ? `It’s ${game.players[game.current].name}’s turn. You can leave and come back: the game will be on your home screen.`
        : `${game.players[game.current].name} is thinking. You can lay out your next word.`));
  }

  /** The players' cards. Separate from draw() because presence and reactions change them between turns. */
  function drawPlayers() {
    const over = game.status === 'finished';
    ui.players.replaceChildren(...game.players.map((p, seat) => h('li', {
      class: `p${seat}${!over && seat === game.current ? ' turn' : ''}${p.active ? '' : ' out'}`,
      'aria-current': !over && seat === game.current ? 'true' : undefined,
    },
    avatar(p),
    h('span.name', p.name, seat === game.you && h('span.muted', ' you')),
    seat !== game.you && !p.computer && app.starButton(p.name),
    h('span.score', shown[seat] ?? p.score),
    h('span.state', !p.active ? 'Out' : over ? '' : seat === game.current ? h('time.clock')
      : [!p.online && !pace().slow ? 'Away' : plural(p.tiles, 'tile'), pace().perGame && h('span.banked', duration(p.clock))]),
    bubbles.has(seat) && h('span.bubble', { 'aria-hidden': 'true' }, bubbles.get(seat).text))));
    tick();
  }

  /** Update the countdown. `clockOffset` corrects for a device whose clock is wrong. */
  function tick() {
    const clock = el.querySelector('.clock');
    if (!clock || !game?.deadline) return;
    const left = game.deadline - Date.now() - clockOffset;
    clock.textContent = duration(left);
    clock.classList.toggle('hurry', left <= (pace().slow ? 3_600_000 : 20_000));
  }

  /** A word in a list. Pressing it lights the word up on the board, and pressing it again puts the board back. */
  const moveButton = (m, k, look, ...children) => h(`button.${look}`, {
    type: 'button', 'data-move': k, 'aria-pressed': String(spot === k), title: 'Show on the board',
    onclick() { lookAt(k); ui.board.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' }); },
  }, children);

  /** Light up one earlier play, or go back to normal if it was already lit. */
  function lookAt(k) {
    spot = spot === k ? null : k;
    draw();
    if (spot !== null) ui.spoken.textContent = `${game.players[game.log[k].seat].name} played ${game.log[k].words.join(', ')} for ${game.log[k].score}`;
  }

  /** Every square of the words a play made, as the board stood at the time. */
  function wordSquares(play) {
    const later = new Set(game.log.slice(game.log.indexOf(play) + 1).flatMap((m) => m.squares ?? []));
    const filled = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE && game.board[r * SIZE + c] !== '.' && !later.has(r * SIZE + c);
    return mainWord(play.squares, filled);
  }

  function describe(m, k) {
    const who = h(`b.p${m.seat}`, game.players[m.seat].name);
    if (m.type === 'play') {
      return h('li', moveButton(m, k, 'move', who, h('span.grow', h('b', m.words.join(', ')), m.usedAll && h('span.muted', ' all seven')), h('b.num', m.score)));
    }
    const text = {
      swap: () => ` swapped ${plural(m.count, 'tile')}`,
      pass: () => ' passed',
      timeout: () => ' ran out of time',
      forfeit: () => ` missed ${pace().misses === 2 ? 'two' : 'three'} turns and is out`,
      flag: () => ' ran out of time and is out',
      resign: () => ' quit the game',
    }[m.type]();
    return h('li', who, text);
  }

  function drawResult() {
    const { winners, adjustments, reason, counted, ratings, badges } = game.result;
    const won = badges?.[game.you] ?? [];
    const iWon = winners.includes(game.you);
    const title = winners.length > 1
      ? `${iWon ? 'You tied' : 'It’s a tie'} on ${game.players[winners[0]].score}`
      : `${iWon ? 'You won' : `${game.players[winners[0]].name} won`} with ${game.players[winners[0]].score}`;
    const withComputer = game.players.some((p) => p.computer);
    const why = { out: 'Someone played their last tile.', stalled: 'Nobody could score for a while, so the game ended.', forfeit: iQuit() ? 'You quit this game.' : 'Everyone else left.' }[reason];
    const order = game.players.map((p, seat) => ({ ...p, seat }))
      .sort((a, b) => winners.includes(b.seat) - winners.includes(a.seat) || b.active - a.active || b.score - a.score);
    const others = game.players.filter((p, seat) => seat !== game.you && !p.computer).map((p) => p.name);
    const again = () => (others.length ? app.newGame(others, game.pace) : app.playComputer(game.players.find((p) => p.computer).computer, game.pace));
    ui.result.replaceChildren(
      h('h1', title), h('p', why, !counted && (withComputer ? ' Games with a computer don’t change your rating.'
        : ' It won’t count on the leaderboard, because fewer than two people played a word.')),
      h('ol.final', order.map((p) => h('li', avatar(p), p.computer ? h('span', p.name) : h('a', { href: `/player/${p.name}`, 'data-link': true }, p.name), h('span.grow'),
        adjustments[p.seat] !== 0 && h('span.muted', `${adjustments[p.seat] > 0 ? '+' : '−'}${Math.abs(adjustments[p.seat])} for leftover tiles`),
        h('b', p.score)))),
      ratings ? h('p.newrating', 'Your rating is now ', h('b', ratings[game.you].rating), ' ', ratingChange(ratings[game.you].change)) : '',
      ...won.filter((b) => BADGES[b]).map((b) => h('div.newbadge', h(`span.tile.badge-art.p${Object.keys(BADGES).indexOf(b) % 4}`, { 'aria-hidden': 'true' }, mark(BADGES[b].art)),
        h('p', h('b', `New badge: ${BADGES[b].name}`), h('br'), h('span.muted', BADGES[b].how)))),
      h('div.row', h('button.primary', { type: 'button', onclick: again }, others.length ? 'Play again together' : 'Play again'),
        h('a', { href: '/', 'data-link': true }, 'Back to home')));
  }

  // ---------------------------------------------------------------- moving tiles

  /** Lay a tile on a square, asking first which letter a blank is. The game may move on while that question is open. */
  async function place(tile, i) {
    if (game.board[i] !== '.') return;
    const there = tiles.find((t) => t.at === i && t !== tile);
    if (there) { there.at = null; there.as = null; }
    if (tile.letter === '?' && !tile.as) {
      const letter = await ask('Which letter is the blank?', (done) => h('div.letters',
        [...LETTERS].map((ch) => h('button.tile', { type: 'button', onclick: () => done(ch) }, ch))));
      if (!letter || !tiles.includes(tile) || game.board[i] !== '.') { draw(); return; }
      tile.as = letter;
    }
    tile.at = i;
    tile.order = ++order;
    picked = null;
    notice = '';
    draw();
    sound.tile();
    move(squares[i], [{ transform: 'scale(1.22)', zIndex: 4 }, { transform: 'none', zIndex: 4 }], { duration: 160 });
  }

  function takeBack(tile) {
    tile.at = null;
    tile.as = null;
    notice = '';
    draw();
    sound.lift();
  }

  /** Take every laid tile back to the rack. */
  function recall() {
    if (pending().length) sound.lift();
    for (const t of tiles) { t.at = null; t.as = null; }
    picked = null;
    notice = '';
    draw();
  }

  function shuffle() {
    const places = new Map([...ui.rack.children].map((b) => [b.dataset.key, b.offsetLeft]));
    for (let i = tiles.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
    }
    draw();
    sound.tile(0, 440);
    sound.tile(0.07, 560);
    for (const b of ui.rack.children) {
      move(b, [{ transform: `translateX(${places.get(b.dataset.key) - b.offsetLeft}px)` }, { transform: 'none' }], { duration: 260 });
    }
  }

  /** Send a turn. The turn number lets the server ignore it if it arrives too late. */
  function act(message) {
    if (!isMine() || sending) return;
    if (!socket.send({ ...message, turn: game.turn })) { notice = 'You’re offline just now. Reconnecting…'; draw(); return; }
    sending = true;
    notice = '';
    draw();
  }

  function submit() {
    if (!ui.play.disabled) act({ type: 'play', tiles: pending().map((t) => ({ i: t.at, ch: face(t) })) });
  }

  async function swap() {
    recall();
    const chosen = new Set();
    const letters = await ask('Swap tiles', (done) => {
      const go = h('button.primary', { type: 'button', disabled: true, onclick: () => done([...chosen].map((t) => t.letter)) }, 'Swap');
      return [
        h('p', 'Choose the tiles to put back. Swapping uses your turn.'),
        h('div.rack.choose', tiles.map((t) => h(`button.tile.p${game.you}`, {
          type: 'button', 'aria-pressed': 'false', 'aria-label': t.letter === '?' ? 'Blank tile' : t.letter,
          onclick(event) {
            const on = !chosen.has(t);
            if (on) chosen.add(t); else chosen.delete(t);
            event.currentTarget.setAttribute('aria-pressed', String(on));
            event.currentTarget.classList.toggle('picked', on);
            go.disabled = !chosen.size;
            go.textContent = chosen.size ? `Swap ${plural(chosen.size, 'tile')}` : 'Swap';
          },
        }, t.letter === '?' ? '' : t.letter, t.letter !== '?' && h('sub', VALUES[t.letter])))),
        h('div.row.end', h('button', { type: 'button', onclick: () => done() }, 'Cancel'), go),
      ];
    });
    if (letters) act({ type: 'swap', letters });
  }

  async function pass() {
    if (await confirmAction('Pass this turn?', 'You score nothing and play moves on.', 'Pass')) act({ type: 'pass' });
  }

  const iQuit = () => game.log.some((m) => m.type === 'resign' && m.seat === game.you);

  /** Give up, after saying what it will cost. The server calls this resigning. */
  async function quit() {
    const others = game.players.filter((p, seat) => p.active && seat !== game.you);
    const ends = others.length < 2 || others.every((p) => p.computer);
    const played = new Set(game.log.filter((m) => m.type === 'play').map((m) => m.seat));
    const cost = game.players.some((p) => p.computer) ? 'You’ll lose, but games with a computer don’t change your rating.'
      : ends && played.size < 2 ? 'The game will end. It won’t change anyone’s rating, because fewer than two people have played a word.'
        : 'It will count as a loss.';
    const rest = pace().slow ? ' If you only need a break, just close the page: the game will be on your home screen.' : '';
    const sure = await confirmAction('Quit this game?', `${cost} You can’t come back to it.${rest}`, 'Quit game', 'Keep playing');
    if (!el.isConnected || game.status !== 'playing') return; // it ended while they were deciding
    if (sure && !socket.send({ type: 'resign' })) { notice = 'You’re offline just now. Reconnecting…'; draw(); }
    if (!sure) ui.board.focus({ preventScroll: true }); // or Enter would press Quit again instead of playing a word
  }

  // ---------------------------------------------------------------- pointer: tap, or drag

  const playOn = (square) => game.log.findIndex((m) => m.squares?.includes(Number(square.dataset.i)));

  /** Tapping a played tile shows whose word it was and what it scored. A click, so that scrolling past doesn't do it. */
  function onClick(event) {
    const square = built && event.target.closest('.board .sq');
    if (square && playOn(square) >= 0) lookAt(playOn(square));
  }

  /**
   * Mouse, pen and finger all start here. It counts as a tap until the pointer has moved 7 pixels, and then it is a drag:
   * `ghost` is the copy that follows the pointer.
   */
  function onPointerDown(event) {
    if (!built || event.button !== 0 || !game) return;
    const square = event.target.closest('.board .sq');
    if (square && playOn(square) >= 0) return; // onClick deals with played tiles
    if (game.status !== 'playing' || !game.players[game.you].active) { if (spot !== null) lookAt(spot); return; }
    if (spot !== null) { spot = null; draw(); }
    const rackTile = event.target.closest('.hand .rack .tile');
    const tile = rackTile
      ? tiles.find((t) => t.key === Number(rackTile.dataset.key))
      : square && tiles.find((t) => t.at === Number(square.dataset.i));
    if (!tile) { if (square) tapSquare(Number(square.dataset.i)); return; }

    event.preventDefault();
    const source = rackTile ?? square;
    const { clientX: x0, clientY: y0, pointerId } = event;
    const lift = event.pointerType === 'touch' ? 44 : 0; // keep the tile visible above a finger
    let ghost = null;
    let over = null;
    const target = (x, y) => document.elementFromPoint(x, y)?.closest('.board .sq, .hand');
    const move = (e) => {
      if (e.pointerId !== pointerId) return;
      if (!ghost) {
        if (Math.hypot(e.clientX - x0, e.clientY - y0) < 7) return;
        ghost = source.cloneNode(true);
        ghost.querySelector('.badge')?.remove();
        ghost.className = `tile ghost p${game.you}`;
        document.body.append(ghost);
        source.classList.add('lifted');
      }
      ghost.style.transform = `translate(${e.clientX}px, ${e.clientY - lift}px) translate(-50%, -50%)`;
      over?.classList.remove('over');
      over = target(e.clientX, e.clientY - lift);
      if (over?.matches('.sq')) over.classList.add('over');
    };
    const end = (e) => {
      if (e.pointerId !== pointerId) return;
      for (const [name, fn] of [['pointermove', move], ['pointerup', end], ['pointercancel', end]]) document.removeEventListener(name, fn);
      over?.classList.remove('over');
      source.classList.remove('lifted');
      ghost?.remove();
      if (!tiles.includes(tile)) return;
      if (e.type === 'pointercancel') { draw(); return; }
      if (!ghost) {
        if (!rackTile) takeBack(tile);
        else if (cursor) placeAtCursor(tile);
        else { picked = picked === tile ? null : tile; draw(); }
        return;
      }
      const drop = target(e.clientX, e.clientY - lift);
      if (drop?.matches('.sq')) place(tile, Number(drop.dataset.i));
      else if (tile.at !== null) takeBack(tile);
      else reorder(tile, e.clientX);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  }

  /** Drop a tile back on the rack at `x`, between its new neighbours. */
  function reorder(tile, x) {
    const after = [...ui.rack.children].filter((b) => {
      const box = b.getBoundingClientRect();
      return Number(b.dataset.key) !== tile.key && box.left + box.width / 2 < x;
    }).at(-1);
    tiles = tiles.filter((t) => t !== tile);
    const at = after ? tiles.findIndex((t) => t.key === Number(after.dataset.key)) + 1 : 0;
    tiles.splice(at, 0, tile);
    draw();
  }

  /** Put the picked tile here or, if none is picked, choose where typing starts. */
  function tapSquare(i) {
    if (picked) { if (game.board[i] === '.') place(picked, i); return; }
    if (game.board[i] !== '.') return;
    // Tap once to write across, again to write down, a third time to put the pen away.
    if (cursor?.i !== i) cursor = { i, down: cursor?.down ?? false, first: cursor?.down ?? false };
    else if (cursor.down === cursor.first) cursor.down = !cursor.down;
    else cursor = null;
    draw();
  }

  // ---------------------------------------------------------------- keyboard

  /** Listens on the whole page, so you can type without clicking the board first. */
  function onKeyDown(event) {
    if (!built || event.metaKey || event.ctrlKey || event.altKey || document.querySelector('dialog[open]')) return;
    if (game.status !== 'playing' || !game.players[game.you].active) return;
    const onControl = event.target.closest?.('button, a, input');
    const { key } = event;
    const arrows = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };

    if (arrows[key]) {
      const [dr, dc] = arrows[key];
      const from = cursor?.i ?? CENTRE;
      const r = Math.floor(from / SIZE) + (cursor ? dr : 0);
      const c = (from % SIZE) + (cursor ? dc : 0);
      if (r >= 0 && r < SIZE && c >= 0 && c < SIZE) cursor = { i: r * SIZE + c, down: cursor?.down ?? false, first: cursor?.down ?? false };
      speakSquare();
    } else if (key === ' ' && !onControl && cursor) {
      cursor.down = !cursor.down;
      ui.spoken.textContent = cursor.down ? 'Typing down' : 'Typing across';
    } else if (/^[a-zA-Z]$/.test(key)) {
      type(key.toUpperCase());
    } else if (key === 'Backspace') {
      const last = pending().length && latest();
      if (last) { cursor = { i: last.at, down: cursor?.down ?? false, first: cursor?.down ?? false }; last.at = null; last.as = null; notice = ''; }
    } else if (key === 'Enter' && (!onControl || onControl.closest('.rack'))) {
      submit();
    } else if (key === 'Escape') {
      spot = null;
      recall();
      cursor = null;
    } else if ((key === 'Enter' || key === ' ') && onControl?.closest('.hand .rack')) {
      picked = tiles.find((t) => t.key === Number(onControl.dataset.key));
    } else return;
    event.preventDefault();
    draw();
  }

  const latest = () => pending().reduce((a, b) => ((b.order ?? 0) > (a.order ?? 0) ? b : a));

  /** The next free square from `i` along the typing direction, or null at the edge. */
  function freeFrom(i) {
    while (i !== null && (game.board[i] !== '.' || tiles.some((t) => t.at === i))) i = after(i);
    return i;
  }
  function after(i) {
    const edge = cursor.down ? i >= SIZE * (SIZE - 1) : i % SIZE === SIZE - 1;
    return edge ? null : i + (cursor.down ? SIZE : 1);
  }

  /** Lay a tile at the next free square and move the cursor on. */
  async function placeAtCursor(tile) {
    const i = freeFrom(cursor.i);
    if (i === null) { notice = 'No room left on that line.'; draw(); return; }
    await place(tile, i);
    if (tile.at === i && cursor) { cursor.i = freeFrom(i) ?? i; draw(); }
  }

  /** Use the tile for this letter, or a blank if you don't have one. */
  function type(letter) {
    cursor ??= { i: CENTRE, down: false, first: false };
    const free = tiles.filter((t) => t.at === null);
    const tile = free.find((t) => t.letter === letter) ?? free.find((t) => t.letter === '?');
    if (!tile) { notice = `You don’t have ${'AEFHILMNORSX'.includes(letter) ? 'an' : 'a'} ${letter}.`; return; }
    if (tile.letter === '?') tile.as = letter;
    placeAtCursor(tile);
  }

  /** Tell screen readers what is under the cursor. */
  function speakSquare() {
    const { i } = cursor;
    const mine = tiles.find((t) => t.at === i);
    const ch = mine ? face(mine) : game.board[i];
    ui.spoken.textContent = `Row ${Math.floor(i / SIZE) + 1}, column ${(i % SIZE) + 1}, ${ch === '.' ? PREMIUM[PREMIUMS[i]]?.[2] ?? 'empty' : ch.toUpperCase()}`;
  }

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeyDown);

  return {
    el,
    refresh() { if (game?.status === 'waiting') drawWaiting(); else if (built) drawPlayers(); },
    close() {
      clearInterval(ticker);
      document.removeEventListener('keydown', onKeyDown);
      document.querySelectorAll('dialog[open]').forEach((d) => d.close());
      socket.close();
    },
  };
}

/** The tiles laid on `squares` plus the ones already there that they joined up with, in a line. */
function mainWord(squares, filled) {
  const found = new Set(squares);
  const [r, c] = [Math.floor(squares[0] / SIZE), squares[0] % SIZE];
  const row = squares.every((i) => Math.floor(i / SIZE) === r);
  const column = squares.every((i) => i % SIZE === c);
  for (const [on, dr, dc] of [[row, 0, 1], [column, 1, 0]]) {
    if (!on) continue;
    for (const way of [1, -1]) {
      for (let k = way; filled(r + dr * k, c + dc * k); k += way) found.add((r + dr * k) * SIZE + c + dc * k);
    }
  }
  return found;
}
