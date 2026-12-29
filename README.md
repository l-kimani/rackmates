# Rackmates

A live word game for two to four players, with private and random games, computer players, favourites, ratings and leaderboards.

Private and computer games have a choice of clock: 1 or 2 minutes a turn, 5 or 10 minutes each for the whole game,
a day a turn, or a custom clock (up to 60 minutes a turn or 120 minutes each).
Random games always use 2 minutes a turn. Games with a computer never change ratings.

Play it at https://playrackmates.com

## Run it on your computer

    npm install
    npm run dev        # then open http://localhost:8787

To try a game alone, start one in the browser and fill the other seats with bots:

    node test/bots.mjs GAMECODE 2

## Test it

    npm test           # rules and game logic
    npm run test:e2e   # bots play whole games; needs `npm run dev` running, and a fresh database if you run it often (sign-ups are limited per hour)
    npm run test:e2e:accounts   # Google sign-in and password resets with pretend services; needs `npm run dev:stand-ins` running

To test the admin sign-in as well, run it with `SETUP_CODE` set to an unused code from your `.dev.vars`.

## Put it online (Cloudflare free plan)

1. Create a free account at https://dash.cloudflare.com/sign-up and confirm your email.
2. `npx wrangler login` and approve access in the browser.
3. `npx wrangler kv namespace create WORDS`, then put the id it prints in `wrangler.jsonc` in place of the one there.
4. `npm run deploy`. It prints the site's address, ending in `workers.dev`.

5. To see the [admin pages](docs/how-it-works.md#the-admin-pages), run `npx wrangler secret put ADMIN_SETUP_CODE`, type a
   long random code, then open `/admin` on your site and use the code to add a passkey.
6. Google sign-in and password resets are optional. See [how to set them up](docs/how-it-works.md#setting-up-google-and-email).

Run step 4 again after any change. Accounts and scores are kept.

`npm run deploy:live` is the same for playrackmates.com itself. To use a domain of your own, change the name there and in `www/`.

## How it fits together

[How Rackmates works](docs/how-it-works.md) explains how the parts talk to each other, what is stored, and how to change
common things. This is what each file is for:

| Where | What it does |
|---|---|
| `public/` | The website. `shared/engine.js` holds the board rules used by both browser and server |
| `src/worker.js` | Front door: checks requests and passes them on |
| `src/hub.js` | Accounts, favourites, blocks, who is online, random matching, leaderboards, turn alerts |
| `src/rating.js` | Elo ratings: start at 1200, and games of 3 or 4 count as a match against each opponent |
| `src/migrations.js` | Database changes, applied once each when a new version goes live |
| `src/computer.js` | How the easy, medium and hard computers choose a move |
| `src/periods.js` | When the weekly and monthly leaderboards start again (UTC, weeks from Monday) |
| `src/push.js`, `public/sw.js` | "Your turn" notifications |
| `public/shared/options.js` | The clocks, computer levels and quick reactions on offer |
| `public/shared/avatars.js` | The colours and pictures players can pick for their avatar |
| `public/shared/badges.js`, `src/badges.js` | What each badge is called, and the rules for earning it |
| `public/js/motion.js`, `public/js/sound.js` | Movement and sounds. Movement is off for anyone who asks their device for less of it |
| `src/room.js` | One per game: the board, the bag and the turn clock |
| `src/visitor.js`, `src/activity.js` | Where visitors come from, and keeping track of devices, visits and screen time for 90 days |
| `src/admin-auth.js`, `public/js/passkeys.js` | Signing in to the admin pages with a passkey |
| `src/admin.js`, `public/js/admin.js`, `public/js/admin-parts.js`, `public/js/daily-chart.js` | The admin pages |
| `src/insights.js`, `public/js/insights.js` | The admin page about how players behave and where they come from |
| `src/accounts.js`, `src/google.js`, `src/email.js`, `src/tickets.js`, `public/js/account.js` | Google sign-in, email addresses and forgotten passwords |
| `src/about.js` | How players found the site |
| `public/js/screen-time.js` | Counts how long each page is really being looked at |
| `src/move.js` | Brings players from the old address to the new one, still signed in |
| `www/` | Sends `www.playrackmates.com` to the main address |
| `src/auth.js` | Checks usernames and passwords, and keeps people signed in |
| `src/dictionary.js`, `src/new-words.js` | Looking words up, and keeping track of refused ones |
| `public/js/app.js` | Every page except the game: home, sign in, leaderboard, profiles and privacy |
| `public/js/game-view.js` | The game screen |
| `public/js/net.js`, `public/js/dom.js` | Talking to the server, and building the page |
| `src/game.js` | The rules of a game, with no network or storage |
| `data/words.txt` | The public domain ENABLE word list (2 to 15 letters) |
| `data/more-words.txt` | Newer words and British spellings ENABLE lacks, taken from the open SCOWL list by `scripts/find-extra-words.mjs`, less those in `data/not-words.txt`. SCOWL's licence, which has to stay with it, is in `data/SCOWL-copyright.txt` |
| `data/extra-words.txt` | Words added by hand |

Words the game refuses are kept for 120 days in a private store (the `WORDS` KV namespace) with how often they were
tried, and nothing about who or which game. `npm run refused` lists the undecided ones with what Wiktionary and the Mac's own dictionary say.
`npm run refused -- add WORD` accepts words the Mac's dictionary confirms (so it needs a Mac with Apple's Swift tools), which work in live games within about a minute without a deploy, and
`npm run refused -- reject WORD` stops them being listed again.

To add words, put them in `data/extra-words.txt` and run `npm run words`. That rebuilds `words.bin` (every
allowed word), `common.bin` (everyday words, for the easier computers) and `computer-avoids.json` (rude words
the computer won't play).

## Author and licence

Rackmates is made by [l-kimani](https://github.com/l-kimani).

The code is under the [MIT licence](LICENSE). Some files come from elsewhere and keep their own terms:

- The fonts, Bricolage Grotesque and Figtree, are under the Open Font License (see `public/fonts`).
- `data/words.txt` is the ENABLE word list, which is in the public domain.
- `data/more-words.txt` comes from SCOWL (see `data/SCOWL-copyright.txt`).
