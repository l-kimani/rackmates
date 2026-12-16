// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Turns the word lists into compact word graphs the server can search quickly. Run: npm run words
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';

const at = (path) => new URL(`../data/${path}`, import.meta.url);
const lines = (path) => readFileSync(at(path), 'utf8').trim().split('\n');
const all = [...new Set([...lines('words.txt'), ...lines('more-words.txt'), ...lines('extra-words.txt')])].sort();

// Easy and medium computer players stick to words most people know (SCOWL levels 10 to 40).
const lists = createRequire(import.meta.url)('wordlist-english');
const everyday = new Set([10, 20, 35, 40].flatMap((n) =>
  ['english', 'english/american', 'english/british'].flatMap((list) => lists[`${list}/${n}`] ?? [])));
// The dictionary contains rude words. People may play them, but the computer never will.
const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
const alsoRude = new Set(['arsing', 'clit', 'clits', 'crackhead', 'crackheads', 'perv', 'pervs', 'sodomise', 'sodomised', 'sodomises', 'sodomising', 'paedophile', 'paedophiles', 'paedophilia', 'paedophilic', 'bullshitter', 'bullshitters']);
const rude = all.filter((w) => matcher.hasMatch(w) || alsoRude.has(w));
const rudeSet = new Set(rude);

writeFileSync(at('words.bin'), pack(all));
writeFileSync(at('common.bin'), pack(all.filter((w) => everyday.has(w) && !rudeSet.has(w))));
writeFileSync(at('computer-avoids.json'), JSON.stringify(rude));
console.log({ all: all.length, common: all.filter((w) => everyday.has(w)).length, rude: rude.length });

/**
 * Each entry is 32 bits: letter 1-26 (bits 0-4), ends a word (5), last entry of its group (6), first child (7 up).
 * Identical endings are shared, which is what keeps this small.
 */
function pack(words) {
  const root = new Map();
  const ends = Symbol('ends');
  for (const word of words) {
    let node = root;
    for (const ch of word) {
      if (!node.has(ch)) node.set(ch, new Map());
      node = node.get(ch);
    }
    node[ends] = true;
  }
  const entries = [0]; // index 0 means "no children"
  const seen = new Map();
  const place = (node) => {
    if (!node.size) return 0;
    const group = [...node].map(([ch, child]) => (ch.charCodeAt(0) - 96) | (child[ends] ? 32 : 0) | (place(child) << 7));
    group[group.length - 1] |= 64;
    const key = group.join();
    if (!seen.has(key)) { seen.set(key, entries.length); entries.push(...group); }
    return seen.get(key);
  };
  const first = place(root);
  entries[0] = first; // and index 0 itself says where to start
  return new Uint8Array(Uint32Array.from(entries).buffer);
}
