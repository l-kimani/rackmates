// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { newRatings } from '../src/rating.js';
import { MIGRATIONS, migrate } from '../src/migrations.js';
import { places } from '../src/game.js';

const p = (rating, place, games = 20) => ({ rating, place, games });

test('even players: winner gains what the loser drops, and a tie changes nothing', () => {
  assert.deepEqual(newRatings([p(1200, 1), p(1200, 2)]), [1212, 1188]);
  assert.deepEqual(newRatings([p(1200, 1), p(1200, 1)]), [1200, 1200]);
});

test('beating a stronger player is worth more than beating a weaker one', () => {
  const upset = newRatings([p(1000, 1), p(1400, 2)])[0] - 1000;
  const routine = newRatings([p(1400, 1), p(1000, 2)])[0] - 1400;
  assert.ok(upset > 20 && routine < 4 && routine > 0);
});

test('in bigger games the order of finish matters, and new players move faster', () => {
  const [a, b, c, d] = newRatings([p(1200, 1), p(1200, 2), p(1200, 3), p(1200, 4)]);
  assert.ok(a > b && b > c && c > d);
  assert.equal(a, 1212);
  assert.equal(newRatings([p(1200, 1, 0), p(1200, 2)])[0], 1220);
  assert.equal(newRatings([p(100, 2), p(100, 1)])[0], 100);
});

test('anyone who left places last whatever they scored', () => {
  const seat = (score, active = true) => ({ score, active });
  assert.deepEqual(places({ players: [seat(50), seat(300, false), seat(80), seat(80)] }), [3, 4, 1, 1]);
});

// The same small interface the Hub uses, over Node's SQLite
function open() {
  const db = new DatabaseSync(':memory:');
  return {
    exec(query, ...args) {
      if (!args.length && !/^\s*SELECT/i.test(query)) { db.exec(query); return { toArray: () => [] }; }
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  };
}
function oldDatabase() {
  const sql = open();
  MIGRATIONS[0](sql);
  sql.exec('CREATE INDEX users_rank ON users (wins DESC, best_game DESC, id)');
  ['Ann', 'Ben', 'TestA_x1y2', 'TestB_x1y2', 'TestA_fan1'].forEach((name, k) =>
    sql.exec('INSERT INTO users (id, name, name_key, password, created_at) VALUES (?, ?, ?, ?, ?)', k + 1, name, name.toLowerCase(), 'x', 0));
  const game = (code, at, counted, seats) => {
    sql.exec('INSERT INTO games VALUES (?, ?, ?, ?, ?)', code, 'private', at, at, counted);
    for (const [id, score, outcome] of seats) sql.exec('INSERT INTO seats VALUES (?, ?, ?, ?)', id, code, score, outcome);
  };
  game('AAAAAA', 1, 1, [[1, 300, 'win'], [2, 200, 'loss']]);
  sql.exec('UPDATE users SET games = 1, wins = 1, best_game = 290 WHERE id = ?', 1);
  sql.exec('UPDATE users SET games = 1 WHERE id = ?', 2);
  game('BBBBBB', 2, 0, [[2, 10, 'win'], [1, 0, 'loss']]);
  game('PH7ZN6', 3, 0, [[3, 8, 'win'], [4, 0, 'loss']]);
  sql.exec('INSERT INTO sessions VALUES (?, ?, ?)', 'keep', 1, 9);
  sql.exec('INSERT INTO sessions VALUES (?, ?, ?)', 'drop', 3, 9);
  sql.exec('INSERT INTO favourites VALUES (?, ?)', 1, 3);
  return sql;
}

test('upgrading works out ratings from counted games only', () => {
  const sql = oldDatabase();
  assert.equal(migrate(sql, 1), MIGRATIONS.length);
  const rating = (id) => sql.exec('SELECT rating FROM users WHERE id = ?', id).toArray()[0].rating;
  assert.deepEqual([rating(1), rating(2)], [1220, 1180]);
  assert.equal(sql.exec("SELECT rating_change AS c FROM seats WHERE code = 'AAAAAA' AND user_id = ?", 2).toArray()[0].c, -20);
});

test('upgrading gives badges for rated games already played', () => {
  const sql = oldDatabase();
  migrate(sql, 1);
  assert.deepEqual(sql.exec('SELECT user_id, badge, code FROM badges').toArray().map((b) => ({ ...b })), [{ user_id: 1, badge: 'first-win', code: 'AAAAAA' }]);
});

test('upgrading removes exactly the two test accounts and leaves everyone else alone', () => {
  const sql = oldDatabase();
  migrate(sql, 1);
  assert.deepEqual(sql.exec('SELECT name FROM users ORDER BY id').toArray().map((r) => r.name), ['Ann', 'Ben', 'TestA_fan1']);
  assert.deepEqual(sql.exec('SELECT token FROM sessions').toArray().map((r) => r.token), ['keep']);
  assert.equal(sql.exec('SELECT * FROM favourites').toArray().length, 0);
  assert.equal(sql.exec('SELECT * FROM seats').toArray().length, 4);
});

test('a brand new database gets every step too', () => {
  assert.equal(migrate(open(), 0), MIGRATIONS.length);
});
