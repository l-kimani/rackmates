// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Signs in with a pretend Google and resets passwords with pretend emails, against a running server.
// Start it with `npm run dev:stand-ins`, then `npm run test:e2e:accounts`. Needs a new database if run more than twice in an hour.
import assert from 'node:assert/strict';
import { openStandIns, pickAccount } from './stand-ins.mjs';

const BASE = process.env.BASE ?? 'http://localhost:8787';
const tag = Date.now().toString(36).slice(-6);
const step = (text) => console.log(`✔ ${text}`);
const { emails, close } = openStandIns();

class Browser {
  jar = new Map();
  async open(address, options = {}) {
    const response = await fetch(address, { redirect: 'manual', ...options, headers: { ...options.headers, Cookie: [...this.jar].map((c) => c.join('=')).join('; ') } });
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/);
      if (value) this.jar.set(name, value); else this.jar.delete(name);
      assert.match(cookie, /HttpOnly; SameSite=Lax/);
    }
    return response;
  }
  async call(path, body) {
    const response = await this.open(`${BASE}/api/${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify(body) });
    return { status: response.status, ...(await response.json()) };
  }
  /** Press the Google button and pick an account. Gives the page they end up on. */
  async google(sub, body = {}, wrong) {
    const { address } = await this.call('google/start', { why: 'signin', to: '/', ...body });
    return this.back(pickAccount(address, sub, wrong));
  }
  async back(address) { const r = await this.open(address); assert.equal(r.status, 302); return r.headers.get('location'); }
  async me() { return (await this.call('me')).user?.name ?? null; }
  socket() {
    const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws/hub`, { headers: { Cookie: [...this.jar].map((c) => c.join('=')).join('; '), Origin: BASE } });
    const closed = new Promise((done) => { ws.onclose = (e) => done(e.code); });
    return new Promise((done) => { ws.onopen = () => done({ ws, closed }); });
  }
}
const until = async (find, what) => {
  for (let i = 0; i < 200; i++) { const found = find(); if (found) return found; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`timed out waiting for ${what}`);
};
const linkIn = (email, page) => email.text.match(new RegExp(`${BASE}/${page}#([0-9a-f]{64})`))[1];
const mail = (to, subject, after = 0) => until(() => emails.slice(after).find((e) => e.to[0] === to && subject.test(e.subject)), `${subject} to ${to}`);

const offers = (await new Browser().call('me')).offers;
assert.deepEqual(offers, { google: true, email: true }, 'start the server with `npm run dev:stand-ins`');
for (const page of ['/finish', '/forgot', '/reset', '/confirm']) assert.equal((await fetch(BASE + page)).status, 200, page);

// --- someone new from Google
const amy = new Browser();
const [amyName, benName] = [`Amy_${tag}`, `Ben_${tag}`];
assert.equal(await amy.google(`g-amy-${tag}`, { to: '/leaderboard', from: 'invite' }), '/finish');
assert.equal(await amy.me(), null);
assert.equal((await amy.call('google/finish', { name: 'x' })).status, 400);
const made = await amy.call('google/finish', { name: amyName });
assert.deepEqual([made.status, made.user.name, made.to], [200, amyName, '/leaderboard']);
assert.equal((await amy.call('google/finish', { name: `Two_${tag}` })).status, 410);
const amyToo = new Browser();
assert.equal(await amyToo.google(`g-amy-${tag}`, { to: 'https://evil.example/' }), '/');
assert.equal(await amyToo.me(), amyName);
for (const password of ['', 'undefined', 'correct horse']) assert.equal((await new Browser().call('signin', { name: amyName, password })).status, 401);
step('Google: a new player picks a username, comes straight back next time, and has no password to guess');

// --- someone who already plays here
const ben = new Browser();
await ben.call('signup', { name: benName, password: 'correct horse' });
const benPhone = new Browser();
assert.equal(await benPhone.google(`g-ben-${tag}`), '/finish');
assert.equal((await benPhone.call('google/finish', { have: true, name: benName, password: 'wrong horse' })).status, 401);
assert.equal((await benPhone.call('google/finish', { have: true, name: benName, password: 'correct horse' })).user.name, benName);
assert.equal(await new Browser().google(`g-ben-${tag}`), '/');
const other = new Browser();
await other.google(`g-other-${tag}`);
assert.equal((await other.call('google/finish', { have: true, name: benName, password: 'correct horse' })).status, 409);
assert.equal(await amy.google(`g-ben-${tag}`, { why: 'link', to: `/player/${amyName}` }), `/player/${amyName}#google-taken`);
assert.equal(await amy.google(`g-ben-${tag}`, { why: 'prove' }), '/#google-other');
step('Google: an existing player can link their account, and one Google account opens only one');

// --- things that should not work
const { address } = await ben.call('google/start', { why: 'signin', to: '/' });
const stolen = pickAccount(address, `g-amy-${tag}`);
assert.equal(await new Browser().back(stolen), '/#google-failed'); // a link finished in another browser
assert.equal(await ben.back(stolen), '/');
assert.equal(await ben.me(), amyName);
assert.equal(await ben.back(stolen), '/#google-failed'); // used
await ben.call('signin', { name: benName, password: 'correct horse' });
for (const wrong of [{ nonce: 'other' }, { aud: 'another-site' }, { challenge: 'other' }]) {
  const eve = new Browser();
  assert.equal(await eve.google(`g-amy-${tag}`, {}, wrong), '/#google-failed', JSON.stringify(wrong));
  assert.equal(await eve.me(), null);
}
const shy = new Browser();
const trip = new URL((await shy.call('google/start', { why: 'signin', to: '/game/ABC234' })).address);
assert.equal(await shy.back(`${BASE}/api/google/return?error=access_denied&state=${trip.searchParams.get('state')}`), '/game/ABC234#google-cancelled');
assert.equal((await new Browser().call('google/start', { why: 'link' })).status, 401);
assert.equal((await new Browser().call('account')).status, 401);
step('Google: other browsers, used links and tokens meant for someone else are refused');

// --- adding an email
const address1 = `ben-${tag}@mail.example`;
assert.equal((await ben.call('email', { email: 'not an address' })).status, 400);
assert.equal((await ben.call('email', { email: `bounce-${tag}@mail.example` })).status, 502);
assert.equal((await ben.call('account')).waiting, null);
const added = await ben.call('email', { email: ` Ben-${tag}@Mail.example ` });
assert.deepEqual([added.status, added.email, added.waiting], [200, null, address1]);
await new Browser().call('forgot', { who: benName }); // not confirmed yet, so nothing is sent
const confirm = linkIn(await mail(address1, /Confirm/), 'confirm');
assert.equal((await new Browser().call('reset', { code: confirm, password: 'a new password' })).status, 410); // wrong kind of link
assert.equal((await new Browser().call('email-confirm', { code: confirm })).name, benName);
assert.equal((await new Browser().call('email-confirm', { code: confirm })).status, 410);
const has = await ben.call('account');
assert.deepEqual([has.email, has.waiting, has.google, has.password], [address1, null, true, true]);
assert.ok(!emails.some((e) => /Reset/.test(e.subject)));
step('email: an address counts only once it is confirmed, and each link works once');

// --- forgetting the password
const nobody = await new Browser().call('forgot', { who: `Nobody_${tag}` });
const known = await new Browser().call('forgot', { who: benName.toUpperCase() });
assert.deepEqual(nobody, known);
const link = linkIn(await mail(address1, /Reset/), 'reset');
const { ws, closed } = await ben.socket();
const fresh = new Browser();
assert.equal((await fresh.call('reset-check', { code: link })).name, benName);
assert.equal((await fresh.call('reset', { code: link, password: 'short' })).status, 400);
assert.equal((await fresh.call('reset', { code: link, password: 'battery staple' })).user.name, benName);
assert.equal(await closed, 4401);
ws.close();
assert.deepEqual([await fresh.me(), await ben.me(), await benPhone.me()], [benName, null, null]);
assert.equal((await new Browser().call('reset', { code: link, password: 'battery staple' })).status, 410);
assert.equal((await new Browser().call('signin', { name: benName, password: 'correct horse' })).status, 401);
assert.equal((await ben.call('signin', { name: benName, password: 'battery staple' })).status, 200);
await mail(address1, /Your Rackmates account/);
const seen = emails.length;
await new Browser().call('forgot', { who: address1 });
await mail(address1, /Reset/, seen);
step('reset: works by username or address, signs out every other device, and gives nothing away');

// --- changing things from the profile
const [stay, leave] = [await fresh.socket(), await ben.socket()];
assert.equal((await fresh.call('password', { password: 'third password' })).password, true);
assert.equal(await leave.closed, 4401);
assert.equal(stay.ws.readyState, WebSocket.OPEN);
stay.ws.close();
assert.deepEqual([await fresh.me(), await ben.me()], [benName, null]);
assert.equal((await amy.call('google/unlink', {})).status, 409); // she would be locked out
assert.equal((await fresh.call('google/unlink', {})).google, false);
assert.equal(await new Browser().google(`g-ben-${tag}`), '/finish');
assert.equal((await fresh.call('email', { email: '' })).email, null);
assert.equal((await fresh.call('prove', { password: 'wrong' })).status, 401);
assert.equal((await fresh.call('prove', { password: 'third password' })).status, 200);
assert.equal((await amy.call('password', { password: 'amys password' })).password, true);
assert.equal((await new Browser().call('signin', { name: amyName, password: 'amys password' })).status, 200);
step('profile: change a password, unlink Google and remove an email, but never get locked out');

assert.ok(!JSON.stringify([has, await amy.call('account'), await new Browser().call(`player?name=${benName}`)]).match(/g-ben|g-amy|\$[0-9a-f]{32}/));
close();
