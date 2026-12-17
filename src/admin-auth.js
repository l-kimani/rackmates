// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Who may open the admin pages. Admins are not players: there is no name or password, only passkeys.
// A passkey is added with a one-time code from the private ADMIN_SETUP_CODE setting, so whoever controls the Cloudflare
// account decides who gets in. Everything that happens here is written to admin_log.
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { KEEP_ACTIVITY_DAYS } from '../public/shared/options.js';
import { digest, newToken } from './auth.js';
import { Problem } from './problem.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const IDLE_MS = 30 * MINUTE;
export const LONGEST_MS = 12 * HOUR;
const CHALLENGE_MS = 5 * MINUTE;
const SHORTEST_CODE = 20;
const MOST_FAILURES_LOGGED = 100; // an hour, so that nobody can fill the database
const COOKIE = 'rackmates_admin';
const ACCOUNT = new TextEncoder().encode('rackmates-admin');
const PLACE = ['ip', 'country', 'region', 'city', 'browser', 'system', 'kind'];

const all = (sql, query, ...args) => sql.exec(query, ...args).toArray();
const one = (sql, query, ...args) => all(sql, query, ...args)[0] ?? null;
const placeOf = (visitor) => PLACE.map((key) => visitor[key] ?? null);

// ---------------------------------------------------------------- the cookie

export function adminTokenFrom(request) {
  const match = (request.headers.get('Cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})(?:;|$)`));
  return match ? match[1] : null;
}

/** Sent only to the admin API, never by other sites, and gone when the browser closes. A null token removes it. */
export function adminCookie(request, token) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token ?? ''}; Path=/api/admin; HttpOnly; SameSite=Strict${token ? '' : '; Max-Age=0'}${secure}`;
}

// ---------------------------------------------------------------- the log

/** Add to the admin log: `setup`, `signin`, `signin-failed`, `setup-failed`, `signout`, `signout-all` or `removed`. */
export function note(sql, what, passkey, visitor, now) {
  if (what.endsWith('-failed')) {
    const { n } = one(sql, "SELECT COUNT(*) AS n FROM admin_log WHERE at > ? AND what LIKE '%-failed'", now - HOUR);
    if (n >= MOST_FAILURES_LOGGED) return;
  }
  sql.exec(`INSERT INTO admin_log (what, passkey, at, ${PLACE.join(', ')}) VALUES (?, ?, ?, ${PLACE.map(() => '?').join(', ')})`,
    what, passkey, now, ...placeOf(visitor));
}

/** Delete what has expired or is too old to keep. Returns whether there is still something to delete one day. */
export function forget(sql, now) {
  sql.exec('DELETE FROM admin_challenges WHERE expires_at <= ?', now);
  sql.exec('DELETE FROM admin_sessions WHERE seen_at <= ? OR started_at <= ?', now - IDLE_MS, now - LONGEST_MS);
  sql.exec('DELETE FROM admin_log WHERE at < ?', now - KEEP_ACTIVITY_DAYS * 24 * HOUR);
  return !!one(sql, 'SELECT 1 AS yes FROM admin_log UNION ALL SELECT 1 FROM admin_sessions UNION ALL SELECT 1 FROM admin_challenges LIMIT 1');
}

// ---------------------------------------------------------------- challenges: random values a passkey has to sign, once each

function remember(sql, challenge, purpose, now) {
  sql.exec('DELETE FROM admin_challenges WHERE expires_at <= ?', now);
  sql.exec('INSERT INTO admin_challenges VALUES (?, ?, ?)', challenge, purpose, now + CHALLENGE_MS);
}

/** Use up a challenge. False if we never gave it out for this, or it is too old or already used. */
const take = (sql, challenge, purpose, now) => typeof challenge === 'string'
  && !!one(sql, 'DELETE FROM admin_challenges WHERE challenge = ? AND purpose = ? AND expires_at > ? RETURNING challenge', challenge, purpose, now);

// ---------------------------------------------------------------- adding a passkey

/** The digest of the setup code if `code` is right and unused. Otherwise it is logged and refused, without saying which. */
async function checkCode(sql, setting, code, visitor, now) {
  const expected = (setting ?? '').trim();
  const given = typeof code === 'string' && code.length <= 200 ? code.trim() : '';
  // Comparing digests gives nothing away about how close a guess was
  const [right, guess] = await Promise.all([digest(`setup|${expected}`), digest(`setup|${given}`)]);
  if (expected.length >= SHORTEST_CODE && right === guess && !one(sql, 'SELECT digest FROM admin_codes WHERE digest = ?', right)) return right;
  note(sql, 'setup-failed', null, visitor, now);
  throw new Problem('That setup code is wrong, or has already been used.', 401);
}

export async function setupOptions(sql, { setting, code, host, visitor, now }) {
  await checkCode(sql, setting, code, visitor, now);
  const options = await generateRegistrationOptions({
    rpName: 'Rackmates', rpID: host, userName: 'admin', userDisplayName: 'Rackmates admin', userID: ACCOUNT, attestationType: 'none',
    excludeCredentials: all(sql, 'SELECT id, transports FROM admin_passkeys WHERE host = ?', host).map(described),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  remember(sql, options.challenge, 'setup', now);
  return options;
}

/** Save the new passkey, use up the code, and sign in. Returns the token for the cookie. */
export async function setup(sql, { setting, code, response, host, origin, visitor, now }) {
  const used = await checkCode(sql, setting, code, visitor, now);
  const result = await checked(() => verifyRegistrationResponse({
    response, expectedChallenge: (c) => take(sql, c, 'setup', now), expectedOrigin: origin, expectedRPID: host, requireUserVerification: true,
  }));
  if (!result) {
    note(sql, 'setup-failed', null, visitor, now);
    throw new Problem('That passkey could not be added. Please try again.', 401);
  }
  // Two people could get this far with the same code, so only the first to save it goes on
  if (!one(sql, 'INSERT OR IGNORE INTO admin_codes VALUES (?, ?) RETURNING digest', used, now)) throw new Problem('That setup code has already been used.', 401);
  const { id, publicKey, counter, transports } = result.registrationInfo.credential;
  const label = [visitor.browser, visitor.system && `on ${visitor.system}`].filter(Boolean).join(' ') || 'Unknown device';
  sql.exec('INSERT INTO admin_passkeys VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, host, toText(publicKey), counter, JSON.stringify(transports ?? []), label, now, now);
  note(sql, 'setup', label, visitor, now);
  return openSession(sql, id, visitor, now);
}

// ---------------------------------------------------------------- signing in

export async function signInOptions(sql, { host, now }) {
  // Which passkeys exist is not given away: the browser offers the ones it has
  const options = await generateAuthenticationOptions({ rpID: host, userVerification: 'required' });
  remember(sql, options.challenge, 'signin', now);
  return options;
}

/** Check a passkey's answer and sign in. Returns the token for the cookie. */
export async function signIn(sql, { response, host, origin, visitor, now }) {
  const passkey = typeof response?.id === 'string' ? one(sql, 'SELECT * FROM admin_passkeys WHERE id = ? AND host = ?', response.id, host) : null;
  const result = passkey && await checked(() => verifyAuthenticationResponse({
    response, expectedChallenge: (c) => take(sql, c, 'signin', now), expectedOrigin: origin, expectedRPID: host, requireUserVerification: true,
    credential: { id: passkey.id, publicKey: fromText(passkey.public_key), counter: passkey.counter },
  }));
  // It could have been removed while its answer was being checked
  if (!result || !one(sql, 'UPDATE admin_passkeys SET counter = ?, used_at = ? WHERE id = ? RETURNING id', result.authenticationInfo.newCounter, now, passkey.id)) {
    note(sql, 'signin-failed', passkey?.label ?? null, visitor, now);
    throw new Problem('That passkey was not accepted. Please try again.', 401);
  }
  note(sql, 'signin', passkey.label, visitor, now);
  return openSession(sql, passkey.id, visitor, now);
}

async function openSession(sql, passkey, visitor, now) {
  const token = newToken();
  sql.exec(`INSERT INTO admin_sessions (token, passkey, started_at, seen_at, ${PLACE.join(', ')}) VALUES (?, ?, ?, ?, ${PLACE.map(() => '?').join(', ')})`,
    await digest(token), passkey, now, now, ...placeOf(visitor));
  return token;
}

/** The sign-in for a cookie's token, or null. Using it keeps it going, until it has been idle or open for too long. */
export async function whoIsAdmin(sql, token, host, now) {
  if (!token) return null;
  const session = one(sql,
    `SELECT s.token, s.passkey, s.started_at, s.seen_at, p.label FROM admin_sessions s JOIN admin_passkeys p ON p.id = s.passkey
     WHERE s.token = ? AND p.host = ? AND s.seen_at > ? AND s.started_at > ?`, await digest(token), host, now - IDLE_MS, now - LONGEST_MS);
  if (session && now - session.seen_at >= MINUTE) sql.exec('UPDATE admin_sessions SET seen_at = ? WHERE token = ?', now, session.token);
  return session;
}

// ---------------------------------------------------------------- once signed in

/** Passkeys, sign-ins that are still open, and the latest from the log. Never includes tokens or keys. */
export function security(sql, session, now) {
  return {
    passkeys: all(sql, 'SELECT id, host, label, created_at AS at, used_at AS usedAt FROM admin_passkeys ORDER BY created_at').map((p) => ({ ...p, yours: p.id === session.passkey })),
    sessions: all(sql, `SELECT token, started_at AS at, seen_at AS seenAt, ${PLACE.join(', ')} FROM admin_sessions WHERE seen_at > ? AND started_at > ? ORDER BY seen_at DESC`,
      now - IDLE_MS, now - LONGEST_MS).map(({ token, ...s }) => ({ ...s, yours: token === session.token })),
    log: all(sql, `SELECT what, passkey, at, ${PLACE.join(', ')} FROM admin_log ORDER BY at DESC, id DESC LIMIT 30`),
  };
}

export function signOut(sql, session, visitor, now) {
  sql.exec('DELETE FROM admin_sessions WHERE token = ?', session.token);
  note(sql, 'signout', session.label, visitor, now);
}

export function signOutAll(sql, session, visitor, now) {
  sql.exec('DELETE FROM admin_sessions');
  note(sql, 'signout-all', session.label, visitor, now);
}

/** Remove a passkey and end its sign-ins. Not your own, so that you can't lock yourself out by mistake. */
export function removePasskey(sql, session, id, visitor, now) {
  if (id === session.passkey) throw new Problem('You’re signed in with that passkey. Sign in with another one to remove it.');
  const gone = typeof id === 'string' && one(sql, 'DELETE FROM admin_passkeys WHERE id = ? RETURNING label', id);
  if (!gone) throw new Problem('That passkey has already been removed.', 404);
  sql.exec('DELETE FROM admin_sessions WHERE passkey = ?', id);
  note(sql, 'removed', gone.label, visitor, now);
}

// ---------------------------------------------------------------- helpers

/** The library throws when anything is wrong with an answer. What exactly is only of interest in our own logs. */
async function checked(verify) {
  try {
    const result = await verify();
    return result.verified ? result : null;
  } catch (error) {
    console.warn('passkey refused:', error.message);
    return null;
  }
}

const described = ({ id, transports }) => ({ id, transports: JSON.parse(transports) });
const toText = (bytes) => btoa(String.fromCharCode(...bytes));
const fromText = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
