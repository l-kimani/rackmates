// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// What the admin pages show. Everything here only reads. The Hub checks who is asking before it calls any of it.
const DAY = 24 * 60 * 60 * 1000;
const PAGE = 15;

const all = (sql, query, ...args) => sql.exec(query, ...args).toArray();
const one = (sql, query, ...args) => all(sql, query, ...args)[0] ?? null;

/**
 * Usernames allowed to see the admin pages, from the private ADMINS setting: `wrangler secret put ADMINS`.
 * Only accounts that already exist can be admins, because nobody can sign up with a name on this list.
 */
export function adminNames(setting) {
  return new Set((setting ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean));
}

/** Midnight today for someone whose clock is `offset` minutes ahead of UTC. */
export function startOfDay(now, offset) {
  const shift = offset * 60_000;
  return Math.floor((now + shift) / DAY) * DAY - shift;
}

/** Minutes ahead of UTC, as sent by the browser. Anything odd counts as UTC. */
export function readOffset(text) {
  const offset = Number(text);
  return Number.isInteger(offset) && Math.abs(offset) <= 14 * 60 ? offset : 0;
}

/** The front page: totals, the last 30 days one by one, where players are and what they use. */
export function overview(sql, { now, offset }) {
  const today = startOfDay(now, offset);
  const since = today - 29 * DAY;
  const count = (query, ...args) => one(sql, query, ...args).n;
  // Someone who stays past midnight was here on both days
  const here = "(SELECT user_id, at FROM activity WHERE what != 'signin-failed' UNION ALL SELECT user_id, until FROM activity WHERE what != 'signin-failed')";
  const active = (from) => count(`SELECT COUNT(DISTINCT user_id) AS n FROM ${here} WHERE at >= ?`, from);
  const perDay = (what, from, at) => {
    const days = Array(30).fill(0);
    const rows = all(sql, `SELECT CAST((${at} - ?1) / ${DAY} AS INTEGER) AS day, ${what} AS n FROM ${from} WHERE ${at} >= ?1 GROUP BY 1`, since);
    for (const { day, n } of rows) if (day >= 0 && day < 30) days[day] = n;
    return days;
  };
  const devices = (column) => all(sql,
    `SELECT ${column} AS name, COUNT(*) AS n FROM devices WHERE last_at >= ? GROUP BY 1 ORDER BY n DESC, name LIMIT 12`, since);
  return {
    totals: {
      players: count('SELECT COUNT(*) AS n FROM users'),
      today: active(today), week: active(today - 6 * DAY), month: active(since),
      joined: count('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', today - 6 * DAY),
      finished: count('SELECT COUNT(*) AS n FROM games WHERE finished_at >= ?', today - 6 * DAY),
    },
    days: {
      since,
      active: perDay('COUNT(DISTINCT user_id)', here, 'at'),
      joined: perDay('COUNT(*)', 'users', 'created_at'),
      finished: perDay('COUNT(*)', 'games', 'finished_at'),
    },
    countries: all(sql,
      'SELECT country AS name, COUNT(DISTINCT user_id) AS n FROM devices WHERE last_at >= ? GROUP BY 1 ORDER BY n DESC, name LIMIT 12', since),
    kinds: devices('kind'), systems: devices('system'), browsers: devices('browser'),
    trackedSince: one(sql, 'SELECT MIN(at) AS at FROM activity').at,
  };
}

const ORDERS = {
  seen: 'lastSeen DESC', joined: 'u.created_at DESC', rating: 'u.games > 0 DESC, u.rating DESC', games: 'played DESC',
};

/** Everyone, a page at a time, with the device they used last. */
export function players(sql, { query = '', order = 'seen', from = 0 }) {
  const rows = all(sql,
    `SELECT u.name, u.avatar, u.rating, u.games, u.wins, u.created_at AS joined,
       (SELECT COUNT(*) FROM seats s JOIN games g ON g.code = s.code WHERE s.user_id = u.id AND g.finished_at IS NOT NULL) AS played,
       d.last_at AS lastSeen, d.country, d.region, d.city, d.kind, d.system, d.browser, u.id
     FROM users u LEFT JOIN devices d ON d.id = (SELECT id FROM devices WHERE user_id = u.id ORDER BY last_at DESC LIMIT 1)
     WHERE INSTR(u.name_key, ?) > 0 ORDER BY ${Object.hasOwn(ORDERS, order) ? ORDERS[order] : ORDERS.seen}, u.id DESC LIMIT ? OFFSET ?`,
    query.toLowerCase(), PAGE + 1, from);
  return { players: rows.slice(0, PAGE), more: rows.length > PAGE };
}

/** One player's progress and devices, beyond what is on their public profile. */
export function player(sql, id, { now, offset }) {
  const today = startOfDay(now, offset);
  const user = one(sql, 'SELECT created_at AS joined FROM users WHERE id = ?', id);
  const count = (query) => one(sql, query, id).n;
  return {
    joined: user.joined,
    kinds: all(sql,
      `SELECT g.kind, COUNT(*) AS games, SUM(s.outcome = 'win') AS won, SUM(s.outcome = 'tie') AS tied, ROUND(AVG(s.score)) AS average, MAX(s.score) AS best
       FROM seats s JOIN games g ON g.code = s.code WHERE s.user_id = ? AND g.finished_at IS NOT NULL GROUP BY g.kind ORDER BY games DESC`, id),
    playing: count('SELECT COUNT(*) AS n FROM seats s JOIN games g ON g.code = s.code WHERE s.user_id = ? AND g.finished_at IS NULL'),
    activeDays: one(sql,
      `SELECT COUNT(DISTINCT CAST((at - ?2) / ${DAY} AS INTEGER)) AS n FROM (
         SELECT at FROM activity WHERE user_id = ?1 AND what != 'signin-failed' UNION ALL
         SELECT until FROM activity WHERE user_id = ?1 AND what != 'signin-failed') WHERE at >= ?2`, id, today - 29 * DAY).n,
    favourites: count('SELECT COUNT(*) AS n FROM favourites WHERE user_id = ?'),
    fans: count('SELECT COUNT(*) AS n FROM favourites WHERE favourite_id = ?'),
    blockedBy: count('SELECT COUNT(*) AS n FROM blocks WHERE blocked_id = ?'),
    devices: all(sql,
      `SELECT d.*, EXISTS (SELECT 1 FROM sessions s WHERE s.token = d.session AND s.expires_at > ?) AS signedIn
       FROM devices d WHERE d.user_id = ? ORDER BY d.last_at DESC LIMIT 50`, now, id).map(({ session, user_id, ...device }) => device),
  };
}

/** What has happened, newest first: sign-ins and visits together with games. For one player if given their id. */
export function timeline(sql, { id = null, before, limit = 40 }) {
  const notes = all(sql,
    `SELECT a.id, a.what, a.at, a.until, a.ip, a.country, a.region, a.city, a.device_id AS device, u.name, u.avatar, d.browser, d.system, d.kind
     FROM activity a JOIN users u ON u.id = a.user_id LEFT JOIN devices d ON d.id = a.device_id
     WHERE a.at < ? ${id === null ? '' : 'AND a.user_id = ?'} ORDER BY a.at DESC, a.id DESC LIMIT ?`,
    ...[before, id, limit + 1].filter((v) => v !== null));
  const games = (what, at) => all(sql,
    `SELECT '${what}' AS what, g.${at} AS at, g.code, g.kind AS game, g.pace, g.computers FROM games g
     WHERE g.${at} < ? ${id === null ? '' : 'AND EXISTS (SELECT 1 FROM seats s WHERE s.code = g.code AND s.user_id = ?)'} ORDER BY g.${at} DESC LIMIT ?`,
    ...[before, id, limit + 1].filter((v) => v !== null));
  const items = [...notes, ...games('started', 'started_at'), ...games('finished', 'finished_at')].sort((a, b) => b.at - a.at);
  return {
    items: items.slice(0, limit).map(({ computers, ...item }) => (item.code ? {
      ...item,
      players: [
        ...all(sql, 'SELECT u.name, u.avatar, s.score, s.outcome FROM seats s JOIN users u ON u.id = s.user_id WHERE s.code = ?', item.code),
        ...JSON.parse(computers ?? '[]').map((c) => ({ ...c, computer: true })),
      ],
    } : item)),
    more: items.length > limit,
  };
}
