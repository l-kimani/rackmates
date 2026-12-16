// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Usernames, passwords and staying signed in. Nothing here touches the database: the Hub does that.
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';

const COOKIE = 'rackmates_session';
export const SESSION_MS = 90 * 24 * 60 * 60 * 1000;

// 100,000 is the most PBKDF2 rounds Cloudflare Workers allow. Stored per user so it can be changed later.
const ROUNDS = 100_000;

const RESERVED = new Set(['admin', 'administrator', 'rackmates', 'moderator', 'support', 'system', 'official', 'you', 'computer']);
const rude = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });

/** What is wrong with a new username, in words for the player, or null if it is fine. */
export function checkUsername(name) {
  if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{2,15}$/.test(name)) {
    return 'Usernames are 3 to 16 letters, numbers or underscores, starting with a letter.';
  }
  if (RESERVED.has(name.toLowerCase())) return 'That username is reserved. Try another.';
  // Look at it as typed, with separators squeezed out, and with them as spaces.
  const readings = [name, name.replace(/_/g, ''), name.replace(/[_0-9]+/g, ' ')];
  return readings.some((r) => rude.hasMatch(r)) ? 'Please pick a different username. That one could offend people.' : null;
}

/** What is wrong with a new password, or null if it is fine. */
export function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 8) return 'Use a password of at least 8 characters.';
  return password.length > 200 ? 'That password is too long.' : null;
}

/** The form a password is saved in: rounds$salt$hash. */
export async function hashPassword(password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `${ROUNDS}$${salt}$${await derive(password, salt, ROUNDS)}`;
}

/** Compares every character even after a mismatch, so the time taken gives nothing away. */
export async function passwordMatches(password, stored) {
  const [rounds, salt, expected] = stored.split('$');
  const actual = await derive(password, salt, Number(rounds));
  let diff = actual.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/** What goes in the player's cookie. Only its digest is saved, so a copy of the database can't be used to sign in. */
export const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

export async function digest(text) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

export function tokenFrom(request) {
  const match = (request.headers.get('Cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})(?:;|$)`));
  return match ? match[1] : null;
}

/** The header that keeps a browser signed in. A null token signs it out. */
export function sessionCookie(request, token) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  const age = token ? SESSION_MS / 1000 : 0;
  return `${COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
}

async function derive(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new TextEncoder().encode(saltHex);
  return hex(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)));
}

function hex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
