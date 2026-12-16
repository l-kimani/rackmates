// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addedSince, recordRefused } from '../src/new-words.js';

function fakeStore() {
  const kept = new Map();
  return {
    kept,
    get: async (key) => kept.get(key)?.value ?? null,
    getWithMetadata: async (key) => ({ value: kept.get(key)?.value ?? null, metadata: kept.get(key)?.metadata ?? null }),
    put: async (key, value, { metadata } = {}) => { kept.set(key, { value, metadata }); },
  };
}

test('refused words are counted, with nothing about who played them', async () => {
  const store = fakeStore();
  await recordRefused(store, ['GONK', 'XQ'], 1000);
  await recordRefused(store, ['GONK'], 2000);
  assert.deepEqual([...store.kept], [
    ['refused:gonk', { value: '', metadata: { times: 2, first: 1000, last: 2000 } }],
    ['refused:xq', { value: '', metadata: { times: 1, first: 1000, last: 1000 } }],
  ]);
});

test('only accepted words count as added, and a broken store refuses as before', async () => {
  const store = fakeStore();
  await recordRefused(store, ['GONK', 'XQ'], 1000);
  await store.put('added:gonk', '1');
  assert.deepEqual(await addedSince(store, ['GONK', 'XQ']), ['GONK']);
  assert.deepEqual(await addedSince({ get: async () => { throw new Error('down'); } }, ['GONK']), []);
});
