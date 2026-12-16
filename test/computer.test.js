// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_BOARD, evaluatePlay, fullBag } from '../public/shared/engine.js';
import { LEVELS, bestPlay, chooseMove } from '../src/computer.js';
import { all, words, wordList } from './words.mjs';

const seeded = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const put = (board, tiles) => { const b = [...board]; for (const t of tiles) b[t.i] = t.ch; return b.join(''); };

/** Slow but obvious: try every word in every place. */
function bruteForce(board, rack) {
  let best = 0;
  for (const word of wordList) {
    const W = word.toUpperCase();
    for (const step of [1, 15]) for (let line = 0; line < 15; line++) for (let k = 0; k + W.length <= 15; k++) {
      const start = step === 1 ? line * 15 + k : k * 15 + line;
      const left = [...rack];
      const tiles = [];
      let fits = true;
      for (let n = 0; fits && n < W.length; n++) {
        const i = start + n * step;
        if (board[i] !== '.') { fits = board[i].toUpperCase() === W[n]; continue; }
        let at = left.indexOf(W[n]);
        let ch = W[n];
        if (at < 0) { at = left.indexOf('?'); ch = W[n].toLowerCase(); }
        if (at < 0) fits = false; else { left.splice(at, 1); tiles.push({ i, ch }); }
      }
      if (!fits || !tiles.length) continue;
      const r = evaluatePlay(board, tiles);
      if (r.ok && r.score > best && r.words.every((w) => all.isWord(w.word))) best = r.score;
    }
  }
  return best;
}

test('hard finds the very best play, checked against trying everything', () => {
  let board = EMPTY_BOARD;
  for (const rack of ['CATSDOG', 'REINVQU', 'ZOAEXLT', 'JIMPETH']) {
    const found = bestPlay(board, [...rack], all, all, { prefer: (s) => s });
    assert.equal(evaluatePlay(board, found.tiles).score, found.score);
    assert.equal(found.score, bruteForce(board, [...rack]), rack);
    board = put(board, found.tiles);
  }
});

test('every level plays whole legal games, and stronger levels score more', () => {
  const average = {};
  let slowest = 0;
  for (const level of Object.keys(LEVELS)) {
    let points = 0;
    let plays = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const random = seeded(seed * 7919);
      const bag = fullBag().map((t) => [random(), t]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      const racks = [bag.splice(0, 7), bag.splice(0, 7)];
      let board = EMPTY_BOARD;
      for (let turn = 0, idle = 0; idle < 4 && turn < 60; turn++) {
        const rack = racks[turn % 2];
        const t = performance.now();
        const move = chooseMove({ board, rack, bag: bag.length, level }, words, random);
        slowest = Math.max(slowest, performance.now() - t);
        if (move.type !== 'play') { idle++; if (move.type === 'swap') assert.ok(move.letters.length); continue; }
        idle = 0;
        const r = evaluatePlay(board, move.tiles);
        assert.ok(r.ok, r.error);
        for (const w of r.words) assert.ok(all.isWord(w.word) && !words.avoid.has(w.word.toLowerCase()), w.word);
        for (const { ch } of move.tiles) {
          const at = rack.indexOf(ch < 'a' ? ch : '?');
          assert.ok(at >= 0);
          rack.splice(at, 1);
        }
        board = put(board, move.tiles);
        rack.push(...bag.splice(0, 7 - rack.length));
        points += r.score;
        plays++;
        if (!rack.length) break;
      }
    }
    average[level] = points / plays;
  }
  console.log('average points per play', Object.fromEntries(Object.entries(average).map(([k, v]) => [k, v.toFixed(1)])), 'slowest move', `${slowest.toFixed(0)}ms`);
  assert.ok(average.easy < average.medium && average.medium < average.hard);
});

test('with nothing to play it swaps, or passes when the bag is low', () => {
  const stuck = { board: EMPTY_BOARD, rack: [...'VVVVVVV'], level: 'hard' };
  assert.equal(chooseMove({ ...stuck, bag: 50 }, words, Math.random).type, 'swap');
  assert.equal(chooseMove({ ...stuck, bag: 3 }, words, Math.random).type, 'pass');
});
