// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_ACTIVITY_DAYS } from '../public/shared/options.js';
import * as About from '../src/about.js';
import { HOUR, forget, note, watched } from '../src/activity.js';
import { habits, insights } from '../src/insights.js';
import { openDatabase } from './database.mjs';

const MINUTE = 60_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 17, 12); // a Thursday
const when = { now: NOW, offset: 0, days: 30 };
const rows = (sql, query) => sql.exec(query).toArray().map((r) => ({ ...r }));

/** Players who joined this many days ago. Their ids are 1, 2, 3… */
function open(...joined) {
  const sql = openDatabase();
  joined.forEach((days, k) => sql.exec('INSERT INTO users (name, name_key, password, created_at) VALUES (?, ?, ?, ?)', `P${k}`, `p${k}`, 'x', NOW - days * DAY));
  return sql;
}
const visit = (sql, id, at, ms = 0) => {
  note(sql, 'visit', id, null, {}, at);
  sql.exec('UPDATE activity SET until = ? WHERE id = (SELECT MAX(id) FROM activity)', at + ms);
};
function game(sql, code, kind, ids, { pace = 'turn', start = NOW - DAY, length = 10 * MINUTE } = {}) {
  sql.exec('INSERT INTO games (code, kind, pace, started_at, finished_at) VALUES (?, ?, ?, ?, ?)', code, kind, pace, start, length === null ? null : start + length);
  for (const id of ids) sql.exec('INSERT INTO seats (user_id, code) VALUES (?, ?)', id, code);
}

test('an empty site gives zeros, whatever it is asked for', () => {
  const sql = openDatabase();
  for (const [days, used] of [[undefined, 30], [null, 30], ['7', 7], [90, 90], ['x', 30], ['__proto__', 30]]) {
    const page = insights(sql, { ...when, days });
    assert.deepEqual([page.kept[0], page.steps.joined, page.visits.middle, page.screen.players], [{ after: 1, of: 0, n: 0 }, 0, null, 0]);
    assert.equal(page.days, used);
  }
});

test('coming back counts only those who joined long enough ago, and not wrong passwords', () => {
  const sql = open(40, 10, 10, 0.5);
  visit(sql, 1, NOW - 40 * DAY); visit(sql, 1, NOW - 5 * DAY);
  visit(sql, 2, NOW - 10 * DAY); visit(sql, 2, NOW - 8 * DAY);
  visit(sql, 3, NOW - 10 * DAY); note(sql, 'signin-failed', 3, null, {}, NOW);
  visit(sql, 4, NOW);
  assert.deepEqual(insights(sql, when).kept, [{ after: 1, of: 3, n: 2 }, { after: 7, of: 3, n: 1 }, { after: 30, of: 1, n: 1 }]);
});

test('first steps, visits and games add up for the period', () => {
  const sql = open(3, 3, 3, 60);
  game(sql, 'A', 'computer', [1]); game(sql, 'B', 'computer', [1]); game(sql, 'C', 'private', [1, 2], { length: 20 * MINUTE });
  game(sql, 'D', 'private', [2, 4], { pace: 'day', length: 5 * DAY, start: NOW - 6 * DAY }); game(sql, 'E', 'random', [3], { length: null });
  game(sql, 'F', 'random', [4], { start: NOW - 50 * DAY });
  sql.exec('INSERT INTO favourites VALUES (?, ?)', 1, 2);
  for (const minutes of [1, 5, 300]) visit(sql, 1, NOW - DAY, minutes * MINUTE);
  const page = insights(sql, when);
  assert.deepEqual({ ...page.steps }, { joined: 3, started: 3, finished: 2, three: 1, starred: 1 });
  assert.deepEqual(page.visits, { n: 3, players: 1, middle: 5 * MINUTE });
  assert.deepEqual(page.games.kinds.map((k) => [k.name, k.n, k.finished, k.lasted]).sort(),
    [['computer', 2, 2, 10 * MINUTE], ['private', 2, 2, 20 * MINUTE], ['random', 1, 0, null]]);
  assert.deepEqual([page.using.players, page.using.private, page.using.random, page.using.favourites], [4, 3, 1, 1]);
});

test('time is split by page and by hour of the week, on the admin’s clock', () => {
  const sql = open(5, 5);
  watched(sql, 1, { seconds: 100, playing: 60, pages: { game: 60, home: 40 } }, null, NOW);
  watched(sql, 2, { seconds: 50, playing: 0, pages: { home: 9999, game: 1.5, made_up: 20, constructor: 5 } }, null, NOW);
  watched(sql, 2, { seconds: 20, playing: 0 }, null, NOW); // a page opened before this version
  const { screen, week } = insights(sql, when);
  assert.deepEqual(screen.pages.map((p) => [p.name, p.n]), [['home', 90], ['game', 60]]);
  assert.deepEqual([screen.total, screen.players, screen.spread.map((s) => s.n)], [170, 2, [2, 0, 0, 0]]);
  assert.equal(week[3][12], 170);
  assert.equal(insights(sql, { ...when, offset: 13 * 60 }).week[4][1], 170); // already Friday there
  assert.equal(insights(sql, { ...when, offset: -13 * 60 }).week[2][23], 170);
  assert.equal(habits(sql, 1, when).week.flat().reduce((a, b) => a + b), 100);
  forget(sql, NOW + (KEEP_ACTIVITY_DAYS + 2) * DAY);
  assert.deepEqual(rows(sql, 'SELECT * FROM page_time'), []);
});

test('only the name of the site that sent someone is kept', () => {
  const sql = open(1, 1, 1, 1, 1, 1, 1);
  const sent = ['invite', 'www.Reddit.com', 'rackmates.test', null, 'https://example.com/private?x=1', { a: 1 }, 'a'.repeat(99) + '.com'];
  sent.forEach((from, k) => About.cameFrom(sql, k + 1, from, 'rackmates.test'));
  assert.deepEqual(rows(sql, 'SELECT came_from AS c FROM about ORDER BY user_id').map((r) => r.c), ['invite', 'reddit.com', ...Array(5).fill('direct')]);
});

test('answers are optional, can be taken back, and only ever leave as totals of five or more', () => {
  const sql = open(1, 1, 1, 1, 1, 1);
  for (const bad of [{ age: '12' }, { gender: 'constructor' }, { age: ['25-34'] }, { age: 5 }]) assert.throws(() => About.save(sql, 1, bad, NOW), /Pick one/);
  assert.equal(About.shouldAsk(sql, 1), false); // not until they have finished a game
  game(sql, 'A', 'computer', [1]);
  assert.equal(About.shouldAsk(sql, 1), true);
  About.cameFrom(sql, 1, 'invite', 'x');
  for (let id = 1; id <= 4; id++) About.save(sql, id, { age: '25-34', gender: 'woman' }, NOW);
  assert.equal(About.shouldAsk(sql, 1), false);
  assert.deepEqual(insights(sql, when).people.ages, { answered: 4, list: null });
  About.save(sql, 5, { age: '55+' }, NOW);
  const { ages, genders } = insights(sql, when).people;
  assert.deepEqual([ages.answered, ages.list.find((a) => a.name === '25-34').n, genders], [5, 4, { answered: 4, list: null }]);
  assert.ok(!/25-34|woman/.test(JSON.stringify(habits(sql, 1, when))));
  assert.deepEqual(About.save(sql, 5, {}, NOW), { age: null, gender: null });
  assert.deepEqual(insights(sql, when).people.ages, { answered: 4, list: null });
  assert.equal(habits(sql, 1, when).cameFrom, 'invite');
});
