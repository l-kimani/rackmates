// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// One Hub for the whole site: accounts, favourites, who is online, random matching and the leaderboard.
import { DurableObject } from 'cloudflare:workers';
import { validAvatar } from '../public/shared/avatars.js';
import { LEVEL_NAMES, MOVED, clockFor } from '../public/shared/options.js';
import * as About from './about.js';
import { Accounts } from './accounts.js';
import * as Activity from './activity.js';
import * as Admin from './admin.js';
import * as AdminAuth from './admin-auth.js';
import {
  SESSION_MS, checkPassword, checkUsername, digest, hashPassword, newToken, passwordMatches, sessionCookie, tokenFrom,
} from './auth.js';
import { award } from './badges.js';
import { habits, insights } from './insights.js';
import { MIGRATIONS, migrate } from './migrations.js';
import * as Move from './move.js';
import { periodBounds } from './periods.js';
import { Problem } from './problem.js';
import { createKeys, pushRequest, validEndpoint } from './push.js';
import { newRatings } from './rating.js';
import * as Tickets from './tickets.js';
import { networkOf, visitorFrom } from './visitor.js';

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;


export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.lastInvite = new Map();
    this.periodCache = new Map();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.accounts = new Accounts(this);
    const version = ctx.storage.kv.get('schema') ?? 0;
    if (version < MIGRATIONS.length) {
      ctx.storage.transactionSync(() => ctx.storage.kv.put('schema', migrate(this.sql, version)));
    }
  }

  // ---------------------------------------------------------------- called by the worker and by rooms

  /** The signed-in player for a cookie's token, or null. Ids are text everywhere outside the database. */
  async whoAmI(token) {
    if (!token) return null;
    const session = await digest(token);
    const row = this.one(
      'SELECT u.id, u.name, u.avatar FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?', session, Date.now(),
    );
    return row ? { id: String(row.id), name: row.name, avatar: row.avatar, session } : null;
  }

  /** Put a game on its players' lists. Safe to repeat. */
  gameStarted({ code, kind, pace, startedAt, playerIds, computers }) {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        'INSERT OR IGNORE INTO games (code, kind, pace, started_at, computers) VALUES (?, ?, ?, ?, ?)',
        code, kind, pace, startedAt, computers.length ? JSON.stringify(computers) : null,
      );
      for (const id of playerIds) this.sql.exec('INSERT OR IGNORE INTO seats (user_id, code) VALUES (?, ?)', Number(id), code);
    });
  }

  /** These players are out of a game that is still going. Nobody who leaves can win, and `recordFinish` fills in the rest. */
  playersLeft(code, playerIds) {
    for (const id of playerIds) {
      this.sql.exec(`UPDATE seats SET outcome = 'loss' WHERE user_id = ? AND code = ? AND outcome IS NULL`, Number(id), code);
    }
  }

  /** A slow game has reached this player's turn. */
  async turnStarted({ code, userId, deadline, here }) {
    this.sql.exec('UPDATE games SET turn_user = ?, deadline = ? WHERE code = ? AND finished_at IS NULL', Number(userId), deadline, code);
    if (here) return;
    const against = this.opponents(code, Number(userId)).map((o) => o.name);
    for (const s of this.sockets(userId)) send(s, { type: 'turn', code, against });
    this.ctx.waitUntil(this.notify(Number(userId)));
  }

  /** False if a block keeps this player apart from any of the others. */
  canPlayTogether(userId, otherIds) {
    const apart = this.keptApart(userId);
    return !otherIds.some((id) => apart.has(id));
  }

  /**
   * Safe to call more than once: only the first report of a game changes anyone's record.
   * Returns, in the order given, each player's rating after the game (null if the game did not count) and new badges.
   */
  recordFinish(game) {
    const { code, finishedAt, counted, results, computers } = game;
    this.gameStarted(game);
    this.periodCache.clear();
    this.ctx.storage.transactionSync(() => {
      if (this.one('SELECT finished_at FROM games WHERE code = ?', code).finished_at) return;
      this.sql.exec(
        'UPDATE games SET finished_at = ?, counted = ?, turn_user = NULL, computers = ? WHERE code = ?',
        finishedAt, counted ? 1 : 0, computers.length ? JSON.stringify(computers) : null, code,
      );
      const before = counted && results.map((r) => ({
        ...this.one('SELECT rating, games FROM users WHERE id = ?', Number(r.id)), place: r.place,
      }));
      const after = counted && newRatings(before);
      results.forEach((r, k) => {
        const id = Number(r.id);
        this.sql.exec('UPDATE seats SET score = ?, outcome = ?, place = ? WHERE user_id = ? AND code = ?', r.score, r.outcome, r.place, id, code);
        if (!counted) { award(this.sql, id, code, { ...r, bestWord: r.bestWordScore }); return; }
        this.sql.exec(
          'UPDATE seats SET rating = ?, rating_change = ? WHERE user_id = ? AND code = ?', after[k], after[k] - before[k].rating, id, code,
        );
        this.sql.exec(
          `UPDATE users SET rating = ?, games = games + 1, wins = wins + ?, ties = ties + ?, best_game = MAX(best_game, ?),
             best_word = CASE WHEN ? > best_word_score THEN ? ELSE best_word END,
             best_word_score = MAX(best_word_score, ?)
           WHERE id = ?`,
          after[k], r.outcome === 'win' ? 1 : 0, r.outcome === 'tie' ? 1 : 0, r.score,
          r.bestWordScore, r.bestWord, r.bestWordScore, id,
        );
      });
      // Once everyone's record is saved, because some badges compare players
      if (counted) for (const r of results) award(this.sql, Number(r.id), code, { ...r, bestWord: r.bestWordScore });
    });
    const won = this.all('SELECT user_id, badge FROM badges WHERE code = ?', code);
    return {
      badges: results.map((r) => won.filter((b) => b.user_id === Number(r.id)).map((b) => b.badge)),
      ratings: counted ? results.map((r) => {
        const seat = this.one('SELECT rating, rating_change FROM seats WHERE user_id = ? AND code = ?', Number(r.id), code);
        return { rating: seat.rating, change: seat.rating_change };
      }) : null,
    };
  }

  // ---------------------------------------------------------------- web requests

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws/hub') return this.connect(request);
    try {
      return await this.route(request, url);
    } catch (error) {
      if (error instanceof Problem) return Response.json({ ...error.more, error: error.message }, { status: error.status });
      console.error(error);
      return Response.json({ error: 'Something went wrong on our side. Please try again.' }, { status: 500 });
    }
  }

  async route(request, url) {
    // A passkey's answer is longer than anything a player sends
    const body = request.method === 'POST' ? await readJson(request, url.pathname.startsWith('/api/admin/') ? 20_000 : 2000) : {};
    const key = `${request.method} ${url.pathname.slice('/api/'.length)}`;
    const address = networkOf(request.headers.get('CF-Connecting-IP'));

    if (key === 'POST signup') return this.signUp(request, body, address);
    if (key === 'POST signin') return this.signIn(request, body, address);
    if (key === 'POST signout') return this.signOut(request);
    if (url.pathname.startsWith('/api/admin/')) return this.admin(request, url, body, address);

    const user = await this.whoAmI(tokenFrom(request));
    if (key === 'GET move' && url.origin === MOVED.from) return Move.goTo(await Move.leave(url.searchParams.get('to'), user?.id ?? null, Date.now()));
    if (key === 'GET arrive' && url.origin === MOVED.to) return this.arrive(request, url, user);
    if (user) this.noteSeen(user, request);
    if (key === 'GET me') return Response.json({ user: user && this.me(user), offers: this.accounts.offers() });
    const answer = await this.accounts.route(key, request, url, body, address, user);
    if (answer) return answer;
    if (key === 'GET leaderboard') return Response.json(this.leaderboard(user, url.searchParams.get('period')));
    if (key === 'GET player') return Response.json(this.profile(user, url.searchParams.get('name') ?? ''));
    if (!user) throw new Problem('Sign in to do that.', 401);

    switch (key) {
      case 'GET home': return Response.json(this.home(user));
      case 'GET players': return Response.json(this.search(user, url.searchParams.get('q') ?? ''));
      case 'POST favourite': return Response.json(this.setFavourite(user, body));
      case 'GET turns': return Response.json({ turns: this.turnsFor(Number(user.id)) });
      case 'POST avatar': return Response.json(this.setAvatar(user, body));
      case 'POST block': return Response.json(this.setBlock(user, body));
      case 'GET push-key': return Response.json({ key: (await this.pushKeys()).publicKey });
      case 'POST push': return Response.json(this.setPush(user, body, url.origin));
      case 'POST games': return Response.json({ code: await this.startRoom(user, body) });
      default: throw new Problem('Not found.', 404);
    }
  }

  async signUp(request, { name, password, from }, address) {
    const problem = checkUsername(name) ?? checkPassword(password);
    if (problem) throw new Problem(problem);
    if (this.one('SELECT id FROM users WHERE name_key = ?', name.toLowerCase())) throw nameTaken(name); // before the slow part
    const user = this.createPlayer(request, { name, hash: await hashPassword(password), from }, address);
    return this.openSession(request, user, 'signup');
  }

  /** `hash` is '' for someone who only uses Google. `also` runs with the new id, and if it fails there is no new player. */
  createPlayer(request, { name, hash, from }, address, also = () => {}) {
    if (this.one('SELECT id FROM users WHERE name_key = ?', name.toLowerCase())) throw nameTaken(name);
    this.spend(`signup|${address}`, 20, 60 * MINUTE, 'Too many new accounts from this connection. Try again in an hour.');
    const id = this.ctx.storage.transactionSync(() => {
      const row = this.one('INSERT INTO users (name, name_key, password, created_at) VALUES (?, ?, ?, ?) RETURNING id', name, name.toLowerCase(), hash, Date.now());
      also(row.id);
      return row.id;
    });
    this.record(() => About.cameFrom(this.sql, id, from, new URL(request.url).hostname));
    return { id, name, avatar: null };
  }

  async signIn(request, body, address) { return this.openSession(request, await this.checkSignIn(request, body, address), 'signin'); }

  /** A wrong name and a wrong password get the same answer. Tries are limited by name and by connection, and by name from everywhere. */
  async checkSignIn(request, { name, password }, address) {
    if (typeof name !== 'string' || typeof password !== 'string' || password.length > 200) {
      throw new Problem('Enter your username and password.');
    }
    const key = `signin|${address}|${name.toLowerCase().slice(0, 32)}`;
    const tooMany = 'Too many tries. Wait 15 minutes and try again.';
    this.spend(key, 10, 15 * MINUTE, tooMany);
    this.spend(`signin|${address}`, 100, 15 * MINUTE, tooMany);
    this.spend(`signin||${name.toLowerCase().slice(0, 32)}`, 100, 60 * MINUTE, 'Too many tries. Wait an hour and try again.');
    const user = this.one('SELECT id, name, avatar, password FROM users WHERE name_key = ?', name.toLowerCase());
    if (!user?.password || !(await passwordMatches(password, user.password))) {
      // Only for real accounts: people sometimes type their password in the wrong box
      if (user) this.record(() => Activity.note(this.sql, 'signin-failed', user.id, null, visitorFrom(request), Date.now()));
      throw new Problem('That username and password do not match.', 401);
    }
    this.sql.exec('DELETE FROM throttle WHERE key = ?', key);
    return user;
  }

  /** Someone sent here by the old address. If they are already signed in here, that stays as it is. */
  async arrive(request, url, user) {
    const id = await Move.arrive(url.searchParams.get('code'), Date.now());
    const player = !user && id && this.one('SELECT id, name, avatar FROM users WHERE id = ?', Number(id));
    const signedIn = player && await this.openSession(request, player, 'signin', false);
    return Move.goTo(Move.pageOf(url.searchParams.get('to')), signedIn ? { 'Set-Cookie': signedIn.headers.get('Set-Cookie') } : {});
  }

  /** `proved` is whether they have just shown who they are, which some changes to an account need. */
  async openSession(request, { id: userId, name, avatar }, how, proved = true) {
    const token = newToken();
    const session = await digest(token);
    this.sql.exec('DELETE FROM sessions WHERE user_id = ? AND expires_at < ?', userId, Date.now());
    this.sql.exec('INSERT INTO sessions (token, user_id, expires_at, proved_at) VALUES (?, ?, ?, ?)', session, userId, Date.now() + SESSION_MS, proved ? Date.now() : 0);
    this.record(() => {
      const visitor = visitorFrom(request);
      Activity.note(this.sql, how, userId, Activity.seen(this.sql, session, userId, visitor, Date.now()), visitor, Date.now());
    });
    return Response.json({ user: this.me({ name, avatar }) }, { headers: { 'Set-Cookie': sessionCookie(request, token) } });
  }

  async signOut(request) {
    const user = await this.whoAmI(tokenFrom(request));
    if (user) {
      const visitor = visitorFrom(request);
      this.record(() => Activity.note(this.sql, 'signout', Number(user.id), this.deviceOf(user, visitor), visitor, Date.now()));
      this.sql.exec('DELETE FROM sessions WHERE token = ?', user.session);
    }
    return Response.json({}, { headers: { 'Set-Cookie': sessionCookie(request, null) } });
  }

  /** What a player is told about themselves. */
  me({ name, avatar }) { return { name, avatar }; }

  // ---------------------------------------------------------------- devices and visits, and the admin pages

  /** Run something that writes down activity. If it fails, the player's request carries on regardless. */
  record(write) {
    try { write(); } catch (error) { console.error('activity not recorded', error); }
    if (this.willTidy) return;
    this.willTidy = true;
    this.ctx.waitUntil(this.ctx.storage.getAlarm().then((at) => at === null && this.ctx.storage.setAlarm(Date.now() + DAY)));
  }

  /** Once a day, delete activity that is too old to keep. */
  async alarm() {
    Tickets.forget(this.sql, Date.now());
    const left = [Activity, AdminAuth].map((part) => part.forget(this.sql, Date.now()));
    this.willTidy = left.includes(true);
    if (this.willTidy) await this.ctx.storage.setAlarm(Date.now() + DAY);
  }

  deviceOf(user, visitor) { return Activity.seen(this.sql, user.session, Number(user.id), visitor, Date.now()); }

  noteSeen(user, request) {
    this.record(() => {
      const device = this.deviceOf(user, visitorFrom(request));
      if (this.devicesHere().has(device)) Activity.stay(this.sql, device, Date.now());
    });
  }

  /** Ids of the devices that have the site open now. */
  devicesHere() { return new Set(this.sockets().map((s) => s.deserializeAttachment().device)); }

  /** Everything under /api/admin/. It has its own sign-in, and being signed in as a player makes no difference here. */
  async admin(request, url, body, address) {
    const key = `${request.method} ${url.pathname.slice('/api/admin/'.length)}`;
    const now = Date.now();
    const visitor = visitorFrom(request);
    const about = { host: url.hostname, origin: url.origin, visitor, now, setting: this.env.ADMIN_SETUP_CODE, code: body.code, response: body.response };
    const answer = (data, token) => Response.json(data, {
      headers: { 'Cache-Control': 'no-store', ...(token !== undefined && { 'Set-Cookie': AdminAuth.adminCookie(request, token) }) },
    });
    this.record(() => {}); // makes sure old entries in the admin log get tidied away

    const open = {
      'POST signin-options': async () => answer(await AdminAuth.signInOptions(this.sql, about)),
      'POST signin': async () => answer({}, await AdminAuth.signIn(this.sql, about)),
      'POST setup-options': async () => answer(await AdminAuth.setupOptions(this.sql, about)),
      'POST setup': async () => answer({}, await AdminAuth.setup(this.sql, about)),
    };
    if (Object.hasOwn(open, key)) {
      this.spend(`admin|${address}`, 30, 15 * MINUTE, 'Too many tries. Wait 15 minutes and try again.');
      return open[key]();
    }

    const session = await AdminAuth.whoIsAdmin(this.sql, AdminAuth.adminTokenFrom(request), url.hostname, now);
    if (!session) throw new Problem('Sign in with your admin passkey to do that.', 401);
    switch (key) {
      case 'GET security': return answer({ now, ...AdminAuth.security(this.sql, session, now) });
      case 'POST remove-passkey': AdminAuth.removePasskey(this.sql, session, body.id, visitor, now); return answer({});
      case 'POST signout': AdminAuth.signOut(this.sql, session, visitor, now); return answer({}, null);
      case 'POST signout-all': AdminAuth.signOutAll(this.sql, session, visitor, now); return answer({}, null);
      default:
        if (request.method !== 'GET') throw new Problem('Not found.', 404);
        return this.adminPage(key.slice('GET '.length), url.searchParams);
    }
  }

  adminPage(page, params) {
    const now = Date.now();
    const when = { now, offset: Admin.readOffset(params.get('offset')) };
    const before = Number(params.get('before')) || now + 1;
    const name = params.get('name');
    const row = name === null ? null : this.one('SELECT id FROM users WHERE name_key = ?', name.toLowerCase());
    if (name !== null && !row) throw new Problem('There is no player with that name.', 404);
    const online = this.onlineIds();
    const here = this.devicesHere();
    const timeline = () => {
      const found = Admin.timeline(this.sql, { id: row?.id, before });
      // A visit is still going on if it is the latest one from a device that is here
      const items = found.items.map((i) => ({ ...i, here: i.what === 'visit' && here.has(i.device) && this.isLatestVisit(i) }));
      return { ...found, items };
    };
    const pages = {
      overview: () => ({
        ...Admin.overview(this.sql, when), online: [...online].map((id) => this.one('SELECT name, avatar FROM users WHERE id = ?', Number(id))).filter(Boolean),
        playing: this.one('SELECT COUNT(*) AS n FROM games WHERE finished_at IS NULL').n, ...timeline(),
      }),
      activity: timeline,
      insights: () => insights(this.sql, { ...when, days: params.get('days') }),
      matches: () => {
        if (!row) throw new Problem('There is no player with that name.', 404);
        return Admin.matches(this.sql, row.id, { before, result: params.get('result') });
      },
      players: () => {
        const from = Math.max(0, Math.trunc(Number(params.get('from'))) || 0);
        const found = Admin.players(this.sql, { query: params.get('q') ?? '', order: params.get('order') ?? 'seen', from });
        return { ...found, players: found.players.map(({ id, ...p }) => ({ ...p, online: online.has(String(id)) })) };
      },
      player: () => {
        if (!row) throw new Problem('There is no player with that name.', 404);
        const details = Admin.player(this.sql, row.id, when);
        return {
          ...this.profile(null, name), ...details, ...timeline(), matches: Admin.matches(this.sql, row.id, { before }), online: online.has(String(row.id)),
          devices: details.devices.map((d) => ({ ...d, here: here.has(d.id) })), habits: habits(this.sql, row.id, when),
        };
      },
    };
    if (!Object.hasOwn(pages, page)) throw new Problem('Not found.', 404);
    return Response.json({ now, ...pages[page]() }, { headers: { 'Cache-Control': 'no-store' } });
  }

  isLatestVisit({ id, device }) {
    return this.one("SELECT MAX(id) AS id FROM activity WHERE device_id = ? AND what = 'visit'", device).id === id;
  }

  /** Count one use of something limited, such as sign-in tries, and refuse once there have been too many. */
  spend(key, limit, windowMs, message) {
    const now = Date.now();
    this.sql.exec('DELETE FROM throttle WHERE resets_at < ?', now);
    const { count } = this.one(
      `INSERT INTO throttle VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = count + 1 RETURNING count`,
      key, now + windowMs,
    );
    if (count > limit) throw new Problem(message, 429);
  }

  home(user) {
    const id = Number(user.id);
    return {
      me: this.ranked(this.one('SELECT * FROM users WHERE id = ?', id)),
      favourites: this.favourites(id),
      blocked: this.blockedNames(id),
      playing: this.gamesFor(id, false, 10),
      recent: this.gamesFor(id, true, 10),
    };
  }

  favourites(id) {
    const online = this.onlineFor(id);
    return this.all(
      'SELECT u.id, u.name, u.avatar FROM favourites f JOIN users u ON u.id = f.favourite_id WHERE f.user_id = ? ORDER BY u.name_key', id,
    ).map((u) => ({ name: u.name, avatar: u.avatar, online: online.has(String(u.id)) }))
      .sort((a, b) => b.online - a.online);
  }

  /** A player's current or finished games, with the ones waiting for them first. A current game they have left is in neither. */
  gamesFor(id, finished, limit) {
    const games = this.all(
      `SELECT g.*, s.score, s.outcome, s.rating_change FROM seats s JOIN games g ON g.code = s.code
       WHERE s.user_id = ? AND g.finished_at IS ${finished ? 'NOT NULL' : 'NULL AND s.outcome IS NULL'}
       ORDER BY ${finished ? 'g.finished_at DESC' : 'g.turn_user = s.user_id DESC, g.started_at DESC'} LIMIT ?`, id, limit,
    );
    return games.map((g) => ({
      code: g.code, kind: g.kind, pace: g.pace, at: g.finished_at ?? g.started_at, score: g.score, outcome: g.outcome,
      counted: !!g.counted, ratingChange: g.rating_change,
      // Only slow games report whose turn it is
      yourTurn: clockFor(g.pace)?.slow && g.turn_user ? g.turn_user === id : null, deadline: g.deadline,
      others: this.opponents(g.code, id),
    }));
  }

  /** Everyone else in a game, computers included. */
  opponents(code, id) {
    const people = this.all('SELECT u.name, u.avatar, s.score FROM seats s JOIN users u ON u.id = s.user_id WHERE s.code = ? AND s.user_id != ?', code, id);
    const computers = JSON.parse(this.one('SELECT computers FROM games WHERE code = ?', code)?.computers ?? '[]');
    return [...people, ...computers.map((c) => ({ ...c, computer: true }))];
  }

  /** Slow games waiting for this player. The service worker asks for these when a push arrives. */
  turnsFor(id) {
    return this.all('SELECT g.code FROM seats s JOIN games g ON g.code = s.code WHERE s.user_id = ? AND g.turn_user = ? AND g.finished_at IS NULL LIMIT 10', id, id)
      .map(({ code }) => ({ code, against: this.opponents(code, id).map((o) => o.name) }));
  }

  /** The all-time board. `you` is there even when you are outside the top 50. */
  leaderboard(user, period) {
    if (period === 'week' || period === 'month') return this.periodBoard(user, period);
    const mine = user && this.one('SELECT * FROM users WHERE id = ?', Number(user.id));
    return {
      players: this.all('SELECT * FROM users WHERE games > 0 ORDER BY rating DESC, wins DESC, id LIMIT 50').map((r) => this.card(r)),
      you: mine?.games ? this.ranked(mine) : null,
      newcomers: this.all('SELECT name, avatar FROM users WHERE games = 0 ORDER BY id DESC LIMIT 24'),
    };
  }

  /** Who has gained the most rating since the week (Monday) or month began, in UTC. */
  periodBoard(user, period) {
    const { since, until } = periodBounds(period, new Date());
    let board = this.periodCache.get(period);
    if (board?.since !== since) {
      board = {
        since,
        rows: this.all(
          `SELECT u.name, u.avatar, SUM(s.rating_change) AS gained, SUM(s.outcome = 'win') AS wins, SUM(s.outcome = 'loss') AS losses,
             COUNT(*) AS games, MAX(s.score) AS bestGame, u.rating
           FROM games g JOIN seats s ON s.code = g.code JOIN users u ON u.id = s.user_id
           WHERE g.finished_at >= ? AND g.counted = 1 GROUP BY u.id ORDER BY gained DESC, wins DESC, u.id`, since,
        ),
      };
      this.periodCache.set(period, board); // cleared whenever a game finishes
    }
    const at = user ? board.rows.findIndex((r) => r.name === user.name) : -1;
    return { players: board.rows.slice(0, 50), you: at >= 0 ? { ...board.rows[at], rank: at + 1 } : null, until };
  }

  /** A player's card plus their place on the leaderboard, which starts with their first counted game. */
  ranked(u) {
    if (!u.games) return { ...this.card(u), rank: null };
    const { ahead } = this.one(
      `SELECT COUNT(*) AS ahead FROM users
       WHERE games > 0 AND (rating > ? OR (rating = ? AND (wins > ? OR (wins = ? AND id < ?))))`,
      u.rating, u.rating, u.wins, u.wins, u.id,
    );
    return { ...this.card(u), rank: ahead + 1 };
  }

  search(user, query) {
    const q = query.toLowerCase();
    if (!/^[a-z0-9_]{1,16}$/.test(q)) return { players: [] };
    const stars = this.starredBy(user);
    const online = this.onlineFor(user.id);
    // '{' sorts just after every letter, digit and underscore, so this is an indexed "starts with".
    return {
      players: this.all(
        'SELECT id, name, avatar FROM users WHERE name_key >= ? AND name_key < ? AND id != ? ORDER BY name_key LIMIT 8', q, `${q}{`, Number(user.id),
      ).map((u) => ({ name: u.name, avatar: u.avatar, favourite: stars.has(u.id), online: online.has(String(u.id)) })),
    };
  }

  profile(user, name) {
    const row = this.one('SELECT * FROM users WHERE name_key = ?', name.toLowerCase());
    if (!row) throw new Problem('There is no player with that name.', 404);
    const you = row.id === Number(user?.id);
    const history = this.all(
      `SELECT g.finished_at AS at, s.rating, s.rating_change AS change FROM seats s JOIN games g ON g.code = s.code
       WHERE s.user_id = ? AND g.counted = 1 ORDER BY g.finished_at DESC LIMIT 60`, row.id,
    ).reverse();
    return {
      player: {
        ...this.ranked(row),
        you,
        online: user ? this.onlineFor(user.id).has(String(row.id)) : null, // only shown to people who are signed in
        blocked: !!user && !!this.one('SELECT 1 AS yes FROM blocks WHERE user_id = ? AND blocked_id = ?', Number(user.id), row.id),
      },
      badges: this.all('SELECT badge, earned_at AS at FROM badges WHERE user_id = ? ORDER BY earned_at', row.id),
      history,
      rivals: this.headToHead(row.id),
      versusYou: user && !you ? this.headToHead(row.id, Number(user.id))[0] ?? null : null,
      blocked: you ? this.blockedNames(row.id) : [],
      recent: this.gamesFor(row.id, true, 10),
    };
  }

  /** Rated games this player shared with others: how often they finished ahead, behind or level. */
  headToHead(id, rival = null) {
    return this.all(
      `SELECT u.name, u.avatar, COUNT(*) AS games, SUM(s.place < o.place) AS ahead, SUM(s.place > o.place) AS behind, SUM(s.place = o.place) AS level
       FROM seats s JOIN games g ON g.code = s.code AND g.counted = 1
       JOIN seats o ON o.code = s.code AND o.user_id != s.user_id JOIN users u ON u.id = o.user_id
       WHERE s.user_id = ?1 AND (?2 IS NULL OR o.user_id = ?2) GROUP BY o.user_id ORDER BY games DESC, ahead DESC LIMIT 8`, id, rival,
    );
  }

  /** `avatar` is null to go back to the one made from their name. */
  setAvatar(user, { avatar = null }) {
    if (avatar !== null && !validAvatar(avatar)) throw new Problem('Pick a colour and a picture or letter.');
    this.sql.exec('UPDATE users SET avatar = ? WHERE id = ?', avatar, Number(user.id));
    this.periodCache.clear();
    return { user: this.me({ name: user.name, avatar }) };
  }

  // ---------------------------------------------------------------- blocking

  /** Blocking also removes each from the other's favourites, which is why both lists are returned. */
  setBlock(user, { name, on }) {
    const target = typeof name === 'string' && this.one('SELECT id FROM users WHERE name_key = ?', name.toLowerCase());
    if (!target) throw new Problem('There is no player with that name.', 404);
    const id = Number(user.id);
    if (target.id === id) throw new Problem('You cannot block yourself.');
    if (on) {
      if (this.one('SELECT COUNT(*) AS n FROM blocks WHERE user_id = ?', id).n >= 500) throw new Problem('You have reached the limit for blocked players.');
      this.sql.exec('INSERT OR IGNORE INTO blocks VALUES (?, ?)', id, target.id);
      this.sql.exec('DELETE FROM favourites WHERE (user_id = ?1 AND favourite_id = ?2) OR (user_id = ?2 AND favourite_id = ?1)', id, target.id);
    } else {
      this.sql.exec('DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?', id, target.id);
    }
    return { blocked: this.blockedNames(id), favourites: this.favourites(id) };
  }

  blockedNames(id) {
    return this.all('SELECT u.name FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ? ORDER BY u.name_key', id).map((r) => r.name);
  }

  /** Everyone this player has blocked or been blocked by. */
  keptApart(id) {
    return new Set(this.all(
      'SELECT blocked_id AS id FROM blocks WHERE user_id = ?1 UNION SELECT user_id FROM blocks WHERE blocked_id = ?1', Number(id),
    ).map((r) => String(r.id)));
  }

  /** Who this player can see online: people who blocked them simply look offline. */
  onlineFor(id) {
    const online = this.onlineIds();
    for (const other of this.keptApart(id)) online.delete(other);
    return online;
  }

  // ---------------------------------------------------------------- notifications

  async pushKeys() {
    let keys = this.ctx.storage.kv.get('push-keys');
    if (!keys) {
      const made = await createKeys();
      keys = this.ctx.storage.kv.get('push-keys'); // another request may have got there first
      if (!keys) this.ctx.storage.kv.put('push-keys', keys = made);
    }
    return keys;
  }

  setPush(user, { endpoint, on }, site) {
    const id = Number(user.id);
    if (!on) {
      if (typeof endpoint === 'string') this.sql.exec('DELETE FROM push WHERE endpoint = ? AND user_id = ?', endpoint, id);
      return {};
    }
    if (!validEndpoint(endpoint)) throw new Problem('This browser’s notifications are not supported.');
    this.sql.exec('INSERT INTO push VALUES (?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, site = excluded.site', endpoint, id, site);
    // Keep the ten newest devices
    this.sql.exec('DELETE FROM push WHERE user_id = ?1 AND rowid NOT IN (SELECT rowid FROM push WHERE user_id = ?1 ORDER BY rowid DESC LIMIT 10)', id);
    return {};
  }

  /** Wake all of a player's devices, and forget any whose push service says they are gone. */
  async notify(userId) {
    const devices = this.all('SELECT endpoint, site FROM push WHERE user_id = ?', userId);
    if (!devices.length) return;
    const keys = await this.pushKeys();
    await Promise.all(devices.map(async ({ endpoint, site }) => {
      try {
        const response = await fetch(await pushRequest(endpoint, keys, site));
        if (response.status === 404 || response.status === 410) this.sql.exec('DELETE FROM push WHERE endpoint = ?', endpoint);
        else if (!response.ok) console.error('push refused', new URL(endpoint).hostname, response.status, (await response.text()).slice(0, 200));
      } catch (error) { console.error('push failed', error); }
    }));
  }

  // ---------------------------------------------------------------- favourites

  setFavourite(user, { name, on }) {
    const target = typeof name === 'string' && this.one('SELECT id FROM users WHERE name_key = ?', name.toLowerCase());
    if (!target) throw new Problem('There is no player with that name.', 404);
    const id = Number(user.id);
    if (target.id === id) throw new Problem('You cannot favourite yourself.');
    if (on) {
      if (this.one('SELECT 1 AS yes FROM blocks WHERE user_id = ? AND blocked_id = ?', id, target.id)) throw new Problem('Unblock this player first.');
      if (this.one('SELECT COUNT(*) AS n FROM favourites WHERE user_id = ?', id).n >= 200) {
        throw new Problem('You can have up to 200 favourites.');
      }
      this.sql.exec('INSERT OR IGNORE INTO favourites VALUES (?, ?)', id, target.id);
    } else {
      this.sql.exec('DELETE FROM favourites WHERE user_id = ? AND favourite_id = ?', id, target.id);
    }
    return { favourites: this.favourites(id) };
  }

  starredBy(user) {
    if (!user) return new Set();
    return new Set(this.all('SELECT favourite_id AS id FROM favourites WHERE user_id = ?', Number(user.id)).map((r) => r.id));
  }

  /** The parts of a user that anyone may see. Never send a whole row: it has the password hash in it. */
  card(u) {
    return {
      name: u.name, avatar: u.avatar, rating: u.rating, games: u.games, wins: u.wins, ties: u.ties, losses: u.games - u.wins - u.ties,
      bestGame: u.best_game, bestWord: u.best_word, bestWordScore: u.best_word_score,
    };
  }

  /** A game someone asked for: private, or against a computer. Random games come from match(). */
  startRoom(user, { pace = 'turn', computer }) {
    if (!clockFor(pace)) throw new Problem('Choose a clock for this game.');
    if (computer !== undefined && !Object.hasOwn(LEVEL_NAMES, computer)) throw new Problem('Choose easy, medium or hard.');
    this.spend(`create|${user.id}`, 30, 60 * MINUTE, 'That is a lot of new games. Take a short break.');
    return this.createRoom(computer ? 'computer' : 'private', [user], { pace, computers: computer ? [computer] : [] });
  }

  /** Make a game under a new code and return the code. */
  async createRoom(kind, players, { pace = 'turn', computers = [] } = {}) {
    const seated = players.map(({ id, name }) => ({ id, name, avatar: this.one('SELECT avatar FROM users WHERE id = ?', Number(id))?.avatar }));
    for (let tries = 0; tries < 5; tries++) {
      const code = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => CODE_LETTERS[b % 32]).join('');
      const room = this.env.ROOM.get(this.env.ROOM.idFromName(code));
      const started = await room.create({ code, kind, pace, players: seated, computers });
      if (!started) continue; // that code is already in use
      if (started.summary) this.gameStarted(started.summary);
      if (started.turn) await this.turnStarted(started.turn);
      return code;
    }
    throw new Problem('Could not make a game just now. Please try again.', 503);
  }

  // ---------------------------------------------------------------- live connection

  /** One socket per open tab. What we know about each is attached to it, so it survives the Hub being put to sleep. */
  async connect(request) {
    const user = { id: request.headers.get('x-user-id'), name: request.headers.get('x-user-name') };
    const session = await digest(tokenFrom(request));
    this.record(() => {
      const visitor = visitorFrom(request);
      user.device = this.deviceOf({ ...user, session }, visitor);
      if (!this.devicesHere().has(user.device)) Activity.arrive(this.sql, user.device, Number(user.id), visitor, Date.now());
    });
    const [client, server] = Object.values(new WebSocketPair());
    const wasOnline = this.onlineIds().has(user.id);
    this.ctx.acceptWebSocket(server, [user.id]);
    server.serializeAttachment({ ...user, queue: 0, since: 0 });
    if (!wasOnline) this.announce(user, true);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, raw) {
    let message;
    try { message = typeof raw === 'string' && raw.length < 1000 && JSON.parse(raw); } catch { /* ignored below */ }
    if (!message) return;
    const me = socket.deserializeAttachment();

    if (message.type === 'queue' && [2, 3, 4].includes(message.size)) {
      const previous = me.queue;
      socket.serializeAttachment({ ...me, queue: message.size, since: Date.now() });
      if (previous && previous !== message.size) this.tellQueue(previous);
      await this.match(message.size);
    } else if (message.type === 'unqueue' && me.queue) {
      socket.serializeAttachment({ ...me, queue: 0 });
      this.tellQueue(me.queue);
    } else if (message.type === 'invite') {
      this.invite(socket, me, message);
    } else if (message.type === 'screen') {
      socket.serializeAttachment({ ...me, screenAt: Date.now() });
      this.record(() => Activity.watched(this.sql, Number(me.id), message, me.screenAt ?? null, Date.now()));
    }
  }

  webSocketClose(socket) { this.gone(socket); }
  webSocketError(socket) { this.gone(socket); }

  /** A tab closed. The player only goes offline when it was their last one. */
  gone(socket) {
    const me = socket.deserializeAttachment();
    if (!me || me.closed) return;
    socket.serializeAttachment({ ...me, queue: 0, closed: true });
    if (me.queue) this.tellQueue(me.queue);
    if (me.device && !this.devicesHere().has(me.device)) this.record(() => Activity.stay(this.sql, me.device, Date.now()));
    if (!this.onlineIds().has(me.id)) this.announce(me, false);
  }

  /** Open sockets: everyone's, or one player's if given their id. */
  sockets(tag) {
    return this.ctx.getWebSockets(tag).filter((s) => s.readyState === WebSocket.OPEN && !s.deserializeAttachment()?.closed);
  }

  onlineIds() {
    return new Set(this.sockets().map((s) => s.deserializeAttachment().id));
  }

  /** Everyone waiting for a game of this size, longest wait first, one entry per person. */
  waiting(size) {
    const people = new Map();
    const entries = this.sockets()
      .map((socket) => ({ socket, ...socket.deserializeAttachment() }))
      .filter((e) => e.queue === size)
      .sort((a, b) => a.since - b.since);
    for (const { socket, id, name } of entries) {
      if (!people.has(id)) people.set(id, { id, name, sockets: [] });
      people.get(id).sockets.push(socket);
    }
    return [...people.values()];
  }

  /** Start a random game if enough people are waiting, otherwise tell them how many there are. */
  async match(size) {
    const group = this.compatible(this.waiting(size), size);
    if (!group) { this.tellQueue(size); return; }
    // Take them out of the queue before the first await, so nobody can be matched twice.
    for (const person of group) {
      for (const s of person.sockets) s.serializeAttachment({ ...s.deserializeAttachment(), queue: 0 });
    }
    this.tellQueue(size);
    let message;
    try {
      message = { type: 'matched', code: await this.createRoom('random', group.map(({ id, name }) => ({ id, name }))) };
    } catch (error) {
      console.error(error);
      message = { type: 'queue-failed', message: 'We found players but could not start the game. Please try again.' };
    }
    for (const person of group) for (const s of person.sockets) send(s, message);
  }

  /** The longest-waiting people who can all play together, leaving out anyone kept apart by a block. */
  compatible(people, size) {
    const apart = new Map(people.map((p) => [p.id, this.keptApart(p.id)]));
    for (let first = 0; first + size <= people.length; first++) {
      const group = [people[first]];
      for (const p of people.slice(first + 1)) {
        if (group.length < size && group.every((g) => !apart.get(g.id).has(p.id))) group.push(p);
      }
      if (group.length === size) return group;
    }
    return null;
  }

  /** Tell everyone waiting for this size how many are here. */
  tellQueue(size) {
    const people = this.waiting(size);
    // Never claim the table is full: if two people are kept apart by a block, it still needs someone else.
    const waiting = Math.min(people.length, size - 1);
    for (const p of people) for (const s of p.sockets) send(s, { type: 'queued', size, waiting });
  }

  /** Pass on an invitation. Pressing Invite twice within ten seconds sends only one. */
  invite(socket, me, { to, code }) {
    if (typeof to !== 'string' || !/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return;
    const target = this.one('SELECT id, name FROM users WHERE name_key = ?', to.toLowerCase());
    if (!target || String(target.id) === me.id) return;
    const key = `${me.id}|${target.id}|${code}`;
    const now = Date.now();
    for (const [k, at] of this.lastInvite) if (now - at > 10_000) this.lastInvite.delete(k);
    if (this.lastInvite.has(key)) return send(socket, { type: 'invited', to: target.name, ok: true });
    // A blocked invitation looks the same as the player being away.
    const theirs = this.keptApart(me.id).has(String(target.id)) ? [] : this.sockets(String(target.id));
    if (theirs.length) this.lastInvite.set(key, now);
    for (const s of theirs) send(s, { type: 'invite', from: me.name, code });
    send(socket, { type: 'invited', to: target.name, ok: theirs.length > 0 });
  }

  /** Tell people who favourited this player that they came online or left. */
  announce(user, online) {
    const fans = new Set(this.all('SELECT user_id FROM favourites WHERE favourite_id = ?', Number(user.id)).map((r) => String(r.user_id)));
    for (const s of this.sockets()) {
      if (fans.has(s.deserializeAttachment().id)) send(s, { type: 'presence', name: user.name, online });
    }
  }

  // ---------------------------------------------------------------- small helpers

  all(query, ...args) { return this.sql.exec(query, ...args).toArray(); }
  one(query, ...args) { return this.all(query, ...args)[0] ?? null; }
}

const nameTaken = (name) => new Problem(`The username ${name} is taken. Try another.`, 409);

function send(socket, message) {
  try { socket.send(JSON.stringify(message)); } catch { /* it closed a moment ago */ }
}

async function readJson(request, longest) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new Problem('Send JSON.', 415);
  const text = await request.text();
  if (text.length > longest) throw new Problem('That request is too large.', 413);
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object') return value;
  } catch { /* fall through */ }
  throw new Problem('That request could not be read.');
}
