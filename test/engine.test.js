// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_BOARD, PREMIUMS, SIZE, evaluatePlay, fullBag } from '../public/shared/engine.js';
import { all, common, wordList } from './words.mjs';

const at = (r, c) => r * SIZE + c;
const lay = (r, c, word, dir = 'across') =>
  [...word].map((ch, k) => ({ i: dir === 'across' ? at(r, c + k) : at(r + k, c), ch }));
const put = (board, tiles) => {
  const b = [...board];
  for (const t of tiles) b[t.i] = t.ch;
  return b.join('');
};

test('bag and board have the right shape', () => {
  assert.equal(fullBag().length, 100);
  assert.equal(PREMIUMS.length, 225);
  const count = (ch) => [...PREMIUMS].filter((x) => x === ch).length;
  assert.deepEqual([count('W'), count('w'), count('L'), count('l')], [8, 17, 12, 24]);
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    assert.equal(PREMIUMS[at(r, c)], PREMIUMS[at(c, r)]);
    assert.equal(PREMIUMS[at(r, c)], PREMIUMS[at(14 - r, 14 - c)]);
  }
});

test('first move must cover the centre with two or more tiles', () => {
  assert.equal(evaluatePlay(EMPTY_BOARD, lay(0, 0, 'CAT')).ok, false);
  assert.equal(evaluatePlay(EMPTY_BOARD, lay(7, 7, 'A')).ok, false);
  assert.equal(evaluatePlay(EMPTY_BOARD, lay(7, 7, 'CAT')).score, 10); // (3+1+1) doubled
});

test('letter and word premiums multiply together', () => {
  // HORN from 7,3: H on 2x letter, N... last tile R at 7,5; spans centre at 7,7
  assert.equal(evaluatePlay(EMPTY_BOARD, lay(7, 3, 'HORNS')).score, (8 + 1 + 1 + 1 + 1) * 2);
});

test('using all seven tiles earns 50', () => {
  const r = evaluatePlay(EMPTY_BOARD, lay(7, 4, 'RETAINS'));
  assert.equal(r.usedAll, true);
  assert.equal(r.score, 7 * 2 + 50);
});

test('premiums only count once, and cross words are scored', () => {
  const board = put(EMPTY_BOARD, lay(7, 7, 'CAT'));
  const s = evaluatePlay(board, lay(7, 10, 'S'));
  assert.deepEqual(s.words.map((w) => w.word), ['CATS']);
  assert.equal(s.score, 6);
  const cross = evaluatePlay(board, lay(8, 8, 'TO'));
  assert.deepEqual(cross.words.map((w) => w.word).sort(), ['AT', 'TO', 'TO']);
});

test('blanks score zero', () => {
  assert.equal(evaluatePlay(EMPTY_BOARD, lay(7, 7, 'cAT')).score, 4);
});

test('illegal layouts are refused', () => {
  const board = put(EMPTY_BOARD, lay(7, 7, 'CAT'));
  assert.match(evaluatePlay(board, lay(0, 0, 'DOG')).error, /touch/);
  assert.match(evaluatePlay(board, lay(7, 8, 'X')).error, /taken/);
  assert.match(evaluatePlay(board, [{ i: at(8, 7), ch: 'A' }, { i: at(9, 8), ch: 'B' }]).error, /line/);
  assert.match(evaluatePlay(board, [{ i: at(8, 7), ch: 'A' }, { i: at(10, 7), ch: 'B' }]).error, /gap/);
  assert.equal(evaluatePlay(board, [{ i: 400, ch: 'A' }]).ok, false);
  assert.equal(evaluatePlay(board, [{ i: at(8, 7), ch: '<' }]).ok, false);
});

test('words do not wrap from one row to the next', () => {
  const board = put(put(EMPTY_BOARD, lay(7, 12, 'CAT')), lay(8, 0, 'DOG'));
  assert.deepEqual(evaluatePlay(board, lay(7, 11, 'S')).words.map((w) => w.word), ['SCAT']);
});

test('dictionary holds exactly the words in the list', () => {
  for (const w of wordList) if (!all.isWord(w)) assert.fail(`missing ${w}`);
  let count = 0;
  const walk = (group) => {
    for (let i = group; group; i++) {
      if (all.entries[i] & 32) count++;
      walk(all.entries[i] >>> 7);
      if (all.entries[i] & 64) break;
    }
  };
  walk(all.root);
  assert.equal(count, wordList.length);
  for (const w of ['QI', 'za', 'Hello', 'ok', 'favourite', 'realise', 'selfie', 'emoji', 'website']) assert.ok(all.isWord(w), w);
  for (const w of ['', 'a', 'xqz', 'zzzzzz', 'hellp', 'aaa', 'christian', 'violincello', 'tippex']) assert.equal(all.isWord(w), false, w);
  assert.ok(common.isWord('house') && !common.isWord('anatase'));
});
