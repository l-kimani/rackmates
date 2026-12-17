// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// How a player found Rackmates, and what they choose to say about themselves. Only the player ever sees their own answers:
// the admin pages get totals, from src/insights.js.
import { AGES, GENDERS } from '../public/shared/options.js';
import { Problem } from './problem.js';

const one = (sql, query, ...args) => sql.exec(query, ...args).toArray()[0] ?? null;

/** `from` is sent by the browser at sign-up: "invite", or the name of the site that had the link. Never a whole address. */
export function cameFrom(sql, userId, from, host) {
  const site = typeof from === 'string' ? from.toLowerCase().replace(/^www\./, '') : '';
  const known = site === 'invite' || (/^(?=.{4,60}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site) && site !== host) ? site : 'direct';
  sql.exec('INSERT OR IGNORE INTO about (user_id, came_from) VALUES (?, ?)', userId, known);
}

export function read(sql, userId) {
  const { age = null, gender = null } = one(sql, 'SELECT age, gender FROM about WHERE user_id = ?', userId) ?? {};
  return { age, gender };
}

/** Save the answers, where null means "rather not say" and removes an earlier one. Either way we don't ask again. */
export function save(sql, userId, { age = null, gender = null }, now) {
  const fits = (value, choices) => value === null || (typeof value === 'string' && Object.hasOwn(choices, value));
  if (!fits(age, AGES) || !fits(gender, GENDERS)) throw new Problem('Pick one of the answers, or leave it blank.');
  sql.exec(
    `INSERT INTO about (user_id, age, gender, asked_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET age = excluded.age, gender = excluded.gender, asked_at = excluded.asked_at`, userId, age, gender, now);
  return { age, gender };
}

/** Ask once, and only after someone has finished a game. */
export const shouldAsk = (sql, userId) => !one(sql, 'SELECT 1 AS yes FROM about WHERE user_id = ? AND asked_at IS NOT NULL', userId)
  && !!one(sql, 'SELECT 1 AS yes FROM seats s JOIN games g ON g.code = s.code WHERE s.user_id = ? AND g.finished_at IS NOT NULL LIMIT 1', userId);
