// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Plays real games against a running server. Start it with `npm run dev`, then `npm run test:e2e`.
import assert from 'node:assert/strict';
import { findPlay } from './bot.mjs';
import { softPasskey } from './passkey.mjs';

const BASE = process.env.BASE ?? 'http://localhost:8787';
const tag = Date.now().toString(36).slice(-6);
const step = (text) => console.log(`✔ ${text}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class Player {
  constructor(name) { this.name = `${name}_${tag}`; }
  async call(path, body) {
    const res = await fetch(`${BASE}/api/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Origin: BASE, Cookie: this.cookie ?? '' },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return { status: res.status, ...(await res.json()) };
  }
  open(path, origin = BASE) {
    const ws = new WebSocket(BASE.replace('http', 'ws') + path, { headers: { Cookie: this.cookie ?? '', Origin: origin } });
    const c = { ws, seen: [], send: (m) => ws.send(JSON.stringify(m)) };
    c.next = async (match, ms = 8000) => {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        const at = c.seen.findIndex(match);
        if (at >= 0) return c.seen.splice(0, at + 1).at(-1);
        await wait(5);
      }
      throw new Error(`${this.name} timed out waiting on ${path}: ${match}; saw ${JSON.stringify(c.seen).slice(0, 300)}`);
    };
    c.closed = new Promise((r) => { ws.onclose = (e) => r({ code: e.code, reason: e.reason }); });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'state') c.state = m.game;
      c.seen.push(m);
    };
    ws.onerror = () => {};
    c.ready = new Promise((r) => { ws.onopen = () => r(c); });
    return c;
  }
}

async function playOut(players, sockets) {
  let turns = 0;
  while (sockets[0].state.status === 'playing') {
    const turn = sockets[0].state.turn;
    const active = sockets.find((s) => s.state.you === s.state.current);
    const { board, rack, bag } = active.state;
    const racks = new Set(sockets.map((s) => s.state.rack.length));
    assert.ok([...racks].every((n) => n <= 7));
    const move = findPlay(board, rack);
    if (move) active.send({ type: 'play', turn, tiles: move.tiles });
    else if (bag >= 7) active.send({ type: 'swap', turn, letters: rack.slice(0, 4) });
    else active.send({ type: 'pass', turn });
    const done = (m) => m.type === 'refused' || (m.type === 'state' && (m.game.turn > turn || m.game.status === 'finished'));
    for (const s of sockets) {
      const m = await s.next(done);
      assert.notEqual(m.type, 'refused', JSON.stringify({ m, move, rack }));
    }
    assert.ok(++turns < 200);
  }
  return turns;
}

const [ann, ben, cat, dan, eve] = ['Ann', 'Ben', 'Cat', 'Dan', 'Eve'].map((n) => new Player(n));
const everyone = [ann, ben, cat, dan, eve];

// --- pages
for (const path of ['/', '/leaderboard', '/privacy', '/admin', '/admin/insights', '/admin/player/Ann', '/player/Ann', '/player/Ann/', '/game/ABC234', '/game/ABC234/']) {
  const res = await fetch(BASE + path);
  assert.equal(res.status, 200, path);
  assert.match(await res.text(), /js\/app\.js/, path);
}
for (const path of ['/.env', '/.git/config', '/wp-login.php', '/admin/config.php', '/js/nothing.js', '/_redirects']) assert.equal((await fetch(BASE + path)).status, 404, path);
assert.match(await (await fetch(`${BASE}/robots.txt`)).text(), /^User-agent/m);
for (const path of ['/leaderboard', '/api/me', '/api/leaderboard', '/api/nothing', '/api/admin/overview', '/ws/nothing']) {
  const { headers } = await fetch(BASE + path);
  assert.equal(headers.get('x-content-type-options'), 'nosniff', path);
  assert.match(headers.get('strict-transport-security') ?? '', /^max-age=\d+/, path);
  assert.match(headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/, path);
  if (path !== '/leaderboard') assert.equal(headers.get('cache-control'), 'no-store', path);
}
step('every page opens, and addresses that do not exist say so');

// --- accounts
assert.equal((await ann.call('signup', { name: 'x', password: 'longenough' })).status, 400);
assert.equal((await ann.call('signup', { name: ann.name, password: 'short' })).status, 400);
for (const p of everyone) assert.equal((await p.call('signup', { name: p.name, password: 'correct horse' })).status, 200);
assert.equal((await new Player('z').call('signup', { name: ann.name.toUpperCase(), password: 'correct horse' })).status, 409);
const thief = new Player('thief');
assert.equal((await thief.call('signin', { name: ann.name, password: 'wrong horse' })).status, 401);
assert.equal((await thief.call('home')).status, 401);
const again = new Player('again');
assert.equal((await again.call('signin', { name: ann.name.toLowerCase(), password: 'correct horse' })).user.name, ann.name);
await again.call('signout', {});
assert.equal((await again.call('me')).user, null);
step('accounts: sign up, sign in, sign out, and usernames are unique whatever the capitals');

const evil = await fetch(`${BASE}/api/favourite`, {
  method: 'POST', headers: { Origin: 'https://evil.example', Cookie: ann.cookie, 'Content-Type': 'application/json' }, body: '{}',
});
assert.equal(evil.status, 403);
const evilSocket = ann.open('/ws/hub', 'https://evil.example');
assert.notEqual((await evilSocket.closed).code, 1000);
assert.equal((await new Player('anon').open('/ws/hub').closed).code, 4401);
step('other sites and signed-out visitors cannot act as a player');

// --- favourites, presence, invites
const hubs = new Map();
hubs.set(ann, await ann.open('/ws/hub').ready);
assert.equal((await ann.call('favourite', { name: ben.name, on: true })).favourites[0].online, false);
assert.equal((await ann.call('favourite', { name: ann.name, on: true })).status, 400);
hubs.set(ben, await ben.open('/ws/hub').ready);
assert.equal((await hubs.get(ann).next((m) => m.type === 'presence')).online, true);
const { code } = await ann.call('games', {});
hubs.get(ann).send({ type: 'invite', to: ben.name, code });
const invite = await hubs.get(ben).next((m) => m.type === 'invite');
assert.deepEqual([invite.from, invite.code], [ann.name, code]);
step('favourites show who is online, and invites arrive');

// --- private game, four players, fifth refused
const seats = [];
for (const p of [ann, ben, cat, dan]) seats.push(await p.open(`/ws/game/${code}`).ready);
await seats[0].next((m) => m.type === 'state' && m.game.players.length === 4);
assert.equal((await eve.open(`/ws/game/${code}`).closed).reason, 'This game is full.');
assert.equal((await eve.open('/ws/game/ZZZZZZ').closed).code, 4404);
seats[1].send({ type: 'start' });
assert.match((await seats[1].next((m) => m.type === 'refused')).message, /host/);
seats[0].send({ type: 'start' });
for (const s of seats) await s.next((m) => m.type === 'state' && m.game.status === 'playing');
assert.ok(seats.every((s) => s.state.players.every((p) => p.rack === undefined)));
const idle = seats.find((s) => s.state.you !== s.state.current);
idle.send({ type: 'pass', turn: idle.state.turn });
assert.match((await idle.next((m) => m.type === 'refused')).message, /not your turn/);
const actor = seats.find((s) => s.state.you === s.state.current);
actor.send({ type: 'pass', turn: 99 });
assert.match((await actor.next((m) => m.type === 'refused')).message, /already ended/);
assert.equal((await ann.call('home')).playing[0].code, code);

// dropping out and coming back keeps your seat and rack
const before = seats[2].state.rack;
seats[2].ws.close();
await seats[0].next((m) => m.type === 'state' && m.game.players.some((p) => !p.online));
seats[2] = await cat.open(`/ws/game/${code}`).ready;
await seats[2].next((m) => m.type === 'state');
assert.deepEqual(seats[2].state.rack, before);
step('four players join by link, a fifth is refused, and reconnecting keeps your seat');

const turns = await playOut([ann, ben, cat, dan], seats);
const final = seats[0].state;
assert.equal(final.players.length, 4);
console.log('  ', `${turns} turns:`, final.players.map((p) => `${p.name.split('_')[0]} ${p.score}`).join(', '), `(${final.result.reason})`);
await wait(200);
const home = await ann.call('home');
assert.equal(home.playing.length, 0);
assert.equal(home.recent[0].score, final.players.find((p) => p.name === ann.name).score);
assert.equal(home.me.games, 1);
const winner = final.players[final.result.winners[0]];
const board = await ann.call('leaderboard');
assert.ok(board.players.some((p) => p.name === winner.name && p.wins + p.ties === 1 && p.bestGame === winner.score));
assert.ok(board.you.rank >= 1);
const rated = seats[0].state.result.ratings;
assert.equal(rated.length, 4);
assert.ok(rated[final.result.winners[0]].change > 0);
for (const [seat, p] of final.players.entries()) {
  const { player, recent } = await new Player('visitor').call(`player?name=${p.name}`); // signed out
  assert.equal(player.rating, rated[seat].rating);
  assert.equal(player.wins + player.losses + player.ties, 1);
  assert.equal(recent[0].ratingChange, rated[seat].change);
  assert.equal(player.online, null);
}
const ladder = (await new Player('visitor').call('leaderboard')).players.map((p) => p.rating);
assert.deepEqual(ladder, [...ladder].sort((x, y) => y - x));
step('a four-player game plays to the end and reaches history, ratings and the public leaderboard');

// --- random matching for two and three
for (const size of [2, 3]) {
  const group = [cat, dan, eve].slice(0, size);
  for (const p of group) if (!hubs.has(p)) hubs.set(p, await p.open('/ws/hub').ready);
  const twin = await cat.open('/ws/hub').ready; // a second tab must not be matched with itself
  hubs.get(cat).send({ type: 'queue', size });
  twin.send({ type: 'queue', size });
  assert.equal((await twin.next((m) => m.type === 'queued')).waiting, 1);
  for (const p of group.slice(1)) hubs.get(p).send({ type: 'queue', size });
  const codes = await Promise.all(group.map((p) => hubs.get(p).next((m) => m.type === 'matched')));
  assert.equal(new Set(codes.map((m) => m.code)).size, 1);
  twin.ws.close();
  const table = [];
  for (const p of group) table.push(await p.open(`/ws/game/${codes[0].code}`).ready);
  for (const s of table) await s.next((m) => m.type === 'state');
  assert.equal(table[0].state.status, 'playing');
  const n = await playOut(group, table);
  console.log('  ', `${n} turns:`, table[0].state.players.map((p) => `${p.name.split('_')[0]} ${p.score}`).join(', '));
  step(`random matching fills a ${size}-player game and it plays to the end`);
}

// --- resigning
hubs.get(ann).send({ type: 'queue', size: 2 });
hubs.get(ben).send({ type: 'queue', size: 2 });
const m = await hubs.get(ann).next((x) => x.type === 'matched');
const [a, b] = [await ann.open(`/ws/game/${m.code}`).ready, await ben.open(`/ws/game/${m.code}`).ready];
await b.next((x) => x.type === 'state');
b.send({ type: 'resign' });
await a.next((x) => x.type === 'state' && x.game.status === 'finished');
assert.equal(a.state.result.winners[0], a.state.you);
assert.equal(a.state.result.counted, false);
await wait(200);
assert.equal((await ann.call('home')).me.games, 1);
step('resigning ends a two-player game, and an unplayed game does not count');
{
  const { code: c } = await ann.call('games', {});
  const host = await ann.open(`/ws/game/${c}`).ready;
  const quitter = await ben.open(`/ws/game/${c}`).ready;
  const third = await cat.open(`/ws/game/${c}`).ready;
  await host.next((x) => x.type === 'state' && x.game.players.length === 3);
  host.send({ type: 'start' });
  await quitter.next((x) => x.type === 'state' && x.game.status === 'playing');
  await wait(200);
  const listed = async (p) => (await p.call('home')).playing.some((g) => g.code === c);
  assert.ok(await listed(ben));
  quitter.send({ type: 'resign' });
  await quitter.next((x) => x.type === 'state' && !x.game.players[x.game.you].active);
  await wait(200);
  assert.equal(quitter.state.status, 'playing');
  assert.deepEqual([await listed(ann), await listed(ben), await listed(cat)], [true, false, true]);
  third.send({ type: 'resign' });
  await host.next((x) => x.type === 'state' && x.game.status === 'finished');
  await wait(200);
  assert.equal((await ben.call('home')).recent[0].code, c);
}
step('quitting a bigger game takes it off your home screen while the others play on');

// --- weekly and monthly boards, head to head
for (const period of ['week', 'month']) {
  const { players, until } = await ann.call(`leaderboard?period=${period}`);
  assert.ok(until > Date.now());
  const gains = players.map((p) => p.gained);
  assert.deepEqual(gains, [...gains].sort((x, y) => y - x));
  const catRow = players.find((p) => p.name === cat.name);
  const { player } = await ann.call(`player?name=${cat.name}`);
  assert.equal(1200 + catRow.gained, player.rating);
}
const catPage = await dan.call(`player?name=${cat.name}`);
assert.equal(catPage.history.length, 3);
assert.equal(catPage.history.at(-1).rating, catPage.player.rating);
assert.equal(catPage.versusYou.games, 3);
assert.equal(catPage.versusYou.ahead + catPage.versusYou.behind + catPage.versusYou.level, 3);
const mirror = (await cat.call(`player?name=${dan.name}`)).versusYou;
assert.deepEqual([mirror.ahead, mirror.behind], [catPage.versusYou.behind, catPage.versusYou.ahead]);
step('weekly and monthly boards, rating history and head-to-head add up');

// --- avatars and badges
{
  const name = winner.name;
  const { badges } = await new Player('visitor').call(`player?name=${name}`);
  if (final.result.winners.length === 1) {
    assert.deepEqual(badges.map((b) => b.badge).filter((b) => ['first-win', 'table-topper'].includes(b)).sort(), ['first-win', 'table-topper']);
    const seat = final.players.findIndex((p) => p.name === name);
    assert.ok(seats[0].state.result.badges[seat].includes('table-topper'));
  }
  for (const avatar of ['red-star', 'rose-<b>', 7]) assert.equal((await cat.call('avatar', { avatar })).status, 400);
  assert.equal((await new Player('visitor').call('avatar', { avatar: 'rose-cat' })).status, 401);
  assert.equal((await cat.call('avatar', { avatar: 'rose-cat' })).user.avatar, 'rose-cat');
  assert.equal((await cat.call('me')).user.avatar, 'rose-cat');
  assert.equal((await dan.call('leaderboard')).players.find((p) => p.name === cat.name).avatar, 'rose-cat');
  assert.equal((await dan.call('leaderboard?period=week')).players.find((p) => p.name === cat.name).avatar, 'rose-cat');
  const { code: c } = await cat.call('games', {});
  const before = await cat.open(`/ws/game/${c}`).ready;
  assert.equal((await before.next((x) => x.type === 'state')).game.players[0].avatar, 'rose-cat');
  await cat.call('avatar', { avatar: 'ocean-Q' });
  const again = await cat.open(`/ws/game/${c}`).ready;
  assert.equal((await again.next((x) => x.type === 'state')).game.players[0].avatar, 'ocean-Q');
}
step('avatars show up everywhere and winners earn badges');

// --- computers at every level
for (const computer of ['easy', 'medium', 'hard']) {
  const { code: c } = await eve.call('games', { computer, pace: 'ten' });
  const seat = await eve.open(`/ws/game/${c}`).ready;
  await seat.next((x) => x.type === 'state');
  assert.equal(seat.state.status, 'playing');
  assert.equal(seat.state.players.find((p) => p.computer).online, true);
  for (let moves = 0; moves < 3;) {
    const g = seat.state;
    if (g.current === g.you) {
      const move = findPlay(g.board, g.rack);
      seat.send(move ? { type: 'play', turn: g.turn, tiles: move.tiles } : { type: 'pass', turn: g.turn });
      moves++;
    }
    await seat.next((x) => x.type === 'refused' || (x.type === 'state' && x.game.turn > g.turn));
  }
  const bot = seat.state.players.findIndex((p) => p.computer);
  assert.ok(seat.state.log.some((x) => x.seat === bot && x.type === 'play'));
  assert.ok(seat.state.players.every((p) => p.clock > 500_000 && p.clock <= 600_000));
  const games = (await eve.call(`player?name=${eve.name}`)).player.games;
  seat.send({ type: 'resign' });
  await seat.next((x) => x.type === 'state' && x.game.status === 'finished');
  await wait(150);
  const after = await eve.call(`player?name=${eve.name}`);
  assert.equal(after.player.games, games);
  assert.equal(after.recent[0].others[0].computer, true);
}
for (let tries = 0, mine = false; !mine; tries++) { // going first in a slow game shows up straight away
  assert.ok(tries < 12);
  const { code: c } = await dan.call('games', { computer: 'easy', pace: 'day' });
  mine = (await dan.call('home')).playing.find((g) => g.code === c).yourTurn === true;
}
assert.equal((await eve.call('games', { computer: 'genius' })).status, 400);
for (const pace of ['forever', 'turn-45', 'turn-7200', 'each-30', 'constructor', 'custom', 90]) {
  assert.equal((await eve.call('games', { pace })).status, 400, `${pace} is not a clock`);
}
for (const pace of ['one', 'turn-90', 'each-900']) {
  const { code: c } = await eve.call('games', { computer: 'easy', pace });
  assert.equal((await eve.call('home')).playing.find((g) => g.code === c).pace, pace);
}
step('computer players play legal moves at every level and never touch ratings');

// --- computers in a waiting room
{
  const { code: c } = await ann.call('games', {});
  const host = await ann.open(`/ws/game/${c}`).ready;
  const guest = await ben.open(`/ws/game/${c}`).ready;
  await host.next((x) => x.type === 'state' && x.game.players.length === 2);
  guest.send({ type: 'add-computer', level: 'easy' });
  await guest.next((x) => x.type === 'refused');
  host.send({ type: 'add-computer', level: 'easy' });
  host.send({ type: 'add-computer', level: 'hard' });
  await host.next((x) => x.type === 'state' && x.game.players.length === 4);
  host.send({ type: 'remove-computer', seat: 1 }); // that is Ben, not a computer
  await host.next((x) => x.type === 'refused');
  host.send({ type: 'remove-computer', seat: 2 });
  await host.next((x) => x.type === 'state' && x.game.players.length === 3);
  // --- reactions
  guest.send({ type: 'react', reaction: 0 });
  assert.deepEqual(await host.next((x) => x.type === 'reaction'), { type: 'reaction', seat: 1, reaction: 0 });
  guest.send({ type: 'react', reaction: 1 });
  guest.send({ type: 'react', reaction: 99 });
  await wait(200);
  assert.ok(!host.seen.some((x) => x.type === 'reaction'));
  host.ws.close(); guest.ws.close();
}
step('hosts can add and remove computers, and reactions arrive but cannot be spammed');

// --- slow games tell you when it is your turn
{
  const { code: c } = await ann.call('games', { pace: 'day' });
  const a1 = await ann.open(`/ws/game/${c}`).ready;
  const b1 = await ben.open(`/ws/game/${c}`).ready;
  await a1.next((x) => x.type === 'state' && x.game.players.length === 2);
  a1.send({ type: 'start' });
  await b1.next((x) => x.type === 'state' && x.game.status === 'playing');
  await a1.next((x) => x.type === 'state' && x.game.status === 'playing');
  const [mover, other, sleeper] = a1.state.current === a1.state.you ? [a1, b1, ben] : [b1, a1, ann];
  other.ws.close();
  await mover.next((x) => x.type === 'state' && x.game.players.some((p) => !p.online));
  hubs.get(sleeper).seen.length = 0;
  mover.send({ type: 'pass', turn: 1 });
  assert.equal((await hubs.get(sleeper).next((x) => x.type === 'turn')).code, c);
  assert.equal((await sleeper.call('turns')).turns[0].code, c);
  const listed = (await sleeper.call('home')).playing[0];
  assert.deepEqual([listed.code, listed.yourTurn, listed.pace], [c, true, 'day']);
  assert.ok(listed.deadline - Date.now() > 86_000_000);
  mover.ws.close();
}
step('slow games keep going while you are away and tell you when it is your turn');

// --- blocking
assert.ok((await ann.call('favourite', { name: ben.name, on: true })).favourites.some((f) => f.online));
assert.deepEqual((await ben.call('block', { name: ann.name, on: true })).blocked, [ann.name]);
assert.equal((await ann.call('home')).favourites.some((f) => f.name === ben.name), false);
assert.equal((await ann.call(`player?name=${ben.name}`)).player.online, false);
assert.equal((await ben.call('favourite', { name: ann.name, on: true })).status, 400);
{
  const { code: c } = await ann.call('games', {});
  hubs.get(ann).seen.length = 0;
  hubs.get(ann).send({ type: 'invite', to: ben.name, code: c });
  assert.equal((await hubs.get(ann).next((x) => x.type === 'invited')).ok, false);
  const host = await ann.open(`/ws/game/${c}`).ready;
  await host.next((x) => x.type === 'state');
  assert.equal((await ben.open(`/ws/game/${c}`).closed).reason, 'You can’t join this game.');
  for (const p of [ann, ben]) {
    hubs.get(p).seen.length = 0;
    hubs.get(p).send({ type: 'queue', size: 2 });
    await wait(50); // so Ann is clearly first in line
  }
  await wait(400);
  assert.ok(![ann, ben].some((p) => hubs.get(p).seen.some((x) => x.type === 'matched')));
  hubs.get(eve).seen.length = 0;
  hubs.get(eve).send({ type: 'queue', size: 2 });
  await hubs.get(eve).next((x) => x.type === 'matched');
  assert.ok(hubs.get(ann).seen.some((x) => x.type === 'matched')); // Ann waited longest
  hubs.get(ben).send({ type: 'unqueue' });
}
await ben.call('block', { name: ann.name, on: false });
assert.equal((await ann.call(`player?name=${ben.name}`)).player.online, true);
step('blocked players cannot invite, join or be matched with you');

// --- the admin pages have their own sign-in, and being a player is no help
const adminPages = ['overview', 'insights?days=90', 'players', `player?name=${ben.name}`, `matches?name=${ben.name}`, 'activity', 'security'];
for (const who of [ben, new Player('stranger')]) {
  for (const page of adminPages) assert.equal((await who.call(`admin/${page}`)).status, 401);
  for (const action of ['remove-passkey', 'signout', 'signout-all', 'overview']) assert.equal((await who.call(`admin/${action}`, {})).status, 401);
  assert.equal((await who.call('admin/setup-options', { code: 'a-made-up-setup-code-123' })).status, 401);
  assert.equal((await who.call('admin/signin', { response: { id: 'made-up' } })).status, 401);
}
assert.equal((await ben.call('me')).user.admin, undefined);
step('players and strangers cannot open the admin pages');

// --- with a passkey they open. Only runs when given the server's setup code, which works once
if (process.env.SETUP_CODE) {
  const [boss, passkey, at] = [new Player('boss'), await softPasskey(), { origin: BASE }];
  const code = process.env.SETUP_CODE;
  const made = await passkey.create(await boss.call('admin/setup-options', { code }), at);
  assert.equal((await boss.call('admin/setup', { code, response: made })).status, 200);
  for (const page of adminPages) assert.equal((await boss.call(`admin/${page}`)).status, 200, page);
  assert.equal((await boss.call('home')).status, 401); // an admin is not a player
  assert.equal((await boss.call('admin/setup-options', { code })).status, 401);
  const old = boss.cookie;
  await boss.call('admin/signout', {});
  boss.cookie = old;
  assert.equal((await boss.call('admin/overview')).status, 401);
  const response = await passkey.get(await boss.call('admin/signin-options', {}), at);
  assert.equal((await boss.call('admin/signin', { response })).status, 200);
  assert.equal((await new Player('copycat').call('admin/signin', { response })).status, 401);
  assert.equal((await boss.call('admin/overview')).status, 200);
  await boss.call('admin/signout-all', {});
  assert.equal((await boss.call('admin/overview')).status, 401);
  step('an admin signs in with a passkey, and signing out ends it');
}

assert.equal((await ann.call('push', { endpoint: 'https://evil.example/', on: true })).status, 400);
assert.match((await ann.call('push-key')).key, /^[A-Za-z0-9_-]{87}$/);
console.log('\nAll good.');
process.exit(0);
