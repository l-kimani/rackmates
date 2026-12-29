// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { confirm } from '../scripts/confirm.mjs';

test('a dictionary confirms a word only when the entry is really for that word', () => {
  const entries = new Map([
    ['vlog', 'vlog | v | noun a made-up entry'], ['vlogs', 'vlog | v | noun a made-up entry'],
    ['fav', 'fave | f | (also fav) informal noun a made-up entry'], ['rego', 'rego | r | noun (plural regos) a made-up entry'],
    ['doo', 'do 1 | d | verb a made-up entry'], ['do', 'do 1 | d | verb a made-up entry'],
    ['poa', 'POA abbreviation a made-up entry'], ['ep', 'ep- | e | prefix a made-up entry'], ['leh', 'Leh | l | a town'], ['har', ''],
    ['cig', 'cig | s | noun a made-up entry. ORIGIN 1800s: abbreviation.'],
  ]);
  for (const word of ['vlog', 'fav', 'rego', 'cig']) assert.equal(confirm(word, entries), 'yes', word);
  for (const word of ['vlogs', 'vlogged', 'favs', 'regos', 'cigs']) assert.equal(confirm(word, entries), 'form', word);
  for (const word of ['doo', 'poa', 'poas', 'ep', 'leh', 'har', 'xqz']) assert.equal(confirm(word, entries), 'no', word);
});
