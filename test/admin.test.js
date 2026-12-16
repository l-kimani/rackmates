// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { KEEP_ACTIVITY_DAYS } from '../public/shared/options.js';
import { HOUR, arrive, forget, note, seen, stay, watched } from '../src/activity.js';
import { adminNames, matches, overview, player, players, readOffset, startOfDay, timeline } from '../src/admin.js';
import { migrate } from '../src/migrations.js';
import { describeAgent, setVisitor, visitorFrom, visitorOf } from '../src/visitor.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 16, 12);
const laptop = { ip: '203.0.113.5', country: 'KE', region: 'Nairobi County', city: 'Nairobi', browser: 'Chrome', system: 'macOS', kind: 'computer' };
const phone = { ip: '198.51.100.7', country: 'SE', city: 'Malmö', browser: 'Safari', system: 'iOS', kind: 'phone' };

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
  ['Ann', 'Ben', 'Cat'].forEach((name, k) => sql.exec(
    'INSERT INTO users (name, name_key, password, created_at) VALUES (?, ?, ?, ?)', name, name.toLowerCase(), 'secret-hash', NOW - (k * 10 + 1) * DAY));
  return sql;
}
const signIn = (sql, session, id) => sql.exec('INSERT INTO sessions VALUES (?, ?, ?)', session, id, NOW + DAY);
const rows = (sql, query) => sql.exec(query).toArray().map((r) => ({ ...r }));

test('browsers and devices are recognised', () => {
  const is = (agent, ...expected) => {
    const { browser, version, system, kind } = describeAgent(agent);
    assert.deepEqual([browser, version, system, kind], expected);
  };
  const webkit = 'AppleWebKit/537.36 (KHTML, like Gecko)';
  is(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} Chrome/143.0.0.0 Safari/537.36`, 'Chrome', '143', 'macOS', 'computer');
  is(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${webkit} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`, 'Edge', '143', 'Windows', 'computer');
  is(`Mozilla/5.0 (Linux; Android 10; K) ${webkit} Chrome/143.0.0.0 Mobile Safari/537.36`, 'Chrome', '143', 'Android', 'phone');
  is(`Mozilla/5.0 (Linux; Android 10; K) ${webkit} Chrome/143.0.0.0 Safari/537.36`, 'Chrome', '143', 'Android', 'tablet');
  is(`Mozilla/5.0 (Linux; Android 10; K) ${webkit} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, 'Samsung Internet', '29', 'Android', 'phone');
  is('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', 'Safari', '26', 'iOS', 'phone');
  is('Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', 'Home Screen or in-app', null, 'iOS', 'phone');
  is('Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0', 'Firefox', '145', 'Linux', 'computer');
  is('', null, null, null, null);
});

test('where a visitor came from survives the trip to the Hub, accents and all, and cannot be forged', () => {
  const request = new Request('https://example.com', { headers: { 'CF-Connecting-IP': '198.51.100.7', 'Accept-Language': 'sv-SE,sv;q=0.9', 'x-visitor': 'forged' } });
  Object.defineProperty(request, 'cf', { value: { country: 'SE', city: 'Malmö', asOrganization: 'x'.repeat(500) } });
  const visitor = visitorOf(request);
  setVisitor(request.headers, visitor);
  assert.deepEqual(visitorFrom(request), visitor);
  assert.deepEqual([visitor.ip, visitor.city, visitor.language, visitor.region, visitor.network.length], ['198.51.100.7', 'Malmö', 'sv-SE', null, 100]);
});

test('a browser is one device, through address changes and signing in again', () => {
  const sql = open();
  signIn(sql, 's1', 1);
  const id = seen(sql, 's1', 1, laptop, NOW);
  assert.equal(seen(sql, 's1', 1, laptop, NOW + 1000), id);
  assert.equal(rows(sql, 'SELECT last_at FROM devices')[0].last_at, NOW); // not written again within a minute
  assert.equal(seen(sql, 's1', 1, { ...laptop, ip: '203.0.113.9' }, NOW + 2000), id);
  assert.deepEqual(rows(sql, 'SELECT ip, last_at FROM devices'), [{ ip: '203.0.113.9', last_at: NOW + 2000 }]);

  signIn(sql, 's2', 1);
  assert.notEqual(seen(sql, 's2', 1, { ...laptop, ip: '203.0.113.9' }, NOW), id); // the first is still signed in
  sql.exec("DELETE FROM sessions WHERE token = 's1'");
  signIn(sql, 's3', 1);
  assert.equal(seen(sql, 's3', 1, { ...laptop, ip: '203.0.113.9' }, NOW + DAY), id);
  signIn(sql, 's4', 2);
  assert.notEqual(seen(sql, 's4', 2, { ...laptop, ip: '203.0.113.9' }, NOW), id); // someone else's account
});

test('short gaps are one visit, and long ones or a new address start another', () => {
  const sql = open();
  signIn(sql, 's1', 1);
  const id = seen(sql, 's1', 1, laptop, NOW);
  const visits = () => rows(sql, "SELECT at, until FROM activity WHERE what = 'visit'").map((v) => [v.at - NOW, v.until - NOW].map((t) => t / MINUTE));
  arrive(sql, id, 1, laptop, NOW);
  stay(sql, id, NOW + 10 * MINUTE);
  arrive(sql, id, 1, laptop, NOW + 20 * MINUTE);
  assert.deepEqual(visits(), [[0, 20]]);
  arrive(sql, id, 1, laptop, NOW + 60 * MINUTE);
  arrive(sql, id, 1, phone, NOW + 61 * MINUTE);
  assert.deepEqual(visits(), [[0, 20], [60, 60], [61, 61]]);
});

test('devices and activity are deleted once they are too old', () => {
  const sql = open();
  signIn(sql, 's1', 1);
  const old = NOW - (KEEP_ACTIVITY_DAYS + 1) * DAY;
  note(sql, 'signup', 1, seen(sql, 's1', 1, laptop, old), laptop, old);
  signIn(sql, 's2', 2);
  note(sql, 'signin', 2, seen(sql, 's2', 2, phone, NOW), phone, NOW);
  assert.equal(forget(sql, NOW), true);
  assert.deepEqual(rows(sql, 'SELECT user_id FROM activity UNION ALL SELECT user_id FROM devices'), [{ user_id: 2 }, { user_id: 2 }]);
  assert.equal(forget(sql, NOW + 200 * DAY), false);
});

test('screen time adds up by day, and a browser cannot claim more than has passed', () => {
  const sql = open();
  watched(sql, 1, { seconds: 120, playing: 100 }, null, NOW - DAY);
  watched(sql, 1, { seconds: 60, playing: 0 }, null, NOW);
  watched(sql, 1, { seconds: 120, playing: 120 }, NOW, NOW + 30_000); // only 30 seconds have gone by
  watched(sql, 1, { seconds: 9999, playing: 9999 }, null, NOW + HOUR);
  watched(sql, 2, { seconds: 10, playing: 50 }, null, NOW);
  for (const odd of [{}, { seconds: 1.5, playing: 0 }, { seconds: -5, playing: 0 }, { seconds: 'x', playing: 0 }, { seconds: 5, playing: -1 }]) watched(sql, 3, odd, null, NOW);
  const when = { now: NOW + HOUR, offset: 0 };
  const { screen } = player(sql, 1, when);
  assert.deepEqual([screen.days.slice(-3), screen.playing], [[0, 120, 210], 250]);
  assert.deepEqual(overview(sql, when).days.screen.slice(-2), [120, 220]);
  assert.deepEqual(players(sql, { order: 'time', now: NOW }).players.map((p) => [p.name, p.screen]), [['Ann', 330], ['Ben', 10], ['Cat', 0]]);
  for (let k = 0; k < 40; k++) watched(sql, 3, { seconds: 120, playing: 0 }, null, NOW);
  assert.equal(player(sql, 3, when).screen.days.at(-1), 3600); // an hour holds an hour, however many tabs are open
  forget(sql, NOW + (KEEP_ACTIVITY_DAYS + 2) * DAY);
  assert.deepEqual(rows(sql, 'SELECT * FROM screen_time'), []);
});

test('admins are listed by name, and nobody is one by default', () => {
  assert.deepEqual([...adminNames(undefined)], []);
  assert.deepEqual([...adminNames(' , ')], []);
  assert.deepEqual([...adminNames('Ann, ben')], ['ann', 'ben']);
});

test('days start at midnight where the admin is', () => {
  assert.equal(startOfDay(NOW, 0), Date.UTC(2026, 11, 16));
  assert.equal(startOfDay(Date.UTC(2026, 11, 16, 22), 180), Date.UTC(2026, 11, 16, 21)); // already the 17th in Nairobi
  assert.equal(startOfDay(Date.UTC(2026, 11, 16, 2), -300), Date.UTC(2026, 11, 15, 5));
  assert.deepEqual(['180', '-300', 'x', '99999', null].map(readOffset), [180, -300, 0, 0, 0]);
});

test('the admin pages add everything up, and never send password hashes or sessions', () => {
  const sql = open();
  signIn(sql, 'digest-1', 1); signIn(sql, 'digest-2', 2);
  const mac = seen(sql, 'digest-1', 1, laptop, NOW - 2 * DAY);
  arrive(sql, mac, 1, laptop, NOW - 2 * DAY);
  seen(sql, 'digest-1', 1, laptop, NOW);
  arrive(sql, mac, 1, laptop, NOW);
  const iphone = seen(sql, 'digest-2', 2, phone, NOW - 8 * DAY);
  note(sql, 'signup', 2, iphone, phone, NOW - 8 * DAY);
  note(sql, 'signin-failed', 3, null, phone, NOW); // someone else trying Cat's password is not Cat being active
  sql.exec("INSERT INTO games VALUES ('AAAAAA', 'private', ?, ?, 1, 'turn', NULL, NULL, NULL)", NOW - DAY, NOW - DAY + MINUTE);
  sql.exec("INSERT INTO games VALUES ('BBBBBB', 'computer', ?, NULL, NULL, 'day', ?, NULL, NULL)", NOW - MINUTE, JSON.stringify([{ name: 'Hard computer' }]));
  for (const [id, code, score, outcome] of [[1, 'AAAAAA', 200, 'win'], [2, 'AAAAAA', 150, 'loss'], [1, 'BBBBBB', null, null]]) {
    sql.exec('INSERT INTO seats (user_id, code, score, outcome) VALUES (?, ?, ?, ?)', id, code, score, outcome);
  }
  const when = { now: NOW, offset: 0 };

  const front = overview(sql, when);
  assert.deepEqual(front.totals, { players: 3, today: 1, week: 1, month: 2, joined: 1, finished: 1 });
  assert.deepEqual(front.days.active.slice(-9), [1, 0, 0, 0, 0, 0, 1, 0, 1]);
  assert.deepEqual([front.days.joined[28], front.days.finished[28], front.days.finished[29]], [1, 1, 0]);
  assert.deepEqual(front.countries.map((c) => [c.name, c.n]), [['KE', 1], ['SE', 1]]);

  assert.deepEqual(players(sql, {}).players.map((p) => [p.name, p.played, p.city]), [['Ann', 1, 'Nairobi'], ['Ben', 1, 'Malmö'], ['Cat', 0, null]]);
  assert.deepEqual(players(sql, { query: 'A', order: 'joined' }).players.map((p) => p.name), ['Ann', 'Cat']);
  for (const order of ['name; DROP TABLE users', '__proto__']) assert.equal(players(sql, { order }).players.length, 3);

  const ann = player(sql, 1, when);
  assert.deepEqual([ann.playing, ann.activeDays, ann.devices.length, ann.devices[0].signedIn], [1, 2, 1, 1]);
  assert.deepEqual({ ...ann.kinds[0] }, { kind: 'private', games: 1, won: 1, tied: 0, average: 200, best: 200 });

  const feed = timeline(sql, { id: 1, before: NOW + 1 });
  assert.deepEqual(feed.items.map((i) => i.what), ['visit', 'started', 'finished', 'started', 'visit']);
  assert.deepEqual(feed.items[1].players.map((p) => p.name), ['Ann', 'Hard computer']);
  const first = timeline(sql, { before: NOW + 1, limit: 3 });
  const second = timeline(sql, { before: first.items.at(-1).at, limit: 10 });
  assert.deepEqual([first.more, first.items.length, second.more, second.items.length], [true, 3, false, 4]);

  const played = (options) => matches(sql, 1, { before: NOW + 1, ...options }).items.map((m) => [m.code, m.outcome, m.score, m.others.map((o) => o.name).join()]);
  const [won, going] = [['AAAAAA', 'win', 200, 'Ben'], ['BBBBBB', null, null, 'Hard computer']];
  assert.deepEqual(played(), [going, won]);
  assert.deepEqual([played({ result: 'win' }), played({ result: 'playing' }), played({ result: 'loss' })], [[won], [going], []]);
  assert.deepEqual(played({ result: 'constructor' }), [going, won]);
  assert.deepEqual(matches(sql, 2, { before: NOW + 1 }).items.map((m) => [m.outcome, m.others[0].score]), [['loss', 200]]);

  const sent = JSON.stringify([front, players(sql, {}), ann, feed, matches(sql, 1, { before: NOW + 1 })]);
  assert.ok(!/secret-hash|digest-/.test(sent));
});
