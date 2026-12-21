// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// One Room per game. It owns the board, the bag and the turn clock, and is the only judge of moves.
import { DurableObject } from 'cloudflare:workers';
import { REACTIONS, clockFor } from '../public/shared/options.js';
import avoid from '../data/computer-avoids.json';
import commonWords from '../data/common.bin';
import allWords from '../data/words.bin';
import { chooseMove } from './computer.js';
import { openDictionary } from './dictionary.js';
import * as Game from './game.js';
import { addedSince, recordRefused } from './new-words.js';

const words = { all: openDictionary(allWords), common: openDictionary(commonWords), avoid: new Set(avoid) };
const DAY = 24 * 60 * 60 * 1000;
const GRACE_MS = 1000; // lets a move sent in the last second arrive
const KEEP_WAITING_MS = DAY;
const KEEP_WAITING_SLOW_MS = 7 * DAY;
const REACTION_GAP_MS = 1500;
const KEEP_FINISHED_MS = 30 * DAY;

const random = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

/**
 * Cloudflare can drop a Room from memory between messages and bring it back for the next one. Anything that matters is in
 * `this.game`, which is saved after every change. Open sockets survive, and `lastReaction` and `refusedHere` may be lost.
 */
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.game = ctx.storage.kv.get('game') ?? null;
    this.lastReaction = new Map();
    this.refusedHere = new Set(); // so trying the same word again in one game is counted once
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** Called by the Hub. Returns null if this code already belongs to a game. Only private games wait for a host to start them. */
  async create({ code, kind, pace, players, computers = [] }) {
    if (this.game) return null;
    const now = Date.now();
    const game = Game.newGame({ code, kind, pace: clockFor(pace) ? pace : 'turn', now });
    for (const p of players) Game.addPlayer(game, p);
    for (const level of computers) Game.addComputer(game, level);
    if (kind !== 'private') { Game.startGame(game, now, random); game.startedAt = now; }
    this.game = game;
    await this.save();
    if (game.status !== 'playing') return {};
    const first = game.players[game.current];
    const turn = Game.paceOf(game).slow && !first.computer && { code, userId: first.id, deadline: game.deadline, here: true };
    return { summary: this.summary(), turn };
  }

  /** Someone opened the game. The Worker has already checked who they are. If the game hasn't started, they take a seat. */
  async fetch(request) {
    const user = { id: request.headers.get('x-user-id'), name: request.headers.get('x-user-name'), avatar: request.headers.get('x-user-avatar') || null };
    const [client, server] = Object.values(new WebSocketPair());
    const refuse = (reason) => {
      server.accept();
      server.close(4404, reason);
      return new Response(null, { status: 101, webSocket: client });
    };

    if (!this.game) return refuse('We could not find that game. Check the code and try again.');
    const seated = this.game.players.find((p) => p.id === user.id);
    if (!seated) {
      const others = this.game.players.filter((p) => !p.computer).map((p) => p.id);
      if (this.game.status === 'waiting' && !(await this.hub().canPlayTogether(user.id, others))) return refuse('You can’t join this game.');
      const joined = Game.addPlayer(this.game, user);
      if (!joined.ok) return refuse(joined.error);
      await this.save();
    } else if (seated.avatar !== user.avatar) {
      seated.avatar = user.avatar;
      this.ctx.storage.kv.put('game', this.game);
    }
    this.ctx.acceptWebSocket(server, [user.id]);
    server.serializeAttachment({ id: user.id });
    this.broadcast();
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Every move and request from a player. Problems go back to them alone; changes go to everyone. */
  async webSocketMessage(socket, raw) {
    let message;
    try { message = typeof raw === 'string' && raw.length < 4000 && JSON.parse(raw); } catch { /* ignored below */ }
    if (!message || !this.game) return;
    const { id } = socket.deserializeAttachment();
    const now = Date.now();
    const game = this.game;
    const isHost = () => game.players[this.hostSeat()]?.id === id;
    const hostOnly = { ok: false, error: 'Only the host can do that.' };

    if (message.type === 'react') return this.react(id, message.reaction, now);

    const isMove = ['play', 'swap', 'pass'].includes(message.type);
    if (isMove && message.turn !== game.turn) {
      return this.reply(socket, { type: 'refused', message: 'That turn has already ended.' });
    }

    let result;
    switch (message.type) {
      case 'start':
        if (!isHost()) result = hostOnly;
        else {
          result = Game.startGame(game, now, random);
          if (result.ok) game.startedAt = now;
        }
        break;
      case 'add-computer': result = isHost() ? Game.addComputer(game, message.level) : hostOnly; break;
      case 'remove-computer':
        result = isHost() && game.players[message.seat]?.computer ? Game.removeWaiting(game, game.players[message.seat].id) : hostOnly;
        break;
      case 'leave': result = Game.removeWaiting(game, id); break;
      case 'play': result = Game.play(game, id, message.tiles, now, words.all.isWord); break;
      case 'swap': result = Game.exchange(game, id, message.letters, now, random); break;
      case 'pass': result = Game.pass(game, id, now); break;
      case 'resign': result = Game.resign(game, id, now); break;
      default: return;
    }
    if (result.refused) {
      const added = await addedSince(this.env.WORDS, result.refused);
      // The clock may have run out while we looked.
      if (game.turn !== message.turn || this.game !== game) return this.reply(socket, { type: 'refused', message: 'That turn has already ended.' });
      if (added.length) result = Game.play(game, id, message.tiles, now, (w) => words.all.isWord(w) || added.includes(w));
      const fresh = (result.refused ?? []).filter((w) => !this.refusedHere.has(w));
      for (const w of fresh) this.refusedHere.add(w);
      if (fresh.length) this.ctx.waitUntil(recordRefused(this.env.WORDS, fresh, now));
    }
    if (!result.ok) return this.reply(socket, { type: 'refused', message: result.error });

    await this.save();
    if (message.type === 'leave') for (const s of this.ctx.getWebSockets(id)) s.close(4000, 'You left the game.');
    this.broadcast();
    if (message.type === 'start') await this.reportStart();
    await this.report();
  }

  /** Reactions are passed on but not saved. */
  react(id, reaction, now) {
    const seat = this.game.players.findIndex((p) => p.id === id);
    if (seat < 0 || !Number.isInteger(reaction) || !REACTIONS[reaction]) return;
    if (now - (this.lastReaction.get(id) ?? 0) < REACTION_GAP_MS) return;
    this.lastReaction.set(id, now);
    for (const s of this.openSockets()) this.reply(s, { type: 'reaction', seat, reaction });
  }

  /** Play the computer's turn. If anything goes wrong it passes, so a game can never get stuck. */
  computerMove(now) {
    const game = this.game;
    const player = game.players[game.current];
    let result;
    try {
      const move = chooseMove({ board: game.board, rack: player.rack, bag: game.bag.length, level: player.computer }, words, random);
      if (move.type === 'play') result = Game.play(game, player.id, move.tiles, now, words.all.isWord);
      else if (move.type === 'swap') result = Game.exchange(game, player.id, move.letters, now, random);
    } catch (error) { console.error('computer could not choose a move', error); }
    if (!result?.ok) Game.pass(game, player.id, now);
  }

  webSocketClose(socket) { this.broadcast(socket); }
  webSocketError(socket) { this.broadcast(socket); }

  /** The one timer a Room has: a turn ran out, a computer is due to move, a report needs sending again, or it is time to tidy up. */
  async alarm() {
    const game = this.game;
    if (!game) return;
    const now = Date.now();
    if (game.status === 'playing') {
      if (now >= game.deadline) Game.timeOut(game, now);
      else if (game.players[game.current].computer) this.computerMove(now);
      await this.save();
      this.broadcast();
      await this.report();
    } else if (game.status === 'finished' && !game.reported) {
      await this.reportFinish();
    } else {
      for (const s of this.ctx.getWebSockets()) s.close(4404, 'This game has expired.');
      this.game = null;
      await this.ctx.storage.deleteAll();
    }
  }

  /** Save the game and set the one alarm it needs next. */
  async save() {
    const game = this.game;
    if (game.status === 'finished') game.finishedAt ??= Date.now();
    this.ctx.storage.kv.put('game', game);
    const next = {
      waiting: () => game.createdAt + (Game.paceOf(game).slow ? KEEP_WAITING_SLOW_MS : KEEP_WAITING_MS),
      // Computers take a moment to "think", so people can see what was just played.
      playing: () => (game.players[game.current].computer
        ? Math.min(Date.now() + 1200 + random() * 1300, game.deadline) : game.deadline + GRACE_MS),
      finished: () => (game.reported ? game.finishedAt + KEEP_FINISHED_MS : Date.now() + 30_000),
    }[game.status]();
    await this.ctx.storage.setAlarm(next);
  }

  hub() { return this.env.HUB.get(this.env.HUB.idFromName('hub')); }

  /** What the Hub needs to know to list this game. Computers are sent by name only: they have no account. */
  summary() {
    const { code, kind, pace, startedAt, players } = this.game;
    return {
      code, kind, pace: pace ?? 'turn', startedAt,
      playerIds: players.filter((p) => !p.computer).map((p) => p.id),
      computers: players.filter((p) => p.computer).map((p) => ({ name: p.name, score: p.score })),
    };
  }

  async reportStart() {
    try {
      await this.hub().gameStarted(this.summary());
    } catch (error) { console.error('start not recorded; the finish report will cover it', error); }
  }

  async report() {
    await this.reportGone();
    if (this.game?.status === 'finished') await this.reportFinish();
    else if (this.game?.status === 'playing' && Game.paceOf(this.game).slow) await this.reportTurn();
  }

  /** Someone quit or ran out of time while the others play on, so the Hub takes the game off their home screen. */
  async reportGone() {
    if (this.game?.status !== 'playing') return; // a finished game has its own report
    const gone = this.game.players.filter((p) => !p.active && !p.computer && !p.goneReported);
    if (!gone.length) return;
    try {
      await this.hub().playersLeft(this.game.code, gone.map((p) => p.id));
      for (const p of gone) p.goneReported = true;
      this.ctx.storage.kv.put('game', this.game);
    } catch (error) { console.error('leaver not reported; the next turn will try again', error); }
  }

  /** In slow games people come and go, so the Hub is told whose turn it is and lets them know. */
  async reportTurn() {
    const { code, turn, current, players, deadline } = this.game;
    const player = players[current];
    if (player.computer || this.game.turnReported === turn) return;
    this.game.turnReported = turn;
    this.ctx.storage.kv.put('game', this.game);
    try {
      await this.hub().turnStarted({ code, userId: player.id, deadline, here: this.onlineIds().has(player.id) });
    } catch (error) { console.error('turn not reported', error); }
  }

  /** Send the result to the Hub, then show players their new ratings and badges. If it fails, the alarm tries again. */
  async reportFinish() {
    const { finishedAt, players, result, log } = this.game;
    if (this.game.reported) return;
    const shared = result.winners.length > 1;
    const places = Game.places(this.game);
    const people = players.map((p, seat) => ({ p, seat })).filter(({ p }) => !p.computer);
    const report = {
      ...this.summary(), finishedAt, counted: result.counted,
      results: people.map(({ p, seat }) => ({
        id: p.id, score: p.score, place: places[seat], bestWord: p.bestWord, bestWordScore: p.bestWordScore,
        outcome: result.winners.includes(seat) ? (shared ? 'tie' : 'win') : 'loss',
        allSeven: log.some((m) => m.type === 'play' && m.seat === seat && m.usedAll),
        beatHard: !shared && result.winners.includes(seat) && p.plays > 0 && players.some((o) => o.computer === 'hard'),
      })),
    };
    try {
      const { ratings, badges } = await this.hub().recordFinish(report);
      result.ratings = ratings;
      result.badges = players.map((p) => badges[people.findIndex((x) => x.p === p)] ?? []); // by seat
      this.game.reported = true;
      await this.save();
      this.broadcast();
    } catch (error) { console.error('finish not recorded; the alarm will retry', error); }
  }

  // ---------------------------------------------------------------- talking to players

  openSockets(except) {
    return this.ctx.getWebSockets().filter((s) => s !== except && s.readyState === WebSocket.OPEN);
  }

  onlineIds(except) {
    return new Set(this.openSockets(except).map((s) => s.deserializeAttachment().id));
  }

  /** The first seated player who is here, so a game is never stuck behind an absent host. */
  hostSeat(online = this.onlineIds()) {
    return this.game.players.findIndex((p) => online.has(p.id));
  }

  /** Send everyone their own view of the game. `except` is a socket that is closing. */
  broadcast(except) {
    if (!this.game) return;
    const online = this.onlineIds(except);
    const host = this.hostSeat(online);
    const now = Date.now();
    for (const s of this.openSockets(except)) {
      const { id } = s.deserializeAttachment();
      this.reply(s, { type: 'state', now, game: { ...Game.viewFor(this.game, id, online), host } });
    }
  }

  reply(socket, message) {
    try { socket.send(JSON.stringify(message)); } catch { /* it closed a moment ago */ }
  }
}
