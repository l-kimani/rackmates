// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { MOVED } from '../public/shared/options.js';
import { arrive, leave, pageOf } from '../src/move.js';

const NOW = 1_800_000_000_000;

test('the old address only ever sends people to our own pages', () => {
  assert.equal(pageOf('/game/ABC234?x=1'), `${MOVED.to}/game/ABC234?x=1`);
  for (const to of [null, undefined, '', '//evil.example', '/\\evil.example', 'https://evil.example/', 'javascript:alert(1)', '/api/signout', '/x/../api/arrive?code=1', 'http://[']) {
    assert.equal(new URL(pageOf(to)).origin, MOVED.to);
    assert.ok(!new URL(pageOf(to)).pathname.startsWith('/api'), `${to}`);
  }
});

test('a sign-in moves across once, and only for a short time', async () => {
  assert.equal(await leave('/leaderboard', null, NOW), `${MOVED.to}/leaderboard`);
  const go = async (id) => new URL(await leave('/game/ABC234', id, NOW));
  const url = await go('7');
  assert.deepEqual([url.origin, url.pathname, url.searchParams.get('to')], [MOVED.to, '/api/arrive', '/game/ABC234']);
  const code = url.searchParams.get('code');
  assert.equal(await arrive('wrong', NOW), null);
  assert.equal(await arrive(null, NOW), null);
  assert.equal(await arrive(code, NOW + 1000), '7');
  assert.equal(await arrive(code, NOW + 1000), null);
  assert.equal(await arrive((await go('7')).searchParams.get('code'), NOW + 60_000), null);
});
