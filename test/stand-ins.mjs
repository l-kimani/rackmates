// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// A pretend Google and a pretend Resend, so that signing in with Google and resetting a password can be tried on this
// computer without real accounts. Run `npm run dev:stand-ins`, then `npm run test:e2e:accounts`.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const text = (value) => Buffer.from(value).toString('base64url');

/** What Google would send back to the site after someone called `sub` picked their account. `address` is the page we asked it to open. */
export function pickAccount(address, sub, wrong = {}) {
  const asked = Object.fromEntries(new URL(address).searchParams);
  const code = text(JSON.stringify({ sub, nonce: asked.nonce, challenge: asked.code_challenge, client: asked.client_id, back: asked.redirect_uri, ...wrong }));
  return `${asked.redirect_uri}?${new URLSearchParams({ state: asked.state, code })}`;
}

export function openStandIns(port = 8799) {
  const emails = [];
  const used = new Set();
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    const answer = (status, data) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
    if (request.url === '/emails') {
      if (request.method === 'GET') return answer(200, emails);
      const email = JSON.parse(body);
      if (request.headers.authorization !== 'Bearer test-only' || email.to[0].startsWith('bounce')) return answer(422, { message: 'refused' });
      emails.push(email);
      return answer(200, { id: `${emails.length}` });
    }
    if (request.url === '/token') {
      const sent = Object.fromEntries(new URLSearchParams(body));
      const about = JSON.parse(Buffer.from(sent.code, 'base64url'));
      const fine = !used.has(sent.code) && sent.client_secret === 'test-only' && sent.client_id === about.client && sent.redirect_uri === about.back
        && sent.grant_type === 'authorization_code' && createHash('sha256').update(sent.code_verifier).digest('base64url') === about.challenge;
      used.add(sent.code);
      if (!fine) return answer(400, { error: 'invalid_grant' });
      const claims = { iss: 'https://accounts.google.com', aud: about.aud ?? sent.client_id, sub: about.sub, nonce: about.nonce, exp: Math.floor(Date.now() / 1000) + 3600 };
      return answer(200, { id_token: ['{}', JSON.stringify(claims), 'unsigned'].map(text).join('.') });
    }
    return answer(404, {});
  }).listen(port);
  return { emails, close: () => server.close() };
}

if (process.argv[1] === import.meta.filename) openStandIns();
