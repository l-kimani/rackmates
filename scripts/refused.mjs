// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Looks after words players tried that the game refused.
//   npm run refused                     list the ones nobody has decided on, with their Wiktionary meanings
//   npm run refused -- add floofy ...   accept words: they work in live games within about a minute, with no deploy
//   npm run refused -- reject xqzt ...  remember that these are not words, so they are not listed again
// Set WORDS_LOCAL to a wrangler --persist-to folder to use a local copy's store instead of the live one.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = (name) => join(root, 'data', name);
const read = (name) => readFileSync(at(name), 'utf8').trim().split(/\s+/);
const where = process.env.WORDS_LOCAL ? ['--local', '--persist-to', process.env.WORDS_LOCAL] : ['--remote'];
const wrangler = (...args) => execFileSync('npx', ['wrangler', 'kv', ...args, '--binding', 'WORDS', ...where], {
  cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
});
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

const [command = 'list', ...rest] = process.argv.slice(2);
const given = [...new Set(rest.map((w) => w.toLowerCase()))];
const bad = given.filter((w) => !/^[a-z]{2,15}$/.test(w));
if (bad.length) throw new Error(`Not possible in the game: ${bad.join(' ')}`);
const dictionary = new Set(['words.txt', 'more-words.txt', 'extra-words.txt'].flatMap(read));

if (command === 'list') {
  const decided = new Set([...dictionary, ...read('not-words.txt')]);
  const waiting = JSON.parse(wrangler('key', 'list', '--prefix', 'refused:'))
    .map(({ name, metadata }) => ({ word: name.slice('refused:'.length), times: metadata?.times ?? 1, last: metadata?.last ?? 0 }))
    .filter(({ word }) => /^[a-z]{2,15}$/.test(word) && !decided.has(word))
    .sort((a, b) => b.times - a.times || b.last - a.last);
  console.log(`${waiting.length} refused words to look at`);
  for (const { word, times, last } of waiting) {
    console.log(`\n${word} (tried in ${times} game${times > 1 ? 's' : ''}, last ${new Date(last).toISOString().slice(0, 10)})`);
    for (const line of await meanings(word)) console.log(`  ${line}`);
    await pause(300);
  }
} else if (command === 'add' && given.length) {
  const fresh = given.filter((w) => !dictionary.has(w));
  writeFileSync(at('extra-words.txt'), `${[...new Set([...read('extra-words.txt'), ...fresh])].sort().join('\n')}\n`);
  writeFileSync(at('not-words.txt'), `${read('not-words.txt').filter((w) => !given.includes(w)).join('\n')}\n`);
  // Rebuilt now so that the next deploy carries these words too
  execFileSync(process.execPath, [join(root, 'scripts', 'build-dictionary.mjs')], { stdio: 'inherit' });
  const folder = mkdtempSync(join(tmpdir(), 'words-'));
  try {
    const file = join(folder, 'added.json');
    writeFileSync(file, JSON.stringify(given.map((w) => ({ key: `added:${w}`, value: '1' }))));
    wrangler('bulk', 'put', file);
  } finally { rmSync(folder, { recursive: true }); }
  console.log(`Added: ${given.join(' ')}`);
} else if (command === 'reject' && given.length) {
  const known = given.filter((w) => dictionary.has(w));
  if (known.length) throw new Error(`Already in the dictionary: ${known.join(' ')}`);
  writeFileSync(at('not-words.txt'), `${[...new Set([...read('not-words.txt'), ...given])].sort().join('\n')}\n`);
  console.log(`Rejected: ${given.join(' ')}`);
} else {
  throw new Error('Use: list, add WORD ..., or reject WORD ...');
}

/** What Wiktionary says an English word means, as short plain lines. */
async function meanings(word) {
  try {
    const response = await fetch(`https://en.wiktionary.org/api/rest_v1/page/definition/${word}`, {
      headers: { 'User-Agent': 'word-game-dictionary-check/1.0' }, signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return ['No entry in Wiktionary.'];
    if (!response.ok) return [`Wiktionary could not be read (${response.status}). Decide another day.`];
    const lines = ((await response.json()).en ?? []).filter((e) => e.language === 'English').flatMap((e) =>
      e.definitions.map((d) => d.definition.replace(/<(style|script)[^]*?<\/\1>/g, '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim())
        .filter(Boolean).slice(0, 4).map((text) => `${e.partOfSpeech}: ${text.slice(0, 200)}`));
    return lines.length ? lines : ['In Wiktionary, but not as an English word.'];
  } catch (error) { return [`Wiktionary could not be read (${error.message}). Decide another day.`]; }
}
