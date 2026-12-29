// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Changes to the Hub's database, applied once each and in order. Never edit one that has been deployed: add another.
import { award } from './badges.js';
import { START_RATING, newRatings } from './rating.js';

export const MIGRATIONS = [
  // 1. The original tables
  (sql) => sql.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      games INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      ties INTEGER NOT NULL DEFAULT 0,
      best_game INTEGER NOT NULL DEFAULT 0,
      best_word TEXT,
      best_word_score INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS favourites (
      user_id INTEGER NOT NULL, favourite_id INTEGER NOT NULL, PRIMARY KEY (user_id, favourite_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS favourites_back ON favourites (favourite_id);
    CREATE TABLE IF NOT EXISTS games (
      code TEXT PRIMARY KEY, kind TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, counted INTEGER
    );
    CREATE TABLE IF NOT EXISTS seats (
      user_id INTEGER NOT NULL, code TEXT NOT NULL, score INTEGER, outcome TEXT, PRIMARY KEY (user_id, code)
    );
    CREATE INDEX IF NOT EXISTS seats_by_game ON seats (code);
    CREATE TABLE IF NOT EXISTS throttle (key TEXT PRIMARY KEY, count INTEGER NOT NULL, resets_at INTEGER NOT NULL);
  `),

  // 2. Ratings, worked out from every counted game already played
  (sql) => {
    sql.exec(`
      ALTER TABLE users ADD COLUMN rating INTEGER NOT NULL DEFAULT ${START_RATING};
      ALTER TABLE seats ADD COLUMN rating INTEGER;
      ALTER TABLE seats ADD COLUMN rating_change INTEGER;
      DROP INDEX IF EXISTS users_rank;
      CREATE INDEX users_rating ON users (rating DESC, wins DESC, id);
    `);
    const known = new Map();
    for (const { code } of sql.exec('SELECT code FROM games WHERE counted = 1 ORDER BY finished_at, code').toArray()) {
      const seats = sql.exec('SELECT user_id, score, outcome FROM seats WHERE code = ?', code).toArray();
      if (seats.length < 2) continue;
      for (const s of seats) if (!known.has(s.user_id)) known.set(s.user_id, { rating: START_RATING, games: 0 });
      const rank = (s) => (s.outcome === 'loss' ? s.score : Infinity);
      const before = seats.map((s) => ({
        ...known.get(s.user_id), place: 1 + seats.filter((o) => rank(o) > rank(s)).length,
      }));
      newRatings(before).forEach((rating, k) => {
        const id = seats[k].user_id;
        known.set(id, { rating, games: before[k].games + 1 });
        sql.exec('UPDATE seats SET rating = ?, rating_change = ? WHERE user_id = ? AND code = ?', rating, rating - before[k].rating, id, code);
      });
    }
    for (const [id, { rating }] of known) sql.exec('UPDATE users SET rating = ? WHERE id = ?', rating, id);
  },

  // 3. Remove the two accounts made to test the first live deploy, found by the one game they played
  (sql) => {
    const code = 'PH7ZN6';
    const testers = sql.exec(
      `SELECT u.id FROM seats s JOIN users u ON u.id = s.user_id
       WHERE s.code = ? AND (u.name GLOB 'TestA_????' OR u.name GLOB 'TestB_????')`, code,
    ).toArray();
    if (testers.length !== 2) return;
    for (const { id } of testers) {
      sql.exec('DELETE FROM sessions WHERE user_id = ?', id);
      sql.exec('DELETE FROM favourites WHERE user_id = ? OR favourite_id = ?', id, id);
      sql.exec('DELETE FROM seats WHERE user_id = ?', id);
      sql.exec('DELETE FROM users WHERE id = ?', id);
    }
    sql.exec('DELETE FROM games WHERE code = ?', code);
  },

  // 4. Clocks, computer players, finishing places, blocking and turn notifications
  (sql) => {
    sql.exec(`
      ALTER TABLE games ADD COLUMN pace TEXT NOT NULL DEFAULT 'turn';
      ALTER TABLE games ADD COLUMN computers TEXT;
      ALTER TABLE games ADD COLUMN turn_user INTEGER;
      ALTER TABLE games ADD COLUMN deadline INTEGER;
      CREATE INDEX games_finished ON games (finished_at);
      ALTER TABLE seats ADD COLUMN place INTEGER;
      CREATE TABLE blocks (user_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, PRIMARY KEY (user_id, blocked_id)) WITHOUT ROWID;
      CREATE INDEX blocks_back ON blocks (blocked_id);
      CREATE TABLE push (endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL, site TEXT NOT NULL);
      CREATE INDEX push_by_user ON push (user_id);
      UPDATE seats SET place = CASE WHEN outcome != 'loss' THEN 1 ELSE 1 + (
        SELECT COUNT(*) FROM seats o WHERE o.code = seats.code AND (o.outcome != 'loss' OR o.score > seats.score)
      ) END WHERE outcome IS NOT NULL;
    `);
  },

  // 5. Avatars, and badges for every rated game already played
  (sql) => {
    sql.exec(`
      ALTER TABLE users ADD COLUMN avatar TEXT;
      CREATE TABLE badges (
        user_id INTEGER NOT NULL, badge TEXT NOT NULL, code TEXT NOT NULL, earned_at INTEGER NOT NULL, PRIMARY KEY (user_id, badge)
      ) WITHOUT ROWID;
      CREATE INDEX badges_by_game ON badges (code);
    `);
    const seats = sql.exec(
      'SELECT s.user_id, s.code FROM seats s JOIN games g ON g.code = s.code JOIN users u ON u.id = s.user_id WHERE g.counted = 1 ORDER BY g.finished_at',
    ).toArray();
    for (const { user_id: id, code } of seats) award(sql, id, code);
  },

  // 6. Devices, sign-ins and visits, for the admin pages
  (sql) => sql.exec(`
    CREATE TABLE devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL,
      first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
      ip TEXT, country TEXT, region TEXT, city TEXT, timezone TEXT, network TEXT, language TEXT,
      browser TEXT, version TEXT, system TEXT, kind TEXT
    );
    CREATE INDEX devices_by_user ON devices (user_id, last_at);
    CREATE TABLE activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT NOT NULL, user_id INTEGER NOT NULL, device_id INTEGER,
      at INTEGER NOT NULL, until INTEGER NOT NULL, ip TEXT, country TEXT, region TEXT, city TEXT
    );
    CREATE INDEX activity_by_user ON activity (user_id, at);
    CREATE INDEX activity_by_device ON activity (device_id);
    CREATE INDEX activity_by_time ON activity (at);
  `),

  // 7. Screen time, by the hour so that it can be added up into days in any time zone
  (sql) => sql.exec(`
    CREATE TABLE screen_time (
      user_id INTEGER NOT NULL, hour INTEGER NOT NULL, seconds INTEGER NOT NULL, playing INTEGER NOT NULL, PRIMARY KEY (user_id, hour)
    ) WITHOUT ROWID;
    CREATE INDEX screen_time_by_hour ON screen_time (hour);
  `),

  // 8. Signing in to the admin pages with a passkey
  (sql) => sql.exec(`
    CREATE TABLE admin_passkeys (
      id TEXT PRIMARY KEY, host TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL,
      label TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL
    );
    CREATE TABLE admin_sessions (
      token TEXT PRIMARY KEY, passkey TEXT NOT NULL, started_at INTEGER NOT NULL, seen_at INTEGER NOT NULL,
      ip TEXT, country TEXT, region TEXT, city TEXT, browser TEXT, system TEXT, kind TEXT
    );
    CREATE TABLE admin_challenges (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE admin_codes (digest TEXT PRIMARY KEY, used_at INTEGER NOT NULL);
    CREATE TABLE admin_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT NOT NULL, passkey TEXT, at INTEGER NOT NULL,
      ip TEXT, country TEXT, region TEXT, city TEXT, browser TEXT, system TEXT, kind TEXT
    );
    CREATE INDEX admin_log_by_time ON admin_log (at);
  `),

  // 9. Time on each page, how players found the site, and what they choose to say about themselves
  (sql) => sql.exec(`
    CREATE TABLE page_time (
      user_id INTEGER NOT NULL, hour INTEGER NOT NULL, page TEXT NOT NULL, seconds INTEGER NOT NULL, PRIMARY KEY (user_id, hour, page)
    ) WITHOUT ROWID;
    CREATE INDEX page_time_by_hour ON page_time (hour);
    CREATE TABLE about (user_id INTEGER PRIMARY KEY, came_from TEXT, age TEXT, gender TEXT, asked_at INTEGER);
  `),

  // 10. Players are no longer asked their age group and gender, so any answers go too
  (sql) => sql.exec('ALTER TABLE about DROP COLUMN age; ALTER TABLE about DROP COLUMN gender; ALTER TABLE about DROP COLUMN asked_at;'),

  // 11. Google sign-in, an email address for resetting a password, and when each browser last proved who it is
  (sql) => sql.exec(`
    ALTER TABLE sessions ADD COLUMN proved_at INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE ways_in (user_id INTEGER PRIMARY KEY, google TEXT UNIQUE, email TEXT);
    CREATE INDEX ways_in_by_email ON ways_in (email);
    CREATE TABLE tickets (digest TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER, data TEXT, expires_at INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX tickets_by_user ON tickets (user_id);
  `),
];

/** Bring a database up to date and return its new version. */
export function migrate(sql, version) {
  for (const step of MIGRATIONS.slice(version)) step(sql);
  return MIGRATIONS.length;
}
