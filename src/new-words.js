// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// The WORDS store: words players tried that the game refused, and words accepted since the last deploy.
// It holds no names or game codes. scripts/refused.mjs reads it and adds to it.
const KEEP_SECONDS = 120 * 24 * 60 * 60;

/** Which of these words have been accepted since the dictionary was last built. */
export async function addedSince(store, words) {
  try {
    const found = await Promise.all(words.map((w) => store.get(`added:${w.toLowerCase()}`)));
    return words.filter((_, k) => found[k] !== null);
  } catch (error) { console.error('could not check for added words', error); return []; }
}

/** Count these words as tried once more. Never throws: losing a count must not spoil anyone's game. */
export async function recordRefused(store, words, now) {
  try {
    await Promise.all(words.map(async (w) => {
      const key = `refused:${w.toLowerCase()}`;
      const { metadata } = await store.getWithMetadata(key);
      await store.put(key, '', {
        expirationTtl: KEEP_SECONDS, metadata: { times: (metadata?.times ?? 0) + 1, first: metadata?.first ?? now, last: now },
      });
    }));
  } catch (error) { console.error('refused words not recorded', error); }
}
