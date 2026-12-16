// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { COLOURS, PICTURES, avatarFor, validAvatar } from '../public/shared/avatars.js';
import { BADGES } from '../public/shared/badges.js';
import { award } from '../src/badges.js';
import { migrate } from '../src/migrations.js';

function open() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(query, ...args) {
      if (!args.length && !/^\s*SELECT/i.test(query)) { db.exec(query); return { toArray: () => [] }; }
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  };
  migrate(sql, 0);
  for (let id = 1; id <= 4; id++) sql.exec('INSERT INTO users (id, name, name_key, password, created_at) VALUES (?, ?, ?, ?, ?)', id, `P${id}`, `p${id}`, 'x', 0);
  return sql;
}
let at = 0;
/** seats: [id, outcome, rating before, change] */
function game(sql, counted, seats) {
  const code = `G${++at}`;
  sql.exec('INSERT INTO games (code, kind, started_at, finished_at, counted) VALUES (?, ?, ?, ?, ?)', code, 'private', at, at, counted);
  for (const [id, outcome, before = 1200, change = 0] of seats) {
    sql.exec('INSERT INTO seats (user_id, code, score, outcome, rating, rating_change) VALUES (?, ?, ?, ?, ?, ?)', id, code, 100, outcome, before + change, change);
    if (counted) sql.exec('UPDATE users SET games = games + 1, wins = wins + ?, rating = ? WHERE id = ?', outcome === 'win' ? 1 : 0, before + change, id);
  }
  return code;
}

test('a first win earns a badge once, and losing earns nothing', () => {
  const sql = open();
  const one = game(sql, 1, [[1, 'win'], [2, 'loss']]);
  assert.deepEqual(award(sql, 1, one), ['first-win']);
  assert.deepEqual(award(sql, 2, one), []);
  assert.deepEqual(award(sql, 1, game(sql, 1, [[1, 'win'], [2, 'loss']])), []);
  assert.deepEqual(award(sql, 1, game(sql, 1, [[1, 'win'], [2, 'loss']])), ['hat-trick']);
});

test('a loss breaks a winning run', () => {
  const sql = open();
  for (const outcome of ['win', 'win', 'loss', 'win', 'win']) {
    assert.ok(!award(sql, 1, game(sql, 1, [[1, outcome], [2, 'tie']])).includes('hat-trick'));
  }
});

test('beating stronger players and full tables', () => {
  const sql = open();
  assert.ok(!award(sql, 1, game(sql, 1, [[1, 'win', 1200, 20], [2, 'loss', 1299, -20]])).includes('giant-killer'));
  assert.ok(award(sql, 1, game(sql, 1, [[1, 'win', 1200, 20], [2, 'loss', 1300, -20]])).includes('giant-killer'));
  const four = game(sql, 1, [[1, 'win'], [2, 'loss'], [3, 'loss'], [4, 'loss']]);
  assert.ok(award(sql, 1, four).includes('table-topper'));
  assert.ok(!award(sql, 3, four).includes('table-topper'));
});

test('computer games can only earn badges for moves and for beating the hard computer', () => {
  const sql = open();
  const practice = game(sql, 0, [[1, 'win']]);
  assert.deepEqual(award(sql, 1, practice, { bestWord: 49 }), []);
  assert.deepEqual(award(sql, 1, practice, { bestWord: 50, allSeven: true, beatHard: true }), ['all-seven', 'big-word', 'machine']);
});

test('every badge that can be earned has a name', () => {
  const sql = open();
  sql.exec('UPDATE users SET games = ?, wins = 40, rating = 1600, best_game = 400, best_word_score = 60 WHERE id = ?', 60, 1);
  for (let k = 0; k < 2; k++) game(sql, 1, [[1, 'win', 1600], [2, 'loss']]);
  const last = game(sql, 1, [[1, 'win', 1600], [2, 'loss', 1800], [3, 'loss'], [4, 'loss']]);
  assert.deepEqual(award(sql, 1, last, { allSeven: true, beatHard: true }).sort(), Object.keys(BADGES).sort());
});

test('avatars: saved ones are checked, and everyone else gets one from their name', () => {
  for (const ok of ['indigo-star', 'rose-M', 'slate-7']) assert.ok(validAvatar(ok), ok);
  for (const bad of ['indigo', 'red-star', 'indigo-star-x', 'indigo-<b>', 'indigo-ab', 'indigo-', '', null, 7, {}]) assert.ok(!validAvatar(bad), String(bad));
  assert.deepEqual(avatarFor('Maya', 'rose-cat'), { colour: 'rose', mark: 'cat' });
  for (const name of ['Maya', '__x', '99_red', '___']) {
    const { colour, mark } = avatarFor(name, null);
    assert.ok(validAvatar(`${colour}-${mark}`), name);
  }
  assert.ok(COLOURS.length >= 8 && PICTURES.length >= 12);
});
