// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Finds good words the main list is missing, from SCOWL (an open list), and saves them in data/more-words.txt.
// Anything in data/not-words.txt is left out: misspellings, names and phrases spotted by reading through the result.
// Run: node scripts/find-extra-words.mjs, then: npm run words
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';

const lists = createRequire(import.meta.url)('wordlist-english');
const have = new Set(readFileSync(new URL('../data/words.txt', import.meta.url), 'utf8').trim().split('\n'));
const unwanted = new Set(readFileSync(new URL('../data/not-words.txt', import.meta.url), 'utf8').trim().split(/\s+/));
const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
const DIALECTS = ['english', 'english/american', 'english/british', 'english/canadian'];
const take = (levels) => new Set(DIALECTS.flatMap((d) => levels.flatMap((n) => lists[`${d}/${n}`] ?? [])));
const usual = take([10, 20, 35, 40, 50, 55, 60]);
const rare = take([70]); // lots of odd entries, so these need a second reason to believe them
const everyday = take([10, 20, 35, 40, 50]);

/** American spellings this could be the British form of. */
const american = (w) => [
  [/is(e|ed|es|er|ers|ing|ation|ations|able)$/, 'iz$1'], [/ys(e|ed|es|er|ers|ing)$/, 'yz$1'], [/our/, 'or'], [/ae/, 'e'], [/oe/, 'e'],
  [/re(s?)$/, 'er$1'], [/ll(ed|ing|er|ers|ings)$/, 'l$1'], [/ogue(s?)$/, 'og$1'], [/ence(s?)$/, 'ense$1'],
].flatMap(([from, to]) => (from.test(w) ? [w.replace(from, to)] : []));
const british = (w) => american(w).some((a) => have.has(a) || american(a).some((b) => have.has(b)));
const compound = (w) => {
  for (let k = 3; k <= w.length - 3; k++) if (everyday.has(w.slice(0, k)) && everyday.has(w.slice(k)) && have.has(w.slice(0, k)) && have.has(w.slice(k))) return true;
  return false;
};

const found = [...new Set([...usual, ...[...rare].filter((w) => british(w) || compound(w))])]
  // Short "words" in SCOWL are mostly abbreviations, and they matter most in play, so those go in data/extra-words.txt by hand.
  .filter((w) => /^[a-z]{4,15}$/.test(w) && !have.has(w) && !unwanted.has(w) && !matcher.hasMatch(w))
  .sort();
writeFileSync(new URL('../data/more-words.txt', import.meta.url), `${found.join('\n')}\n`);
console.log(`${found.length} words saved`);
