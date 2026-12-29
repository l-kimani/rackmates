// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Decides whether a dictionary entry really confirms a word. The Mac's dictionary answers loosely: asked for DOO it gives DO,
// and asked for POA it gives the abbreviation. Those must not count.
const ENDINGS = ['s', 'es', 'd', 'ed', 'ing', 'er', 'ers'];

/** A shorter word this could be a plain form of, such as VLOG for VLOGS. */
export const stemsOf = (word) => ENDINGS.filter((e) => word.endsWith(e) && word.length - e.length >= 2).flatMap((e) => {
  const stem = word.slice(0, -e.length);
  return /([b-df-hj-np-tv-z])\1$/.test(stem) && stem.length > 3 ? [stem, stem.slice(0, -1)] : [stem]; // VLOGGED is from VLOG
});

/** Whether `entry` is for this exact spelling, in small letters, as a word rather than an abbreviation, symbol or prefix. */
function names(entry, word) {
  if (!entry) return false;
  const start = entry.slice(0, 90).split('ORIGIN')[0]; // where a word came from doesn't matter
  if (/\b(abbreviation|symbol|prefix|suffix|combining form|trademark)\b/.test(start)) return false;
  if (start.split(/[ |]/)[0] === word) return true;
  return [...entry.slice(0, 250).matchAll(/\((?:also|plural)([^)]*)\)/g)].some(([, inside]) => inside.split(/[^A-Za-z'-]+/).includes(word));
}

/** `entries` maps words to what the dictionary said. Returns "yes", "form" (of a word it has) or "no". */
export function confirm(word, entries) {
  if (names(entries.get(word), word)) return 'yes';
  return stemsOf(word).some((stem) => names(entries.get(stem), stem)) ? 'form' : 'no';
}
