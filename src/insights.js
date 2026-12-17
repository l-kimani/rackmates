// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// What the admin pages say about players as a whole: whether they come back, when and how they play, and who they are.
// Everything here only reads. The Hub checks who is asking before it calls any of it.
import { AGES, GENDERS } from '../public/shared/options.js';
import { HOUR } from './activity.js';
import { startOfDay } from './admin.js';

const DAY = 24 * HOUR;
const FEWEST_ANSWERS = 5; // below this, totals could give away what one person said
export const PERIODS = [7, 30, 90];

const all = (sql, query, ...args) => sql.exec(query, ...args).toArray();
const one = (sql, query, ...args) => all(sql, query, ...args)[0] ?? null;
const REAL = "what != 'signin-failed'"; // someone else typing a wrong password is not the player being here

export function insights(sql, { now, offset, days }) {
  const period = PERIODS.includes(Number(days)) ? Number(days) : 30;
  const since = startOfDay(now, offset) - (period - 1) * DAY;
  const sinceHour = Math.ceil(since / HOUR);
  const top = (query, ...args) => all(sql, `${query} GROUP BY 1 ORDER BY n DESC, name LIMIT 8`, ...args);
  const times = all(sql, 'SELECT SUM(seconds) AS n FROM screen_time WHERE hour >= ? GROUP BY user_id', sinceHour).map((r) => r.n);
  return {
    days: period, since, trackedSince: one(sql, 'SELECT MIN(at) AS at FROM activity').at,
    kept: [1, 7, 30].map((after) => ({ after, ...kept(sql, after, now) })),
    steps: firstSteps(sql, since),
    visits: visits(sql, since),
    week: week(sql, sinceHour, offset),
    screen: {
      players: times.length, total: times.reduce((a, b) => a + b, 0),
      // How many players had less than 15 minutes, an hour, five hours, or more
      spread: [0, 900, 3600, 18_000].map((from, k, all_) => ({ from, n: times.filter((t) => t >= from && t < (all_[k + 1] ?? Infinity)).length })),
      pages: top('SELECT page AS name, SUM(seconds) AS n FROM page_time WHERE hour >= ?', sinceHour),
    },
    games: {
      kinds: all(sql,
        `SELECT kind AS name, COUNT(*) AS n, SUM(finished_at IS NOT NULL) AS finished,
           AVG(CASE WHEN pace != 'day' THEN finished_at - started_at END) AS lasted FROM games WHERE started_at >= ? GROUP BY kind ORDER BY n DESC`, since),
      paces: top('SELECT pace AS name, COUNT(*) AS n FROM games WHERE started_at >= ?', since),
    },
    using: using(sql, since),
    people: {
      languages: top(
        `SELECT LOWER(CASE WHEN INSTR(language, '-') THEN SUBSTR(language, 1, INSTR(language, '-') - 1) ELSE language END) AS name, COUNT(DISTINCT user_id) AS n
         FROM devices WHERE last_at >= ?`, since),
      cities: top("SELECT city || '|' || COALESCE(country, '') AS name, COUNT(DISTINCT user_id) AS n FROM devices WHERE city IS NOT NULL AND last_at >= ?", since),
      cameFrom: top('SELECT a.came_from AS name, COUNT(*) AS n FROM about a JOIN users u ON u.id = a.user_id WHERE a.came_from IS NOT NULL AND u.created_at >= ?', since),
      ages: answers(sql, 'age', AGES), genders: answers(sql, 'gender', GENDERS), fewest: FEWEST_ANSWERS,
    },
  };
}

/** Of the players who joined at least `after` days ago, how many were here that long after joining, or later. */
function kept(sql, after, now) {
  const tracked = one(sql, 'SELECT MIN(at) AS at FROM activity').at ?? now; // we can't tell for anyone who joined before this
  return one(sql,
    `SELECT COUNT(*) AS of, COALESCE(SUM(EXISTS (SELECT 1 FROM activity a WHERE a.user_id = u.id AND a.${REAL} AND a.until >= u.created_at + ?1)), 0) AS n
     FROM users u WHERE u.created_at >= ?2 AND u.created_at <= ?3`, after * DAY, tracked, now - after * DAY);
}

/** How far the players who joined since then have got. */
function firstSteps(sql, since) {
  const finished = '(SELECT COUNT(*) FROM seats s JOIN games g ON g.code = s.code WHERE s.user_id = u.id AND g.finished_at IS NOT NULL)';
  return one(sql,
    `SELECT COUNT(*) AS joined, COALESCE(SUM(EXISTS (SELECT 1 FROM seats s WHERE s.user_id = u.id)), 0) AS started,
       COALESCE(SUM(${finished} >= 1), 0) AS finished, COALESCE(SUM(${finished} >= 3), 0) AS three,
       COALESCE(SUM(EXISTS (SELECT 1 FROM favourites f WHERE f.user_id = u.id)), 0) AS starred
     FROM users u WHERE u.created_at >= ?`, since);
}

/** The middle visit says more than the average, which a few very long ones pull up. */
function visits(sql, since, id = null) {
  const where = `FROM activity WHERE what = 'visit' AND at >= ?1 AND (?2 IS NULL OR user_id = ?2)`;
  const { n, players } = one(sql, `SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS players ${where}`, since, id);
  const middle = one(sql, `SELECT until - at AS ms ${where} ORDER BY 1 LIMIT 1 OFFSET ?3`, since, id, Math.floor(n / 2));
  return { n, players, middle: middle?.ms ?? null };
}

/** Seconds on screen in each hour of the week: seven days from Monday, 24 hours each, on the admin's clock. */
function week(sql, sinceHour, offset, id = null) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const { hour, n } of all(sql, 'SELECT hour, SUM(seconds) AS n FROM screen_time WHERE hour >= ?1 AND (?2 IS NULL OR user_id = ?2) GROUP BY hour', sinceHour, id)) {
    const local = Math.floor(hour + offset / 60);
    grid[(Math.floor(local / 24) + 3) % 7][local % 24] += n; // 1 January 1970 was a Thursday
  }
  return grid;
}

/** How many different players have used each thing. */
function using(sql, since) {
  const count = (query, ...args) => one(sql, query, ...args).n;
  const played = (kind) => count('SELECT COUNT(DISTINCT s.user_id) AS n FROM seats s JOIN games g ON g.code = s.code WHERE g.kind = ? AND g.started_at >= ?', kind, since);
  return {
    players: count('SELECT COUNT(*) AS n FROM users'), private: played('private'), random: played('random'), computer: played('computer'),
    favourites: count('SELECT COUNT(DISTINCT user_id) AS n FROM favourites'), avatar: count('SELECT COUNT(*) AS n FROM users WHERE avatar IS NOT NULL'),
    alerts: count('SELECT COUNT(DISTINCT user_id) AS n FROM push'),
  };
}

/** What players chose to say about themselves, as totals only. Nothing but the number of answers until there are enough. */
function answers(sql, column, choices) {
  const rows = all(sql, `SELECT ${column} AS name, COUNT(*) AS n FROM about WHERE ${column} IS NOT NULL GROUP BY 1`);
  const answered = rows.reduce((sum, r) => sum + r.n, 0);
  const counts = new Map(rows.map((r) => [r.name, r.n]));
  return { answered, list: answered < FEWEST_ANSWERS ? null : Object.keys(choices).map((name) => ({ name, n: counts.get(name) ?? 0 })) };
}

/** One player's habits over the last 30 days. What they said about themselves is left out on purpose. */
export function habits(sql, id, { now, offset }) {
  const since = startOfDay(now, offset) - 29 * DAY;
  const sinceHour = Math.ceil(since / HOUR);
  return {
    visits: visits(sql, since, id), week: week(sql, sinceHour, offset, id),
    pages: all(sql, 'SELECT page AS name, SUM(seconds) AS n FROM page_time WHERE user_id = ? AND hour >= ? GROUP BY 1 ORDER BY n DESC', id, sinceHour),
    cameFrom: one(sql, 'SELECT came_from AS name FROM about WHERE user_id = ?', id)?.name ?? null,
  };
}
