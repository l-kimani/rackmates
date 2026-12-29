// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Signing in with Google: where to send someone, and asking Google who came back. Nothing here touches the database.
// https://developers.google.com/identity/openid-connect/openid-connect
import { digest, newToken } from './auth.js';

const COOKIE = 'rackmates_google';
export const TRIP_MS = 15 * 60_000;

export const isSetUp = (env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

/** Where Google sends people back to. It has to be listed, letter for letter, in the Google project. */
const returnTo = (origin) => `${origin}/api/google/return`;

/** Secrets for one trip, kept here while the player is away. */
export const newTrip = () => ({ nonce: newToken(), verifier: newToken() });

/** The page at Google to open. `state` comes back with the player, and has to match the cookie in their browser. */
export async function address(env, origin, state, { nonce, verifier }) {
  const challenge = btoa(String.fromCharCode(...(await digest(verifier)).match(/../g).map((b) => parseInt(b, 16))))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: returnTo(origin), response_type: 'code', scope: 'openid email', state, nonce,
    code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  })}`;
}

/** Swap the code Google sent back for the id of the person's Google account. Throws if anything is wrong. */
export async function whoCameBack(env, origin, code, { nonce, verifier }, now, tokenAddress = 'https://oauth2.googleapis.com/token') {
  const response = await fetch(tokenAddress, {
    method: 'POST',
    body: new URLSearchParams({
      code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: returnTo(origin),
      grant_type: 'authorization_code', code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Google refused the code: ${response.status} ${(await response.text()).slice(0, 200)}`);
  return accountIn((await response.json()).id_token, env.GOOGLE_CLIENT_ID, nonce, now);
}

/** Checks everything but the signature, which isn't needed: the token came straight from Google over HTTPS, not through the browser. */
export function accountIn(idToken, clientId, nonce, now) {
  const claims = JSON.parse(atob(idToken.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
  const fine = ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) && claims.aud === clientId
    && claims.nonce === nonce && claims.exp * 1000 > now && typeof claims.sub === 'string' && /^[\x21-\x7e]{1,255}$/.test(claims.sub);
  if (!fine) throw new Error('Google sent a token that is not for this sign-in');
  return claims.sub;
}

export function codeFrom(request) {
  return (request.headers.get('Cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})(?:;|$)`))?.[1] ?? null;
}

/** Ties a trip to one browser, so nobody can be tricked into finishing someone else's. A null code clears it. */
export function tripCookie(request, code) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${code ?? ''}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${code ? TRIP_MS / 1000 : 0}${secure}`;
}
