// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/game.js';
import { SIZE } from '../public/shared/engine.js';
import { clockFor, customPace } from '../public/shared/options.js';

const anyWord = () => true;
const lay = (r, c, word) => [...word].map((ch, k) => ({ i: r * SIZE + c + k, ch }));
function seeded(seed = 1) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}
function setup(n = 2, pace) {
  const game = G.newGame({ code: 'TEST', kind: 'private', pace, now: 0 });
  for (let k = 0; k < n; k++) G.addPlayer(game, { id: `u${k}`, name: `U${k}` });
  assert.ok(G.startGame(game, 0, seeded()).ok);
  return game;
}
const cur = (g) => g.players[g.current];

test('seats two to four players and no more', () => {
  const game = G.newGame({ code: 'X', kind: 'private', now: 0 });
  G.addPlayer(game, { id: 'a', name: 'a' });
  assert.equal(G.startGame(game, 0, seeded()).ok, false);
  for (const id of ['b', 'c', 'd']) assert.ok(G.addPlayer(game, { id, name: id }).ok);
  assert.match(G.addPlayer(game, { id: 'e', name: 'e' }).error, /full/);
  assert.ok(G.addPlayer(game, { id: 'a', name: 'a' }).ok); // rejoining is fine
  assert.equal(game.players.length, 4);
});

test('a play moves tiles, scores, refills and passes the turn', () => {
  const game = setup();
  const me = cur(game);
  me.rack = [...'CATXYZQ'];
  assert.match(G.play(game, me.id, lay(7, 7, 'DOG'), 0, anyWord).error, /not on your rack/);
  assert.match(G.play(game, me.id, lay(7, 7, 'CAT'), 0, () => false).error, /CAT is not a word/);
  assert.equal(me.score, 0);
  assert.ok(G.play(game, me.id, lay(7, 7, 'CAT'), 5, anyWord).ok);
  assert.equal(me.score, 10);
  assert.equal(me.rack.length, 7);
  assert.equal(game.bag.length, 100 - 14 - 3);
  assert.notEqual(cur(game).id, me.id);
  assert.equal(game.deadline, 5 + 120_000);
  assert.match(G.play(game, me.id, lay(8, 7, 'XY'), 5, anyWord).error, /not your turn/);
});

test('a blank must really be on the rack', () => {
  const game = setup();
  const me = cur(game);
  me.rack = [...'CATXYZQ'];
  assert.equal(G.play(game, me.id, lay(7, 7, 'cAT'), 0, anyWord).ok, false);
  me.rack = [...'?ATXYZQ'];
  assert.ok(G.play(game, me.id, lay(7, 7, 'cAT'), 0, anyWord).ok);
});

test('swapping keeps all 100 tiles in the game', () => {
  const game = setup();
  const me = cur(game);
  const before = [...me.rack];
  assert.ok(G.exchange(game, me.id, before.slice(0, 3), 0, seeded(5)).ok);
  assert.equal(game.bag.length + game.players.reduce((n, p) => n + p.rack.length, 0), 100);
  cur(game).rack.length = 7;
  game.bag.length = 6;
  assert.match(G.exchange(game, cur(game).id, [cur(game).rack[0]], 0, seeded()).error, /at least 7/);
});

test('three missed turns in a row forfeits; acting resets the count', () => {
  const game = setup(3);
  const id = cur(game).id;
  const other = () => G.pass(game, cur(game).id, 0);
  const score = () => { game.scoreless = 0; };
  let now = 0;
  const miss = () => { now = game.deadline; assert.ok(G.timeOut(game, now).ok); score(); };
  assert.equal(G.timeOut(game, 10).ok, false);
  miss(); other(); other(); miss(); other(); other();
  G.pass(game, id, now); score(); other(); other(); score();
  assert.equal(game.players.find((p) => p.id === id).misses, 0);
  for (let k = 0; k < 3; k++) {
    game.deadline = now; miss();
    if (k < 2) { other(); other(); score(); }
  }
  assert.equal(game.players.find((p) => p.id === id).active, false);
  assert.equal(game.status, 'playing');
  assert.notEqual(cur(game).id, id);
});

test('going out takes the value of everyone else\'s tiles', () => {
  const game = setup();
  const me = cur(game);
  const them = game.players[1];
  game.bag = [];
  me.rack = [...'CAT'];
  them.rack = [...'QZ'];
  G.play(game, me.id, lay(7, 7, 'CAT'), 0, anyWord);
  assert.equal(game.status, 'finished');
  assert.equal(me.score, 10 + 20);
  assert.equal(them.score, -20);
  assert.deepEqual(game.result.winners, [0]);
  assert.equal(game.result.counted, false); // only one person ever played a word
});

test('six scoreless turns end the game and ties share the win', () => {
  const game = setup();
  for (const p of game.players) { p.rack = [...'EEEEEEE']; p.plays = 1; }
  for (let k = 0; k < 6; k++) assert.ok(G.pass(game, cur(game).id, 0).ok);
  assert.equal(game.status, 'finished');
  assert.deepEqual(game.result.winners, [0, 1]);
  assert.equal(game.result.counted, true);
});

test('leaving a two-player game hands the win to the other, whatever the score', () => {
  const game = setup();
  game.players[1].score = 300;
  G.resign(game, game.players[1].id, 0);
  assert.equal(game.status, 'finished');
  assert.deepEqual(game.result.winners, [0]);
});

test('leaving out of turn does not skip anyone', () => {
  const game = setup(3);
  const before = cur(game).id;
  G.resign(game, game.players[2].id, 0);
  assert.equal(cur(game).id, before);
});

test('opponents never see each other\'s racks until the end', () => {
  const game = setup(3);
  const view = G.viewFor(game, game.players[0].id);
  assert.deepEqual(view.rack, game.players[0].rack);
  assert.ok(view.players.every((p) => p.rack === undefined && p.tiles === 7));
  assert.equal(typeof view.bag, 'number');
  assert.ok(!JSON.stringify(view).includes('"u1"'));
});

test('a whole-game clock only runs on your own turn, and running out puts you out', () => {
  const game = setup(3, 'five');
  const [a, b] = game.players;
  G.pass(game, a.id, 60_000);
  assert.equal(a.clock, 240_000);
  assert.equal(game.deadline, 60_000 + 300_000);
  G.pass(game, b.id, 70_000);
  G.pass(game, cur(game).id, 80_000);
  assert.equal(game.deadline, 80_000 + 240_000);
  assert.equal(G.timeOut(game, 319_999).ok, false);
  assert.ok(G.timeOut(game, 320_000).ok);
  assert.equal(a.active, false);
  assert.equal(game.log.at(-1).type, 'flag');
  assert.equal(game.status, 'playing');
});

test('slow games give a day a turn and forgive one miss', () => {
  const game = setup(2, 'day');
  assert.equal(game.deadline, 86_400_000);
  const id = cur(game).id;
  G.timeOut(game, game.deadline);
  G.pass(game, cur(game).id, game.deadline - 1);
  assert.equal(game.status, 'playing');
  assert.equal(cur(game).id, id);
  G.timeOut(game, game.deadline);
  assert.equal(game.status, 'finished');
});

test('computers get a seat and a name, and stop when every person has left', () => {
  const game = G.newGame({ code: 'C', kind: 'private', now: 0 });
  G.addPlayer(game, { id: 'u', name: 'Una' });
  assert.equal(G.addComputer(game, 'genius').ok, false);
  for (const level of ['easy', 'easy', 'hard']) assert.ok(G.addComputer(game, level).ok);
  assert.match(G.addComputer(game, 'easy').error, /full/);
  assert.deepEqual(game.players.map((p) => p.name), ['Una', 'Easy computer', 'Easy computer 2', 'Hard computer']);
  G.startGame(game, 0, seeded());
  for (const p of game.players) p.plays = 3;
  G.resign(game, 'u', 0);
  assert.equal(game.status, 'finished');
  assert.equal(game.result.counted, false);
});

test('games saved before clocks existed still run at two minutes a turn', () => {
  const game = setup();
  delete game.pace;
  G.pass(game, cur(game).id, 1000);
  assert.equal(game.deadline, 121_000);
});

test('custom clocks time games like the preset ones', () => {
  const turns = setup(2, 'turn-90');
  assert.equal(turns.deadline, 90_000);
  const each = setup(2, 'each-900');
  assert.equal(each.deadline, 900_000);
  assert.equal(setup(2, 'one').deadline, 60_000);
});

test('only sensible custom clocks exist', () => {
  assert.equal(customPace('turn', 1.5), 'turn-90');
  assert.equal(clockFor('turn-90').label, '1.5 min a turn');
  assert.equal(clockFor('turn-30').label, '30 sec a turn');
  assert.equal(clockFor('each-7200').label, '120 min each');
  for (const [kind, minutes] of [['turn', 0], ['turn', 1.2], ['turn', 61], ['each', 0.5], ['each', 121], ['turn', NaN]]) assert.equal(customPace(kind, minutes), null);
  for (const pace of ['turn-45', 'turn-090', 'each-30', 'turn-9999', 'toString', '', null, undefined, 90]) assert.equal(clockFor(pace), undefined);
});
