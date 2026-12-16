// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Board rules shared by the server (authoritative) and the browser (live score preview).
// The board is a 225-character string: "." empty, "A" a normal tile, "a" a blank standing in for A.

export const SIZE = 15;
export const RACK_SIZE = 7;
export const CENTRE = 112; // squares count from 0, left to right and top to bottom: row * 15 + column
export const ALL_TILES_BONUS = 50;
export const EMPTY_BOARD = '.'.repeat(SIZE * SIZE);

export const VALUES = {
  A: 1, B: 3, C: 3, D: 2, E: 1, F: 4, G: 2, H: 4, I: 1, J: 8, K: 5, L: 1, M: 3,
  N: 1, O: 1, P: 3, Q: 10, R: 1, S: 1, T: 1, U: 1, V: 4, W: 4, X: 8, Y: 4, Z: 10, '?': 0,
};

const COUNTS = {
  A: 9, B: 2, C: 2, D: 4, E: 12, F: 2, G: 3, H: 2, I: 9, J: 1, K: 1, L: 4, M: 2,
  N: 6, O: 8, P: 2, Q: 1, R: 6, S: 4, T: 6, U: 4, V: 2, W: 2, X: 1, Y: 2, Z: 1, '?': 2,
};

// W = 3x word, w = 2x word, L = 3x letter, l = 2x letter
const PREMIUM_ROWS = [
  'W..l...W...l..W',
  '.w...L...L...w.',
  '..w...l.l...w..',
  'l..w...l...w..l',
  '....w.....w....',
  '.L...L...L...L.',
  '..l...l.l...l..',
  'W..l...w...l..W',
];
/** One character per square, like the board. The bottom half mirrors the top. */
export const PREMIUMS = [...PREMIUM_ROWS, ...PREMIUM_ROWS.slice(0, 7).reverse()].join('');

/** All 100 tiles, in order. */
export function fullBag() {
  return Object.entries(COUNTS).flatMap(([letter, n]) => Array(n).fill(letter));
}

export const isBlankTile = (ch) => ch >= 'a' && ch <= 'z';
export const tileValue = (ch) => (isBlankTile(ch) ? 0 : VALUES[ch] ?? 0);
export const rackValue = (rack) => rack.reduce((sum, t) => sum + VALUES[t], 0);

const fail = (error) => ({ ok: false, error });

/**
 * Check a placement and score it. Does not look words up in the dictionary.
 * @param {string} board
 * @param {{i:number, ch:string}[]} tiles  i = square index, ch = "A" or "a" (blank)
 * @returns {{ok:true, words:{word, score, squares}[], usedAll:boolean, score:number}|{ok:false, error:string}}
 */
export function evaluatePlay(board, tiles) {
  if (!tiles.length) return fail('Place at least one tile.');
  if (tiles.length > RACK_SIZE) return fail('That is more tiles than a rack holds.');

  const placed = new Map();
  for (const { i, ch } of tiles) {
    if (!Number.isInteger(i) || i < 0 || i >= SIZE * SIZE) return fail('That square is off the board.');
    if (typeof ch !== 'string' || !/^[A-Za-z]$/.test(ch)) return fail('Choose a letter for the blank tile.');
    if (board[i] !== '.' || placed.has(i)) return fail('That square is already taken.');
    placed.set(i, ch);
  }

  const at = (i) => placed.get(i) ?? board[i];
  const rows = new Set(tiles.map((t) => Math.floor(t.i / SIZE)));
  const cols = new Set(tiles.map((t) => t.i % SIZE));
  if (rows.size > 1 && cols.size > 1) return fail('Tiles must sit in one straight line.');

  const indexes = [...placed.keys()].sort((a, b) => a - b);
  const across = rows.size === 1;
  if (tiles.length > 1) {
    const step = across ? 1 : SIZE;
    for (let i = indexes[0]; i <= indexes.at(-1); i += step) {
      if (at(i) === '.') return fail('Your tiles have a gap between them.');
    }
  }

  const firstMove = board === EMPTY_BOARD;
  if (firstMove) {
    if (!placed.has(CENTRE)) return fail('The first word must cover the centre square.');
    if (tiles.length < 2) return fail('The first word needs at least two letters.');
  } else if (!indexes.some((i) => neighbours(i).some((n) => board[n] !== '.'))) {
    return fail('Your word must touch tiles already on the board.');
  }

  const readWord = (start, step) => {
    const inLine = (i) => i >= 0 && i < SIZE * SIZE && (step !== 1 || Math.floor(i / SIZE) === Math.floor(start / SIZE));
    let i = start;
    while (inLine(i - step) && at(i - step) !== '.') i -= step;
    const squares = [];
    while (inLine(i) && at(i) !== '.') { squares.push(i); i += step; }
    if (squares.length < 2) return null;

    let sum = 0;
    let multiplier = 1;
    for (const s of squares) {
      let value = tileValue(at(s));
      if (placed.has(s)) {
        const p = PREMIUMS[s];
        if (p === 'l') value *= 2;
        else if (p === 'L') value *= 3;
        else if (p === 'w') multiplier *= 2;
        else if (p === 'W') multiplier *= 3;
      }
      sum += value;
    }
    return { word: squares.map((s) => at(s).toUpperCase()).join(''), score: sum * multiplier, squares };
  };

  const words = [];
  if (tiles.length === 1) {
    words.push(readWord(indexes[0], 1), readWord(indexes[0], SIZE));
  } else {
    words.push(readWord(indexes[0], across ? 1 : SIZE));
    for (const i of indexes) words.push(readWord(i, across ? SIZE : 1));
  }
  const found = words.filter(Boolean);
  const usedAll = tiles.length === RACK_SIZE;
  return {
    ok: true,
    words: found,
    usedAll,
    score: found.reduce((sum, w) => sum + w.score, 0) + (usedAll ? ALL_TILES_BONUS : 0),
  };
}

function neighbours(i) {
  const out = [];
  const c = i % SIZE;
  if (c > 0) out.push(i - 1);
  if (c < SIZE - 1) out.push(i + 1);
  if (i >= SIZE) out.push(i - SIZE);
  if (i < SIZE * (SIZE - 1)) out.push(i + SIZE);
  return out;
}
