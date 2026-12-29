// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Codes that work once and for a short time: links in emails, and trips to Google and back. Only a digest is saved, so a copy
// of the database can't be used to reset anyone's password.
import { digest, newToken } from './auth.js';

const PATTERN = /^[0-9a-f]{64}$/;

/** Make a code. `kind` says what it is for, and it works for nothing else. */
export async function give(sql, kind, { userId = null, data = null, ms }, now) {
  forget(sql, now);
  const code = newToken();
  sql.exec('INSERT INTO tickets (digest, kind, user_id, data, expires_at) VALUES (?, ?, ?, ?, ?)', await digest(code), kind, userId, JSON.stringify(data), now + ms);
  return code;
}

/** What a code is for, without using it up. Null if it is unknown, used, too old or of another kind. */
export async function look(sql, kind, code, now) {
  if (!PATTERN.test(code)) return null;
  return read(sql.exec('SELECT * FROM tickets WHERE digest = ? AND kind = ? AND expires_at > ?', await digest(code), kind, now));
}

/** Use up a code. Of two requests at the same moment, only one gets it. */
export async function take(sql, kind, code, now) {
  if (!PATTERN.test(code)) return null;
  return read(sql.exec('DELETE FROM tickets WHERE digest = ? AND kind = ? AND expires_at > ? RETURNING *', await digest(code), kind, now));
}

export function forget(sql, now) { sql.exec('DELETE FROM tickets WHERE expires_at <= ?', now); }

function read(result) {
  const row = result.toArray()[0];
  return row ? { userId: row.user_id, data: JSON.parse(row.data) } : null;
}
