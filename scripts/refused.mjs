// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Looks after words players tried that the game refused.
//   npm run refused                     list the ones nobody has decided on, with what two dictionaries say about them
//   npm run refused -- add floofy ...   accept words: they work in live games within about a minute, with no deploy
//                                       Words the Mac's own dictionary can't confirm are left out. To accept one anyway, after
//                                       checking it yourself, use: npm run refused -- add-anyway floofy
//   npm run refused -- reject xqzt ...  remember that these are not words, so they are not listed again
// Set WORDS_LOCAL to a wrangler --persist-to folder to use a local copy's store instead of the live one.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { confirm, stemsOf } from './confirm.mjs';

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
  const words = waiting.map(({ word }) => word);
  const [said, wiktionary] = [macDictionary(words), await meanings(words)];
  for (const { word, times, last } of waiting) {
    console.log(`\n${word} (tried in ${times} game${times > 1 ? 's' : ''}, last ${new Date(last).toISOString().slice(0, 10)})`);
    console.log(`  Mac dictionary: ${{ yes: 'has it', form: 'has a word this is a form of', no: 'cannot confirm it' }[confirm(word, said)]}`);
    for (const line of wiktionary.get(word)) console.log(`  Wiktionary: ${line}`);
  }
} else if (['add', 'add-anyway'].includes(command) && given.length) {
  if (command === 'add') {
    const said = macDictionary(given);
    const unsure = given.filter((w) => !dictionary.has(w) && confirm(w, said) === 'no');
    if (unsure.length) throw new Error(`Nothing was added. The Mac dictionary cannot confirm: ${unsure.join(' ')}`);
  }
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
  throw new Error('Use: list, add WORD ..., add-anyway WORD ..., or reject WORD ...');
}

/** What the dictionary on this Mac says about each word and the words it could be a form of. Other computers don't have it. */
function macDictionary(words) {
  if (!words.length) return new Map();
  const asked = [...new Set(words.flatMap((w) => [w, ...stemsOf(w)]))];
  try {
    const out = execFileSync('swift', [join(root, 'scripts', 'mac-dictionary.swift'), ...asked], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return new Map(out.split('\n').filter(Boolean).map((line) => line.split('\t')));
  } catch (error) { throw new Error(`The Mac dictionary could not be read, so no words can be confirmed: ${error.message.split('\n')[0]}`); }
}

/** What Wiktionary says each word means in English, as short plain lines. Asks for 50 at a time: it blocks anyone who asks one by one. */
async function meanings(words) {
  const found = new Map();
  for (let i = 0; i < words.length; i += 50) {
    const some = words.slice(i, i + 50);
    if (i) await pause(2000);
    try {
      const query = new URLSearchParams({
        action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', format: 'json', formatversion: 2, titles: some.join('|'),
      });
      const response = await fetch(`https://en.wiktionary.org/w/api.php?${query}`, {
        headers: { 'User-Agent': 'word-game-dictionary-check/1.0' }, signal: AbortSignal.timeout(40_000),
      });
      if (!response.ok) throw new Error(response.status);
      const pages = new Map((await response.json()).query.pages.map((p) => [p.title, p.revisions?.[0].slots.main.content]));
      for (const word of some) found.set(word, englishIn(pages.get(word)));
    } catch (error) { for (const word of some) found.set(word, [`could not be read (${error.message}). Decide another day.`]); }
  }
  return found;
}

/** The English meanings on a Wiktionary page. Labels such as {{lb|en|obsolete}} are left in, because they matter here. */
function englishIn(page) {
  if (!page) return ['no entry.'];
  const english = page.split(/^(?===[^=])/m).find((part) => /^==\s*English\s*==/.test(part));
  if (!english) return ['has it, but not as an English word.'];
  const lines = [];
  let part = '';
  for (const line of english.split('\n')) {
    const heading = line.match(/^=+\s*([^=]+?)\s*=+$/);
    if (heading) part = heading[1];
    else if (/^#+ ?[^:*#]/.test(line)) lines.push(`${part}: ${line.replace(/^#+ ?/, '').replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').slice(0, 200)}`);
  }
  return lines.length ? lines.slice(0, 6) : ['has an English entry with no meanings.'];
}
