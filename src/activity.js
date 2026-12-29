// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Keeps track of players' devices, sign-ins, visits and screen time, for the admin pages in src/admin.js.
// This includes addresses, so it is deleted after KEEP_ACTIVITY_DAYS. Change the privacy page if you record anything new.
import { KEEP_ACTIVITY_DAYS, PAGES } from '../public/shared/options.js';

const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const LONGEST_REPORT = 120; // seconds, as in public/js/screen-time.js
const SAME_VISIT_MS = 30 * MINUTE; // coming back sooner than this carries on the same visit
const DETAILS = ['ip', 'country', 'region', 'city', 'timezone', 'network', 'language', 'browser', 'version', 'system', 'kind'];

const one = (sql, query, ...args) => sql.exec(query, ...args).toArray()[0] ?? null;

/**
 * Note that a signed-in browser is here, and return its device id. A device is one browser signed in to one account.
 * `session` is the saved digest of its cookie. Busy browsers are written down once a minute at most.
 */
export function seen(sql, session, userId, visitor, now) {
  const values = DETAILS.map((key) => visitor[key] ?? null);
  const update = (id) => sql.exec(
    `UPDATE devices SET session = ?, last_at = ?, ${DETAILS.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`, session, now, ...values, id,
  );
  const known = one(sql, 'SELECT id, ip, last_at FROM devices WHERE session = ?', session);
  if (known) {
    if (now - known.last_at >= MINUTE || known.ip !== (visitor.ip ?? null)) update(known.id);
    return known.id;
  }
  // Signing out and in again on the same browser is still the same device
  const before = one(sql,
    `SELECT id FROM devices d WHERE user_id = ? AND ip IS ? AND browser IS ? AND system IS ? AND kind IS ?
       AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.token = d.session) ORDER BY last_at DESC LIMIT 1`,
    userId, visitor.ip ?? null, visitor.browser ?? null, visitor.system ?? null, visitor.kind ?? null);
  if (before) { update(before.id); return before.id; }
  return one(sql,
    `INSERT INTO devices (session, user_id, first_at, last_at, ${DETAILS.join(', ')}) VALUES (?, ?, ?, ?, ${DETAILS.map(() => '?').join(', ')}) RETURNING id`,
    session, userId, now, now, ...values).id;
}

/** Add to a player's activity: `signup`, `signin`, `signin-failed`, `signout`, `visit`, or a change to how they get in: see src/accounts.js. */
export function note(sql, what, userId, deviceId, visitor, now) {
  sql.exec(
    'INSERT INTO activity (what, user_id, device_id, at, until, ip, country, region, city) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    what, userId, deviceId, now, now, visitor.ip ?? null, visitor.country ?? null, visitor.region ?? null, visitor.city ?? null,
  );
}

/** A device opened the site. Carries on its last visit if that was moments ago and from the same address. */
export function arrive(sql, deviceId, userId, visitor, now) {
  const last = one(sql, "SELECT id, until, ip FROM activity WHERE device_id = ? AND what = 'visit' ORDER BY id DESC LIMIT 1", deviceId);
  if (last && now - last.until < SAME_VISIT_MS && last.ip === (visitor.ip ?? null)) sql.exec('UPDATE activity SET until = ? WHERE id = ?', now, last.id);
  else note(sql, 'visit', userId, deviceId, visitor, now);
}

/** A device is still here, or has just left: either way its visit lasted at least until now. */
export function stay(sql, deviceId, now) {
  sql.exec('UPDATE devices SET last_at = ? WHERE id = ?', now, deviceId);
  sql.exec(
    "UPDATE activity SET until = ? WHERE id = (SELECT id FROM activity WHERE device_id = ? AND what = 'visit' ORDER BY id DESC LIMIT 1)", now, deviceId,
  );
}

/**
 * Add a browser's report of how long it was looked at, and how much of that was on a game's screen. The browser could say
 * anything, so it never counts for more than the time since its last report (`since`, or null for the first).
 */
export function watched(sql, userId, { seconds, playing, pages }, since, now) {
  const most = since === null ? LONGEST_REPORT : Math.min(LONGEST_REPORT, Math.ceil((now - since) / 1000));
  if (!Number.isInteger(seconds) || !Number.isInteger(playing) || seconds < 1 || playing < 0 || most < 1) return;
  const time = Math.min(seconds, most);
  sql.exec(
    `INSERT INTO screen_time VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, hour) DO UPDATE SET seconds = MIN(3600, seconds + excluded.seconds), playing = MIN(3600, playing + excluded.playing)`,
    userId, Math.floor(now / HOUR), time, Math.min(playing, time),
  );
  let left = time;
  for (const page of Object.keys(PAGES)) {
    const n = pages && Object.hasOwn(pages, page) && Number.isInteger(pages[page]) ? Math.min(left, pages[page]) : 0;
    if (n < 1) continue;
    left -= n;
    sql.exec('INSERT INTO page_time VALUES (?, ?, ?, ?) ON CONFLICT (user_id, hour, page) DO UPDATE SET seconds = MIN(3600, seconds + excluded.seconds)',
      userId, Math.floor(now / HOUR), page, n);
  }
}

/** Delete everything older than we said we would keep it. Returns whether there is still something to delete one day. */
export function forget(sql, now) {
  const cutoff = now - KEEP_ACTIVITY_DAYS * 24 * 60 * MINUTE;
  sql.exec('DELETE FROM activity WHERE until < ?', cutoff);
  sql.exec('DELETE FROM devices WHERE last_at < ?', cutoff);
  for (const table of ['screen_time', 'page_time']) sql.exec(`DELETE FROM ${table} WHERE hour < ?`, Math.floor(cutoff / HOUR));
  return !!one(sql, 'SELECT 1 AS yes FROM activity UNION ALL SELECT 1 FROM devices UNION ALL SELECT 1 FROM screen_time LIMIT 1');
}
