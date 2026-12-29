// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { Accounts } from '../src/accounts.js';
import * as Email from '../src/email.js';
import { accountIn } from '../src/google.js';
import * as Tickets from '../src/tickets.js';
import { openDatabase } from './database.mjs';

const NOW = 1_800_000_000_000;

test('codes work once, for one thing, and not for long', async () => {
  const sql = openDatabase();
  const code = await Tickets.give(sql, 'reset', { userId: 7, data: { a: 1 }, ms: 1000 }, NOW);
  assert.ok(!JSON.stringify(sql.exec('SELECT * FROM tickets').toArray()).includes(code)); // only its digest is kept
  for (const wrong of [undefined, null, 5, {}, '', code.toUpperCase() + 'x', '0'.repeat(64)]) assert.equal(await Tickets.take(sql, 'reset', wrong, NOW), null);
  assert.equal(await Tickets.take(sql, 'confirm', code, NOW), null);
  assert.equal(await Tickets.look(sql, 'reset', code, NOW + 1000), null);
  assert.deepEqual(await Tickets.look(sql, 'reset', code, NOW + 999), { userId: 7, data: { a: 1 } });
  const both = await Promise.all([Tickets.take(sql, 'reset', code, NOW), Tickets.take(sql, 'reset', code, NOW)]);
  assert.equal(both.filter(Boolean).length, 1);
});

test('a Google token has to be for this site, this sign-in and now', () => {
  const good = { iss: 'https://accounts.google.com', aud: 'us', nonce: 'n', exp: NOW / 1000 + 60, sub: '123' };
  const token = (claims) => `x.${Buffer.from(JSON.stringify({ ...good, ...claims })).toString('base64url')}.x`;
  assert.equal(accountIn(token({ name: 'Zoë ☃' }), 'us', 'n', NOW), '123');
  for (const bad of [{ iss: 'https://evil.example' }, { aud: 'them' }, { aud: ['us'] }, { nonce: 'm' }, { nonce: undefined }, { exp: NOW / 1000 }, { exp: undefined }, { sub: '' }, { sub: 5 }]) {
    assert.throws(() => accountIn(token(bad), 'us', 'n', NOW), JSON.stringify(bad));
  }
});

test('email addresses are tidied, and anything that could be more than one is refused', () => {
  assert.equal(Email.cleanAddress('  Some.One+tag@Mail.Example '), 'some.one+tag@mail.example');
  for (const bad of [null, 5, {}, '', 'a', 'a@b', 'a@b.', '@b.co', 'a b@c.co', 'a@b.co,c@d.co', 'a@b.co\nBcc: c@d.co', '<a@b.co>', `${'a'.repeat(65)}@b.co`, `a@${'b.'.repeat(130)}co`]) {
    assert.equal(Email.cleanAddress(bad), null, `${bad}`);
  }
  const { html, text } = Email.write(['<b>&', { label: 'Go "on"', href: 'https://x.test/a?b=1&c=2' }]);
  assert.ok(html.includes('&lt;b&gt;&amp;') && html.includes('href="https://x.test/a?b=1&amp;c=2"') && text.includes('https://x.test/a?b=1&c=2'));
});

test('changing how you get in needs a recent sign-in', () => {
  const sql = openDatabase();
  const hub = { sql, env: {}, one: (query, ...args) => sql.exec(query, ...args).toArray()[0] ?? null };
  const accounts = new Accounts(hub);
  const signIn = (token, at) => sql.exec('INSERT INTO sessions (token, user_id, expires_at, proved_at) VALUES (?, ?, ?, ?)', token, 1, 9e15, at);
  signIn('now', Date.now());
  signIn('earlier', Date.now() - 16 * 60_000);
  sql.exec('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', 'old', 1, 9e15); // from before this was kept
  accounts.needProof({ session: 'now' });
  for (const session of ['earlier', 'old', 'nothing']) assert.throws(() => accounts.needProof({ session }), (e) => e.status === 403 && e.more.prove);
  accounts.proved({ session: 'earlier' });
  accounts.needProof({ session: 'earlier' });
  assert.deepEqual(accounts.offers(), { google: false, email: false });
});
