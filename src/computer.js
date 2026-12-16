// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// The computer player: finds every legal play with its tiles, then picks one to suit its level.
import { CENTRE, PREMIUMS, RACK_SIZE, SIZE, VALUES, evaluatePlay } from '../public/shared/engine.js';

export const LEVELS = {
  // Easy and medium aim for a score in a range, using everyday words. Hard takes the best play in the dictionary.
  easy: { name: 'Easy computer', aim: [5, 12], longest: 5, everyday: true },
  medium: { name: 'Medium computer', aim: [13, 24], longest: 8, everyday: true },
  hard: { name: 'Hard computer', longest: SIZE, everyday: false },
};

const LETTER_VALUES = [0, ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((ch) => VALUES[ch] ?? 0);
const MAX_STEPS = 600_000; // a rack with two blanks can branch a lot; stop and use the best found so far

/** @returns {{type:'play', tiles}|{type:'swap', letters}|{type:'pass'}} */
export function chooseMove({ board, rack, bag, level }, { all, common, avoid }, random) {
  const { aim, longest, everyday } = LEVELS[level];
  const target = aim && aim[0] + random() * (aim[1] - aim[0]);
  const prefer = aim ? (score) => -Math.abs(score - target) : (score) => score;
  const best = bestPlay(board, rack, everyday ? common : all, all, { prefer, longest, avoid })
    ?? (everyday ? bestPlay(board, rack, all, all, { prefer, longest: SIZE, avoid }) : null);
  if (best) return { type: 'play', tiles: best.tiles };
  if (bag >= RACK_SIZE) return { type: 'swap', letters: rack.filter((t) => t !== '?').slice(0, 5) };
  return { type: 'pass' };
}

/**
 * Try every legal play and keep the one `prefer` likes most.
 *
 * For each row and column, start at each square and walk along it and the word graph together, so only letters that
 * can still become a word are tried. Crossing words are worked out first, in crossChecks, which makes checking one a
 * single lookup.
 * @param lexicon  words it may choose to play
 * @param referee  words that are allowed, used for the crossing words it makes
 * @param {{prefer:(score:number) => number, longest?:number, avoid?:Set<string>}} options
 * @returns {{tiles, score, worth}|null}
 */
export function bestPlay(board, rack, lexicon, referee, { prefer, longest = SIZE, avoid = new Set() }) {
  const letters = new Uint8Array(SIZE * SIZE); // 0 empty, else 1-26
  const values = new Uint8Array(SIZE * SIZE);
  for (let i = 0; i < letters.length; i++) {
    if (board[i] === '.') continue;
    letters[i] = board.charCodeAt(i) & 31;
    values[i] = board[i] < 'a' ? LETTER_VALUES[letters[i]] : 0;
  }
  const empty = !letters.some(Boolean);
  const held = new Uint8Array(27); // held[0] counts blanks
  for (const t of rack) held[t === '?' ? 0 : t.charCodeAt(0) & 31]++;

  let best = null;
  let steps = 0;
  const squares = [];
  const faces = []; // letter 1-26, plus 32 when a blank stands in

  for (const [step, across] of [[1, SIZE], [SIZE, 1]]) {
    const { allowed, sums } = crossChecks(letters, values, across, referee);

    for (let line = 0; line < SIZE; line++) {
      const base = line * across;
      const at = (k) => base + k * step;
      const touches = (k) => letters[at(k)] || sums[at(k)] >= 0 || (empty && at(k) === CENTRE);

      for (let start = 0; start < SIZE; start++) {
        if (start > 0 && letters[at(start - 1)]) continue;
        // Skip starts too far from anything to reach with the tiles in hand.
        let reach = start;
        let gap = 0;
        while (reach < SIZE && !touches(reach)) { reach++; gap++; }
        if (reach === SIZE || gap >= rack.length) continue;

        // Carry the word on to square k. `group` is where we are in the word graph, `touched` whether it joins the board yet,
        // `sum` and `times` the word's points and multiplier so far, and `crosses` the points from crossing words.
        const extend = (k, group, touched, sum, times, crosses) => {
          if (k === SIZE || k - start >= longest || !group || ++steps > MAX_STEPS) return;
          const i = at(k);
          const closes = k + 1 === SIZE || !letters[at(k + 1)];
          if (letters[i]) {
            const entry = lexicon.step(group, letters[i]);
            if (!entry) return;
            const total = sum + values[i];
            if (closes && (entry & 32) && squares.length) consider(total, times, crosses);
            extend(k + 1, entry >>> 7, true, total, times, crosses);
            return;
          }
          if (squares.length === rack.length) return;
          const premium = PREMIUMS[i];
          const letterTimes = premium === 'l' ? 2 : premium === 'L' ? 3 : 1;
          const wordTimes = premium === 'w' ? 2 : premium === 'W' ? 3 : 1;
          const joined = touched || touches(k);
          for (let e = group; ; e++) {
            const entry = lexicon.entries[e];
            const letter = entry & 31;
            if (allowed[i] & (1 << letter)) {
              for (const blank of [false, true]) {
                const from = blank ? 0 : letter;
                if (!held[from]) continue;
                held[from]--;
                squares.push(i);
                faces.push(blank ? letter | 32 : letter);
                const worth = blank ? 0 : LETTER_VALUES[letter] * letterTimes;
                const cross = sums[i] >= 0 ? (sums[i] + worth) * wordTimes : 0;
                if (closes && joined && (entry & 32) && k > start) consider(sum + worth, times * wordTimes, crosses + cross);
                extend(k + 1, entry >>> 7, joined, sum + worth, times * wordTimes, crosses + cross);
                squares.pop();
                faces.pop();
                held[from]++;
              }
            }
            if (entry & 64) break;
          }
        };
        extend(start, lexicon.root, false, 0, 1, 0);
      }
    }
  }
  return best;

  /** Keep this play if it is the best so far. Rude words are checked last, because it is slow and rarely needed. */
  function consider(sum, times, crosses) {
    const score = sum * times + crosses + (squares.length === RACK_SIZE ? 50 : 0);
    const worth = prefer(score);
    if (best && worth <= best.worth) return;
    const tiles = squares.map((i, k) => ({ i, ch: String.fromCharCode((faces[k] & 31) + (faces[k] & 32 ? 96 : 64)) }));
    if (avoid.size && evaluatePlay(board, tiles).words.some((w) => avoid.has(w.word.toLowerCase()))) return;
    best = { tiles, score, worth };
  }
}

/** For each empty square: which letters keep the crossing word valid, and what its other tiles are worth (-1 if none). */
function crossChecks(letters, values, across, referee) {
  const allowed = new Uint32Array(SIZE * SIZE).fill(0xffffffff);
  const sums = new Int16Array(SIZE * SIZE).fill(-1);
  for (let i = 0; i < letters.length; i++) {
    if (letters[i]) continue;
    const position = across === 1 ? i % SIZE : Math.floor(i / SIZE);
    let from = position;
    while (from > 0 && letters[i - (position - from + 1) * across]) from--;
    let to = position;
    while (to < SIZE - 1 && letters[i + (to - position + 1) * across]) to++;
    if (from === to) continue;
    sums[i] = 0;
    let group = referee.root;
    for (let k = from; k < position; k++) {
      const j = i + (k - position) * across;
      sums[i] += values[j];
      group = group && referee.step(group, letters[j]) >>> 7;
    }
    for (let k = position + 1; k <= to; k++) sums[i] += values[i + (k - position) * across];
    let mask = 0;
    for (let letter = 1; group && letter <= 26; letter++) {
      let entry = referee.step(group, letter);
      for (let k = position + 1; entry && k <= to; k++) entry = referee.step(entry >>> 7, letters[i + (k - position) * across]);
      if (entry & 32) mask |= 1 << letter;
    }
    allowed[i] = mask;
  }
  return { allowed, sums };
}
