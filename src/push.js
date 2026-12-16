// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// "It's your turn" notifications through each browser's own push service. The message itself is empty:
// the player's browser wakes up and asks us what is new, so nothing about a game passes through anyone else.
const HOSTS = [/^fcm\.googleapis\.com$/, /^[a-z0-9.-]+\.push\.services\.mozilla\.com$/, /^[a-z0-9.-]+\.push\.apple\.com$/, /^[a-z0-9.-]+\.notify\.windows\.com$/];

/** Only real push services, so nobody can point our server at an address of their choosing. */
export function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && HOSTS.some((h) => h.test(url.hostname));
  } catch { return false; }
}

/** The site's own key pair, made once and kept by the Hub. Push services use it to tell that alerts come from us. */
export async function createKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    publicKey: base64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
}

/** A signed, empty push (the VAPID standard, RFC 8292). `site` tells the push service who to contact about problems. */
export async function pushRequest(endpoint, keys, site, now = Date.now()) {
  const encode = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: site };
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
  const key = await crypto.subtle.importKey('jwk', keys.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  return new Request(endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: { Authorization: `vapid t=${unsigned}.${base64url(signature)}, k=${keys.publicKey}`, TTL: '86400', Urgency: 'high' },
  });
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
