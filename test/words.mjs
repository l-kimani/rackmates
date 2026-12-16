// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// The same word data the server uses, loaded for tests.
import { readFileSync } from 'node:fs';
import { openDictionary } from '../src/dictionary.js';

const load = (name) => {
  const file = readFileSync(new URL(`../data/${name}`, import.meta.url));
  return openDictionary(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
};
export const all = load('words.bin');
export const common = load('common.bin');
export const avoid = new Set(JSON.parse(readFileSync(new URL('../data/computer-avoids.json', import.meta.url), 'utf8')));
export const words = { all, common, avoid };
export const wordList = [...new Set(['words', 'more-words', 'extra-words'].flatMap((name) =>
  readFileSync(new URL(`../data/${name}.txt`, import.meta.url), 'utf8').trim().split('\n')))];
