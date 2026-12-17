// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Brings players from the old address to the new one without asking them to sign in again. A browser keeps its sign-in to
// one address, so the old address gives out a code that the new one swaps for a sign-in there. The docs say how to remove this.
import { MOVED } from '../public/shared/options.js';
import { digest, newToken } from './auth.js';

const CODE_MS = 30_000;
const waiting = new Map(); // digest of a code -> { userId, until }. Losing these only means signing in by hand

/** The page to open on the new address. Anything that isn't one of our own pages becomes the home page. */
export function pageOf(to, home = MOVED.to) {
  try {
    const url = new URL(to, home);
    if (url.origin === home && !url.pathname.startsWith('/api/')) return url.href;
  } catch { /* not an address */ }
  return `${home}/`;
}

/** Where to send someone who opened the old address. `userId` is null if they aren't signed in. */
export async function leave(to, userId, now) {
  const page = pageOf(to);
  for (const [key, { until }] of waiting) if (until <= now) waiting.delete(key);
  if (!userId) return page;
  const code = newToken();
  waiting.set(await digest(code), { userId, until: now + CODE_MS });
  return `${MOVED.to}/api/arrive?${new URLSearchParams({ code, to: page.slice(MOVED.to.length) })}`;
}

/** Use up a code. Gives the player's id, or null if the code is unknown, used or too old. */
export async function arrive(code, now) {
  const key = await digest(`${code}`);
  const found = waiting.get(key);
  waiting.delete(key);
  return found && found.until > now ? found.userId : null;
}

export const goTo = (address, headers = {}) => new Response(null, { status: 302, headers: { Location: address, 'Cache-Control': 'no-store', ...headers } });
