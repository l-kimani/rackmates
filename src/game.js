// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Pure game state machine: no network, no storage, no clock of its own. Every function mutates `game`
// and returns { ok: true } or { ok: false, error }.
import {
  EMPTY_BOARD, RACK_SIZE, evaluatePlay, fullBag, isBlankTile, rackValue,
} from '../public/shared/engine.js';
import { clockFor } from '../public/shared/options.js';
import { LEVELS } from './computer.js';

export const MAX_PLAYERS = 4;

/** Games saved before clocks could be chosen have no pace. */
export const paceOf = (game) => clockFor(game.pace ?? 'turn');

const ok = { ok: true };
const fail = (error) => ({ ok: false, error });

/** A game nobody has joined yet. This object is the whole game: a Room saves it and sends each player their view of it. */
export function newGame({ code, kind, pace = 'turn', now }) {
  return {
    code,
    kind, // "private", "random" or "computer"
    pace,
    status: 'waiting',
    createdAt: now,
    players: [],
    board: EMPTY_BOARD,
    owners: EMPTY_BOARD, // seat number of whoever played each tile
    bag: [],
    turn: 0, // counts up for the whole game, so stale moves can be rejected
    current: 0, // seat whose turn it is
    turnStartedAt: null,
    deadline: null, // when the current turn runs out
    scoreless: 0, // turns in a row without points
    log: [], // every turn so far, oldest first
    result: null, // set by finish()
  };
}

/** Safe to call again for someone who already has a seat. */
export function addPlayer(game, { id, name, avatar, computer }) {
  if (game.players.some((p) => p.id === id)) return ok;
  if (game.status !== 'waiting') return fail('This game has already started.');
  if (game.players.length >= MAX_PLAYERS) return fail('This game is full.');
  game.players.push({
    id, name, avatar, computer, rack: [], score: 0, active: true, misses: 0, plays: 0, bestWord: null, bestWordScore: 0,
  });
  return ok;
}

/** Computers sit in `players` like anyone else. `computer` holds their level, and is undefined for people. */
export function addComputer(game, level) {
  if (!Object.hasOwn(LEVELS, level)) return fail('Choose easy, medium or hard.');
  const same = game.players.filter((p) => p.computer === level).length;
  game.computers = (game.computers ?? 0) + 1;
  return addPlayer(game, {
    id: `computer:${game.computers}`, name: LEVELS[level].name + (same ? ` ${same + 1}` : ''), computer: level,
  });
}

/** Give up a seat before the game starts. Afterwards, see `resign`. */
export function removeWaiting(game, id) {
  if (game.status !== 'waiting') return fail('This game has already started.');
  game.players = game.players.filter((p) => p.id !== id);
  return ok;
}

/** Seats are shuffled, so the host doesn't always go first. `random` is passed in so tests can repeat a game. */
export function startGame(game, now, random) {
  if (game.status !== 'waiting') return fail('This game has already started.');
  if (game.players.length < 2) return fail('You need at least two players to start.');
  game.status = 'playing';
  game.bag = shuffle(fullBag(), random);
  shuffle(game.players, random);
  for (const p of game.players) draw(game, p);
  for (const p of game.players) p.clock = paceOf(game).perGame;
  game.current = 0;
  game.turn = 1;
  startClock(game, now);
  return ok;
}

/**
 * Lay tiles as a turn. Nothing changes unless the whole move is allowed.
 * @param {{i:number, ch:string}[]} tiles  as for evaluatePlay
 * @param {(word:string) => boolean} isWord
 * @returns {{ok:boolean, error?:string, refused?:string[]}} `refused` lists the words that are not in the dictionary
 */
export function play(game, id, tiles, now, isWord) {
  const turn = myTurn(game, id);
  if (!turn.ok) return turn;
  const { player, seat } = turn;
  if (!Array.isArray(tiles)) return fail('That move could not be read.');

  const result = evaluatePlay(game.board, tiles.map((t) => ({ i: t?.i, ch: t?.ch })));
  if (!result.ok) return result;

  const rack = takeFromRack(player.rack, tiles.map((t) => (isBlankTile(t.ch) ? '?' : t.ch)));
  if (!rack) return fail('Those tiles are not on your rack.');

  const invalid = [...new Set(result.words.map((w) => w.word).filter((w) => !isWord(w)))];
  if (invalid.length) {
    return { ...fail(`${invalid.join(', ')} ${invalid.length > 1 ? 'are not words' : 'is not a word'} in our dictionary.`), refused: invalid };
  }

  const board = [...game.board];
  const owners = [...game.owners];
  for (const { i, ch } of tiles) { board[i] = ch; owners[i] = String(seat); }
  game.board = board.join('');
  game.owners = owners.join('');
  player.rack = rack;
  player.score += result.score;
  player.plays += 1;
  player.misses = 0;

  // Best single word excludes the all-tiles bonus, which belongs to the play rather than to a word.
  for (const w of result.words) {
    if (w.score > player.bestWordScore) { player.bestWord = w.word; player.bestWordScore = w.score; }
  }
  game.log.push({
    type: 'play', seat, score: result.score, words: result.words.map((w) => w.word),
    squares: tiles.map((t) => t.i), usedAll: result.usedAll,
  });
  game.scoreless = 0;
  draw(game, player);

  if (!player.rack.length) finish(game, 'out', seat);
  else nextTurn(game, now);
  return ok;
}

/** Swap tiles as a turn. New ones are drawn before the old go back, so you can't draw your own again. */
export function exchange(game, id, letters, now, random) {
  const turn = myTurn(game, id);
  if (!turn.ok) return turn;
  const { player, seat } = turn;
  if (!Array.isArray(letters) || !letters.length) return fail('Choose at least one tile to swap.');
  if (game.bag.length < RACK_SIZE) return fail(`You can only swap while the bag has at least ${RACK_SIZE} tiles.`);
  const rack = takeFromRack(player.rack, letters);
  if (!rack) return fail('Those tiles are not on your rack.');
  player.rack = rack;
  draw(game, player);
  game.bag.push(...letters);
  shuffle(game.bag, random);
  player.misses = 0;
  game.log.push({ type: 'swap', seat, count: letters.length });
  return scorelessTurn(game, now);
}

export function pass(game, id, now) {
  const turn = myTurn(game, id);
  if (!turn.ok) return turn;
  turn.player.misses = 0;
  game.log.push({ type: 'pass', seat: turn.seat });
  return scorelessTurn(game, now);
}

/** Call when the clock runs out. Safe to call early or twice. */
export function timeOut(game, now) {
  if (game.status !== 'playing' || now < game.deadline) return fail('The turn is not over yet.');
  const seat = game.current;
  const player = game.players[seat];
  const { perGame, misses } = paceOf(game);
  player.misses += 1;
  if (perGame || player.misses >= misses) {
    game.log.push({ type: perGame ? 'flag' : 'forfeit', seat });
    dropOut(game, seat, now);
    return ok;
  }
  game.log.push({ type: 'timeout', seat });
  return scorelessTurn(game, now);
}

/** Leave a game that has started. Allowed at any time, not only on your turn. */
export function resign(game, id, now) {
  if (game.status !== 'playing') return fail('This game is not being played.');
  const seat = game.players.findIndex((p) => p.id === id);
  if (seat < 0 || !game.players[seat].active) return fail('You are not playing in this game.');
  game.log.push({ type: 'resign', seat });
  dropOut(game, seat, now);
  return ok;
}

/** Finishing places by seat: 1 is best, ties share a place, and anyone who left is last. */
export function places(game) {
  const rank = (p) => (p.active ? p.score : -Infinity);
  return game.players.map((p) => 1 + game.players.filter((o) => rank(o) > rank(p)).length);
}

/** What one player is allowed to see: their own rack, and only counts for everyone else. */
export function viewFor(game, id, online = new Set()) {
  const seat = game.players.findIndex((p) => p.id === id);
  const over = game.status === 'finished';
  return {
    code: game.code,
    kind: game.kind,
    pace: game.pace ?? 'turn',
    status: game.status,
    you: seat,
    players: game.players.map((p) => ({
      name: p.name, avatar: p.avatar, score: p.score, active: p.active, tiles: p.rack.length, misses: p.misses,
      computer: p.computer, clock: p.clock, online: !!p.computer || online.has(p.id), rack: over ? p.rack : undefined,
    })),
    rack: seat >= 0 ? game.players[seat].rack : [],
    board: game.board,
    owners: game.owners,
    bag: game.bag.length,
    turn: game.turn,
    current: game.current,
    deadline: game.deadline,
    log: game.log,
    result: game.result,
  };
}

// ---------------------------------------------------------------- internals

/** The player whose move this is, or why they can't make one. */
function myTurn(game, id) {
  if (game.status !== 'playing') return fail('This game is not being played.');
  const seat = game.players.findIndex((p) => p.id === id);
  if (seat < 0) return fail('You are not playing in this game.');
  if (seat !== game.current) return fail('It is not your turn.');
  return { ok: true, seat, player: game.players[seat] };
}

/** The rack without these letters ("?" for a blank), or null if it doesn't hold them all. */
function takeFromRack(rack, letters) {
  const left = [...rack];
  for (const letter of letters) {
    const at = left.indexOf(letter);
    if (at < 0) return null;
    left.splice(at, 1);
  }
  return left;
}

function draw(game, player) {
  const need = RACK_SIZE - player.rack.length;
  if (need > 0) player.rack.push(...game.bag.splice(0, need));
}

/** Passes, swaps and missed turns. Enough of them in a row ends the game. */
function scorelessTurn(game, now) {
  game.scoreless += 1;
  const active = game.players.filter((p) => p.active).length;
  if (game.scoreless >= Math.max(6, active * 2)) finish(game, 'stalled');
  else nextTurn(game, now);
  return ok;
}

/** The deadline is this turn's time, or whatever the player has left for the whole game. */
function startClock(game, now) {
  game.turnStartedAt = now;
  game.deadline = now + (paceOf(game).perTurn ?? game.players[game.current].clock);
}

/** Take the time used off the mover's allowance, then skip to the next player still in the game. */
function nextTurn(game, now) {
  const mover = game.players[game.current];
  if (paceOf(game).perGame) mover.clock = Math.max(0, mover.clock - (now - game.turnStartedAt));
  do game.current = (game.current + 1) % game.players.length;
  while (!game.players[game.current].active);
  game.turn += 1;
  startClock(game, now);
}

/** Put a player out, whether they left or ran out of time. Their score stays, but they can't win. */
function dropOut(game, seat, now) {
  game.players[seat].active = false;
  const left = game.players.filter((p) => p.active);
  // Computers do not play on by themselves once every person has gone.
  if (left.length < 2 || left.every((p) => p.computer)) finish(game, 'forfeit');
  else if (seat === game.current) nextTurn(game, now);
}

/** End the game: settle the leftover tiles and find who won. `outSeat` is whoever played their last tile, if anyone did. */
function finish(game, reason, outSeat = -1) {
  const active = game.players.filter((p) => p.active);
  const adjustments = game.players.map(() => 0);
  if (reason !== 'forfeit') {
    game.players.forEach((p, seat) => {
      if (!p.active || seat === outSeat) return;
      const left = rackValue(p.rack);
      adjustments[seat] = -left;
      if (outSeat >= 0) adjustments[outSeat] += left;
    });
    game.players.forEach((p, seat) => { p.score += adjustments[seat]; });
  }
  const top = Math.max(...active.map((p) => p.score));
  const winners = game.players.flatMap((p, seat) => (p.active && p.score === top ? [seat] : []));
  game.status = 'finished';
  game.deadline = null;
  game.result = {
    reason,
    winners,
    adjustments,
    // Games with a computer, or where fewer than two people played a word, do not touch anyone's record.
    counted: !game.players.some((p) => p.computer) && game.players.filter((p) => p.plays > 0).length >= 2,
  };
}

/** Fisher-Yates, in place. */
function shuffle(list, random) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

