// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Reads the word graphs made by scripts/build-dictionary.mjs. See there for the format.
// `group` is where a set of possible next letters starts, and an entry is one of those letters.
export function openDictionary(buffer) {
  const entries = new Uint32Array(buffer);
  const root = entries[0];

  /** The entry for `letter` (1-26) among the group starting at `group`, or 0. */
  function step(group, letter) {
    if (!group) return 0;
    for (let i = group; ; i++) {
      const e = entries[i];
      if ((e & 31) === letter) return e;
      if (e & 64) return 0;
    }
  }

  function isWord(word) {
    let group = root;
    let entry = 0;
    for (let k = 0; k < word.length; k++) {
      entry = step(group, word.charCodeAt(k) & 31);
      if (!entry) return false;
      group = entry >>> 7;
    }
    return (entry & 32) !== 0;
  }

  return { entries, root, step, isWord };
}
