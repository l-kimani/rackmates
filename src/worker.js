// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Front door: checks where a request came from, then hands it to the Hub (accounts, matching,
// leaderboard) or to the Room that owns one game. Static files are served before this runs.
import { tokenFrom } from './auth.js';
import { networkOf, setVisitor, visitorOf } from './visitor.js';

export { Hub } from './hub.js';
export { Room } from './room.js';

// No I, O, 0 or 1, which are easy to mix up when read out
export const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;

// Files in public/ get theirs from public/_headers, which doesn't cover anything answered here.
const HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store', // answers can be about one player, so nothing should keep a copy
};

export default {
  async fetch(request, env) {
    const response = await answer(request, env);
    if (response.webSocket) return response;
    const safe = new Response(response.body, response);
    for (const [name, value] of Object.entries(HEADERS)) safe.headers.set(name, value);
    return safe;
  },
};

async function answer(request, env) {
  const url = new URL(request.url);
  const hub = env.HUB.get(env.HUB.idFromName('hub'));
  const isSocket = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';

  // Browsers always send Origin on sockets and cross-site posts, so this stops other sites acting as you.
  const origin = request.headers.get('Origin');
  if ((isSocket || request.method !== 'GET') && (!origin || hostOf(origin) !== url.host)) {
    return Response.json({ error: 'That request came from another site.' }, { status: 403 });
  }

  // Turned away here, a flood never reaches the Hub, which everyone shares.
  if (await tooMany(env.REQUESTS, networkOf(request.headers.get('CF-Connecting-IP')))) {
    return Response.json({ error: 'Too many requests from this connection. Wait a minute and try again.' }, { status: 429, headers: { 'Retry-After': '60' } });
  }

  // The Hub and Rooms trust the x- headers, so they are always set here, over anything the browser sent.
  const forwarded = new Request(request);
  setVisitor(forwarded.headers, visitorOf(request));
  if (url.pathname.startsWith('/api/')) return hub.fetch(forwarded);

  if (!isSocket) return new Response('Not found', { status: 404 });
  let target;
  const room = url.pathname.match(/^\/ws\/game\/([^/]+)$/);
  if (url.pathname === '/ws/hub') target = hub;
  else if (room && CODE_PATTERN.test(room[1])) target = env.ROOM.get(env.ROOM.idFromName(room[1]));
  else return new Response('Not found', { status: 404 });

  const token = tokenFrom(request);
  const user = token && await hub.whoAmI(token);
  if (!user) return refuseSocket(4401, 'Sign in to play.');
  forwarded.headers.set('x-user-id', user.id);
  forwarded.headers.set('x-user-name', user.name);
  forwarded.headers.set('x-user-avatar', user.avatar ?? '');
  return target.fetch(forwarded);
}

/** Whether this connection has used up its minute. If the limiter is missing or broken, the game carries on without it. */
async function tooMany(limiter, key) {
  try { return !!limiter && !(await limiter.limit({ key })).success; } catch (error) { console.error('request limit not checked', error); return false; }
}

function hostOf(origin) {
  try { return new URL(origin).host; } catch { return null; }
}

// A browser cannot read a failed socket handshake, so accept, say why, and close.
export function refuseSocket(code, reason) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}
