// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_ACTIVITY_DAYS } from '../public/shared/options.js';
import * as Auth from '../src/admin-auth.js';
import { openDatabase } from './database.mjs';
import { softPasskey } from './passkey.mjs';

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 11, 17, 12);
const CODE = 'a-long-random-setup-code-1';
const SITE = { host: 'rackmates.test', origin: 'https://rackmates.test' };
const visitor = { ip: '203.0.113.5', country: 'KE', city: 'Nairobi', browser: 'Chrome', system: 'macOS', kind: 'computer' };
const base = { ...SITE, visitor, now: NOW, setting: CODE };
console.warn = () => {}; // refusals are expected here

const refused = (promise, status = 401) => assert.rejects(promise, (error) => error.status === status);
const rows = (sql, query) => sql.exec(query).toArray().map((r) => ({ ...r }));
const logged = (sql) => rows(sql, 'SELECT what FROM admin_log ORDER BY id').map((r) => r.what);

async function add(sql, { code = CODE, setting = code, answer = {}, ...more } = {}) {
  const about = { ...base, code, setting, ...more };
  const passkey = await softPasskey();
  const options = await Auth.setupOptions(sql, about);
  const token = await Auth.setup(sql, { ...about, response: await passkey.create(options, { origin: SITE.origin, ...answer }) });
  return { passkey, token };
}
async function enter(sql, passkey, answer = {}, more = {}) {
  const about = { ...base, ...more };
  const options = await Auth.signInOptions(sql, about);
  return Auth.signIn(sql, { ...about, response: await passkey.get(options, { origin: SITE.origin, ...answer }) });
}

test('a setup code adds one passkey, which then signs in', async () => {
  const sql = openDatabase();
  const { passkey, token } = await add(sql);
  assert.equal((await Auth.whoIsAdmin(sql, token, SITE.host, NOW)).passkey, passkey.id);
  const second = await enter(sql, passkey);
  assert.ok(second !== token && await Auth.whoIsAdmin(sql, second, SITE.host, NOW));
  await refused(add(sql)); // the code has been used
  await add(sql, { code: 'another-long-setup-code-2' });
  assert.deepEqual(logged(sql), ['setup', 'signin', 'setup-failed', 'setup']);
});

test('no code, a wrong code or a short one adds nothing', async () => {
  const sql = openDatabase();
  for (const [setting, code] of [[undefined, ''], [undefined, undefined], ['', ''], [CODE, 'wrong'], [CODE, ''], [CODE, { length: 5 }], [CODE, [CODE]], ['short', 'short']]) {
    await refused(Auth.setupOptions(sql, { ...base, setting, code }));
    await refused(Auth.setup(sql, { ...base, setting, code, response: {} }));
  }
  assert.deepEqual(rows(sql, 'SELECT * FROM admin_passkeys'), []);
});

test('two people with the same code cannot both use it', async () => {
  const sql = openDatabase();
  const about = { ...base, code: CODE };
  const [a, b] = await Promise.all([softPasskey(), softPasskey()]);
  const [x, y] = [await Auth.setupOptions(sql, about), await Auth.setupOptions(sql, about)];
  const answers = [await a.create(x, { origin: SITE.origin }), await b.create(y, { origin: SITE.origin })];
  const results = await Promise.allSettled(answers.map((response) => Auth.setup(sql, { ...about, response })));
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(rows(sql, 'SELECT id FROM admin_passkeys').length, 1);
});

test('a passkey only counts with a fingerprint, face or PIN, and on the real site', async () => {
  const sql = openDatabase();
  for (const answer of [{ verified: false }, { origin: 'https://rackmates.example' }, { host: 'rackmates.example' }]) await refused(add(sql, { answer }));
  const { passkey } = await add(sql);
  for (const answer of [{ verified: false }, { origin: 'https://rackmates.example' }, { host: 'rackmates.example' }]) await refused(enter(sql, passkey, answer));
  await refused(enter(sql, passkey, { origin: 'https://other.test' }, { host: 'other.test', origin: 'https://other.test' })); // added on a different address
  assert.ok(await enter(sql, passkey));
});

test('someone else’s passkey, a forged signature and nonsense are refused', async () => {
  const sql = openDatabase();
  const { passkey } = await add(sql);
  const stranger = await softPasskey();
  await refused(enter(sql, stranger));
  const about = { ...base };
  const forged = await stranger.get(await Auth.signInOptions(sql, about), { origin: SITE.origin });
  await refused(Auth.signIn(sql, { ...about, response: { ...forged, id: passkey.id, rawId: passkey.id } }));
  for (const response of [undefined, null, {}, 'x', { id: 5 }, { id: passkey.id }, { id: passkey.id, response: {} }]) await refused(Auth.signIn(sql, { ...about, response }));
  assert.equal(rows(sql, 'SELECT token FROM admin_sessions').length, 1); // only the one from adding it
});

test('an answer works once, soon, and only for what was asked', async () => {
  const sql = openDatabase();
  const { passkey } = await add(sql);
  const response = await passkey.get(await Auth.signInOptions(sql, base), { origin: SITE.origin });
  await Auth.signIn(sql, { ...base, response });
  await refused(Auth.signIn(sql, { ...base, response })); // recorded and sent again
  const slow = await passkey.get(await Auth.signInOptions(sql, base), { origin: SITE.origin });
  await refused(Auth.signIn(sql, { ...base, now: NOW + 6 * MINUTE, response: slow }));
  await refused(Auth.signIn(sql, { ...base, response: await passkey.get({ challenge: 'bWFkZS11cA', rpId: SITE.host }, { origin: SITE.origin }) }));
  const other = await Auth.setupOptions(sql, { ...base, setting: 'another-long-setup-code-2', code: 'another-long-setup-code-2' });
  await refused(Auth.signIn(sql, { ...base, response: await passkey.get({ ...other, rpId: SITE.host }, { origin: SITE.origin }) }));
});

test('a copied passkey is noticed when its count goes backwards', async () => {
  const sql = openDatabase();
  const { passkey } = await add(sql);
  await enter(sql, passkey, { count: 9 });
  await refused(enter(sql, passkey, { count: 4 }));
  assert.ok(await enter(sql, passkey, { count: 10 }));
});

test('sign-ins end after 30 idle minutes, or 12 hours whatever happens', async () => {
  const sql = openDatabase();
  const { passkey, token } = await add(sql);
  const here = async (t, minutes) => !!(await Auth.whoIsAdmin(sql, t, SITE.host, NOW + minutes * MINUTE));
  assert.deepEqual([await here(token, 29), await here(token, 58), await here(token, 88)], [true, true, false]);
  const busy = await enter(sql, passkey);
  for (let m = 20; m < 720; m += 20) assert.ok(await here(busy, m), `${m}`);
  assert.equal(await here(busy, 720), false);
  for (const bad of [null, '', 'x', 'f'.repeat(64)]) assert.equal(await here(bad, 0), false);
  assert.equal(await Auth.whoIsAdmin(sql, await enter(sql, passkey), 'other.test', NOW), null);
});

test('signing out everywhere and removing a passkey take effect at once', async () => {
  const sql = openDatabase();
  const one = await add(sql);
  const two = await add(sql, { code: 'another-long-setup-code-2' });
  const who = (token) => Auth.whoIsAdmin(sql, token, SITE.host, NOW);
  const me = await who(one.token);
  assert.throws(() => Auth.removePasskey(sql, me, one.passkey.id, visitor, NOW), /signed in with that passkey/);
  for (const bad of ['nope', undefined, { a: 1 }]) assert.throws(() => Auth.removePasskey(sql, me, bad, visitor, NOW), /already been removed/);
  Auth.removePasskey(sql, me, two.passkey.id, visitor, NOW);
  assert.equal(await who(two.token), null);
  await refused(enter(sql, two.passkey));
  const other = await enter(sql, one.passkey);
  Auth.signOutAll(sql, me, visitor, NOW);
  assert.deepEqual([await who(one.token), await who(other)], [null, null]);
});

test('the admin access card shows no secrets, and old entries go', async () => {
  const sql = openDatabase();
  const { passkey, token } = await add(sql);
  const me = await Auth.whoIsAdmin(sql, token, SITE.host, NOW);
  const card = Auth.security(sql, me, NOW);
  assert.deepEqual([card.passkeys[0].yours, card.sessions[0].yours, card.log[0].what], [true, true, 'setup']);
  const key = rows(sql, 'SELECT public_key FROM admin_passkeys')[0].public_key;
  for (const secret of [token, me.token, key, CODE]) assert.ok(!JSON.stringify(card).includes(secret));
  for (let k = 0; k < 150; k++) Auth.note(sql, 'signin-failed', null, visitor, NOW);
  assert.equal(logged(sql).filter((w) => w === 'signin-failed').length, 100);
  await Auth.signInOptions(sql, base);
  assert.equal(Auth.forget(sql, NOW), true);
  assert.equal(Auth.forget(sql, NOW + (KEEP_ACTIVITY_DAYS + 1) * 24 * 60 * MINUTE), false);
  assert.equal(rows(sql, 'SELECT id FROM admin_passkeys')[0].id, passkey.id);
});

test('the cookie is only for the admin pages', () => {
  const cookie = Auth.adminCookie(new Request('https://rackmates.test/api/admin/signin'), 'a'.repeat(64));
  for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/admin']) assert.ok(cookie.includes(part), part);
  const from = (value) => Auth.adminTokenFrom({ headers: new Headers({ Cookie: value }) });
  assert.equal(from(`rackmates_session=${'b'.repeat(64)}; rackmates_admin=${'a'.repeat(64)}`), 'a'.repeat(64));
  assert.equal(from(`rackmates_session=${'b'.repeat(64)}`), null);
});
