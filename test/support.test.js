// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { checkUsername } from '../src/auth.js';
import { periodBounds } from '../src/periods.js';
import { createKeys, pushRequest, validEndpoint } from '../src/push.js';
import { networkOf } from '../src/visitor.js';

test('offensive usernames are refused however they are dressed up, and ordinary names are not', () => {
  for (const name of ['FuckYou', 'f_u_c_k', 'sh1thead', 'big_shit_99']) assert.match(checkUsername(name) ?? '', /offend/, name);
  for (const name of ['Lewis', 'Scunthorpe', 'Cassandra', 'grape_juice', 'Dickens', 'Maya_k2', 'Hancock', 'night_owl', 'TestPlayer', 'Essex_Girl']) {
    assert.equal(checkUsername(name), null, name);
  }
  assert.match(checkUsername('Computer'), /reserved/);
});

test('one IPv6 connection cannot pass for many, and other addresses stay apart', () => {
  const same = ['2001:db8:12:3400::1', '2001:0db8:0012:3400:ffff:1:2:3', '2001:DB8:12:3400::'];
  assert.equal(new Set(same.map(networkOf)).size, 1);
  assert.notEqual(networkOf('2001:db8:12:3401::1'), networkOf(same[0]));
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(networkOf('203.0.113.7'), '203.0.113.7');
  assert.equal(networkOf('::ffff:203.0.113.7'), '::ffff:203.0.113.7');
  assert.equal(networkOf(null), 'local');
});

test('weeks start on Monday and months on the 1st', () => {
  const day = (s) => Date.parse(`${s}T00:00:00Z`);
  const bounds = (p, s) => periodBounds(p, new Date(s));
  assert.deepEqual(bounds('week', '2026-12-15T10:00:00Z'), { since: day('2026-12-14'), until: day('2026-12-21') });
  assert.deepEqual(bounds('week', '2026-12-20T23:59:59Z'), { since: day('2026-12-14'), until: day('2026-12-21') });
  assert.deepEqual(bounds('week', '2027-01-01T00:00:00Z'), { since: day('2026-12-28'), until: day('2027-01-04') });
  assert.deepEqual(bounds('month', '2026-12-31T23:00:00Z'), { since: day('2026-12-01'), until: day('2027-01-01') });
});

test('notifications only go to real push services', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/Q', 'https://db5p.notify.windows.com/w/?token=x']) assert.ok(validEndpoint(ok), ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/', 'https://fcm.googleapis.com:8443/x', 'https://127.0.0.1/', 'nonsense', null]) assert.ok(!validEndpoint(bad), String(bad));
});

test('notifications are signed with a key the push service can check', async () => {
  const keys = await createKeys();
  const request = await pushRequest('https://updates.push.services.mozilla.com/wpush/v2/x', keys, 'https://rackmates.example', 1_000_000);
  const [, jwt, k] = request.headers.get('Authorization').match(/^vapid t=(\S+), k=(\S+)$/);
  const [head, body, signature] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url')), { aud: 'https://updates.push.services.mozilla.com', exp: 1000 + 43_200, sub: 'https://rackmates.example' });
  const key = await crypto.subtle.importKey('raw', Buffer.from(k, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(signature, 'base64url'), Buffer.from(`${head}.${body}`)));
});
