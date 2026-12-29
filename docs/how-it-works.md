# How Rackmates works

Start here if you want to change something. The [README](../README.md) covers running, testing and deploying, and has a
table of what each file does.

- [The big picture](#the-big-picture)
- [What happens when you play a word](#what-happens-when-you-play-a-word)
- [A game, from start to finish](#a-game-from-start-to-finish)
- [Messages and requests](#messages-and-requests)
- [What is stored, and for how long](#what-is-stored-and-for-how-long)
- [The admin pages](#the-admin-pages)
- [Unwanted traffic](#unwanted-traffic)
- [The old address](#the-old-address)
- [The dictionary](#the-dictionary)
- [The browser side](#the-browser-side)
- [How to change common things](#how-to-change-common-things)

## The big picture

Everything runs on Cloudflare. The website is plain files with no build step, and the server is one Worker with two kinds
of [Durable Object](https://developers.cloudflare.com/durable-objects/), which are small servers with their own storage.

```mermaid
flowchart LR
  B[Browser] -->|pages, scripts, styles| P[public/]
  B -->|/api and /ws| W[Worker<br>src/worker.js]
  W -->|accounts, matching,<br>leaderboards| H[(Hub<br>one for the whole site)]
  W -->|moves| R[(Room<br>one for each game)]
  H -->|creates| R
  R -->|start, turn and result| H
  R -->|refused words| K[(WORDS store)]
```

- **The Worker** is the front door. It turns away requests from other sites, works out who is signed in and passes the
  request on.
- **The Hub** knows about people: accounts, favourites, blocks, who is online, the queue for random games, ratings,
  badges and leaderboards. There is exactly one.
- **A Room** knows about one game: the board, the bag, everyone's tiles and the clock. Its name is the six-character
  game code.

The server never trusts the browser. The browser works out a score so you can see it before you play, but the Room checks
the tiles, the placing, the words and the score again. Other players' tiles are never sent until the game is over.

## What happens when you play a word

1. `submit()` in `public/js/game-view.js` sends `{ type: 'play', turn, tiles }` down the game's WebSocket.
2. `webSocketMessage()` in `src/room.js` checks that `turn` is still the current turn, so a late or repeated move does
   nothing.
3. `play()` in `src/game.js` checks it is your turn and that you hold those tiles. `evaluatePlay()` in
   `public/shared/engine.js` checks where they were put and works out the score.
4. Every word made is looked up. If one isn't in the dictionary, the Room checks whether it has been accepted since the
   last deploy. If not, you get a `refused` message and the word is noted for someone to look at later.
5. Otherwise the Room saves the game, sets an alarm for the next deadline and sends everyone a new `state`. Each player's
   copy has only their own tiles in it.
6. Each browser redraws from that state, then `animate()` acts out what changed.

Computer players use the same path. When it is a computer's turn, the alarm goes off after a second or two and
`chooseMove()` in `src/computer.js` picks a move, which goes through the same `play()`.

## A game, from start to finish

A game is one plain object. `newGame()` in `src/game.js` lists its fields.

| Status | What is going on |
|---|---|
| `waiting` | Private games only. Up to four people or computers take seats until the host starts it. The host is the first seated player who is online |
| `playing` | Someone's turn. `current` is their seat and `deadline` is when their time runs out |
| `finished` | `result` says who won and why |

A game ends in one of three ways, kept in `result.reason`:

- `out`: the bag is empty and someone played their last tile. They gain the value of everyone else's leftover tiles.
- `stalled`: nobody scored for six turns in a row, or two rounds if that is longer. Everyone loses the value of their own
  leftover tiles.
- `forfeit`: not enough people are left to carry on.

**Clocks.** `perTurn` clocks start again every turn, and missing several in a row puts you out. `perGame` clocks are your
allowance for the whole game, and running out puts you out at once. In `slow` games people come and go, so the Room tells
the Hub whose turn it is and the Hub sends them an alert.

**Ratings.** A game counts if no computer played and at least two people played a word. The Room reports the result to the
Hub, which updates everyone's record in one go. If the report fails, the Room's alarm tries again. The Hub ignores repeats.

## Messages and requests

### The game socket, `/ws/game/CODE`

| Browser to Room | |
|---|---|
| `play` `{ turn, tiles: [{ i, ch }] }` | `i` is the square, 0 to 224. `ch` is `A` for a tile, or `a` for a blank used as A |
| `swap` `{ turn, letters }`, `pass` `{ turn }` | The other two kinds of turn |
| `start`, `add-computer` `{ level }`, `remove-computer` `{ seat }` | Host only, while waiting |
| `leave`, `resign` | Give up your seat before the game starts, or quit once it has (the Quit game button) |
| `react` `{ reaction }` | A position in the `REACTIONS` list |

| Room to browser | |
|---|---|
| `state` `{ now, game }` | Everything you may see. `now` is the server's time, so countdowns are right even if your clock isn't |
| `refused` `{ message }` | Your last message didn't work, and why |
| `reaction` `{ seat, reaction }` | Someone reacted |

### The site socket, `/ws/hub`

Open on every page while you are signed in. It is also how the Hub knows you are online.

| Browser to Hub | Hub to browser |
|---|---|
| `queue` `{ size }`, `unqueue` | `queued` `{ size, waiting }`, then `matched` `{ code }` or `queue-failed` `{ message }` |
| `invite` `{ to, code }` | `invited` `{ to, ok }` to the sender, `invite` `{ from, code }` to the player invited |
| `screen` `{ seconds, playing, pages }` | Nothing. Time on screen since the last report, how much of it was on a game's screen, and the seconds on each page |
| | `presence` `{ name, online }` for your favourites, `turn` `{ code, against }` in slow games |

Both sockets answer `ping` with `pong`. Close codes of 4000 and up mean "don't reconnect": 4000 you left, 4401 not signed
in, 4404 no such game or you can't join it.

### Requests, `/api/...`

Bodies and answers are JSON. Problems come back as `{ error }`, in words that can be shown to the player,
with `prove: true` if they have to show it's them first.

| Anyone | |
|---|---|
| `POST signup`, `POST signin` `{ name, password }`, `POST signout` | Accounts. `signup` also takes `from`: `invite`, or the name of the site that linked here |
| `GET me` | Who is signed in, or null, and whether Google and email are set up |
| `POST google/start` `{ why, to, from }` | The address at Google to open. `why` is `signin`, `link` or `prove` |
| `GET google/return` | Where Google sends the browser back to |
| `POST google/finish` `{ name, password, have }` | Someone new from Google picks a username, or gives the password of the account they `have` |
| `POST forgot` `{ who }` | Email a reset link. The answer is the same whether or not there is such an account |
| `POST reset-check` `{ code }`, `POST reset` `{ code, password }` | Whose reset link this is, and use it |
| `POST email-confirm` `{ code }` | Confirm an address from the link sent to it |
| `GET move?to=` | On the old address only: go to a page on the new one |
| `GET arrive?code=&to=` | On the new address only: swap the old address's code for a sign-in, and go to the page |
| `GET leaderboard?period=week` | `week`, `month`, or leave it out for all time |
| `GET player?name=` | A profile |

| Signed in | |
|---|---|
| `GET home` | Your record, favourites, blocked players, and current and recent games |
| `GET players?q=` | Usernames starting with `q` |
| `POST games` `{ pace, computer }` | Start a private game, or one against a computer if `computer` is a level |
| `POST favourite`, `POST block` `{ name, on }` | Add or remove |
| `POST avatar` `{ avatar }` | For example `indigo-star`, or null for the default |
| `GET account` | How you can sign in: password, Google, email |
| `POST prove` `{ password }` | Show it's still you |
| `POST password` `{ password }`, `POST email` `{ email }`, `POST google/unlink` | Change how you sign in. An empty `email` removes it. These need a recent sign-in or `prove` |
| `GET push-key`, `POST push` `{ endpoint, on }`, `GET turns` | Turn alerts |

| Signing in to the admin pages | |
|---|---|
| `POST admin/signin-options`, then `POST admin/signin` `{ response }` | Sign in with a passkey |
| `POST admin/setup-options` `{ code }`, then `POST admin/setup` `{ code, response }` | Add a passkey with a setup code, and sign in |

| Admins only | |
|---|---|
| `GET admin/overview` | Totals, the last 30 days, places and devices, and the latest activity |
| `GET admin/insights?days=` | How players behave and where they come from, over 7, 30 or 90 days |
| `GET admin/players?q=&order=&from=` | Everyone, a page at a time. `order` is `seen`, `joined`, `rating`, `games` or `time` |
| `GET admin/player?name=` | One player's progress, matches, screen time, habits, devices and activity |
| `GET admin/matches?name=&result=&before=` | More of a player's matches. `result` is `win`, `loss`, `tie`, `playing` or left out |
| `GET admin/activity?name=&before=` | More activity, from before a time. Leave out `name` for everyone's |
| `GET admin/security` | Passkeys, open sign-ins and the latest from the admin log |
| `POST admin/remove-passkey` `{ id }` | Remove a passkey and end its sign-ins |
| `POST admin/signout`, `POST admin/signout-all` | Sign out here, or everywhere |

## What is stored, and for how long

**The Hub's database.** `src/migrations.js` has the exact columns.

| Table | One row for each |
|---|---|
| `users` | Player, with their running totals and rating |
| `seats` | Player in a game: score, place, outcome and rating change |
| `games` | Game that has started |
| `sessions` | Signed-in browser. Holds a digest of the cookie, never the cookie itself |
| `favourites`, `blocks`, `badges`, `push` | Favourite, block, badge earned, and device that gets alerts |
| `devices` | Browser signed in to an account: its latest address, rough location, browser and system |
| `activity` | Sign-up, sign-in, sign-out, visit or wrong password, with the address it came from |
| `screen_time` | Player in an hour: seconds on screen, and seconds of that in games |
| `page_time` | Player in an hour on one kind of page: seconds on screen |
| `about` | Player: how they found the site |
| `admin_passkeys`, `admin_sessions` | Passkey that can open the admin pages, and browser signed in with one |
| `admin_challenges`, `admin_codes` | Random value waiting to be signed, and digest of a used setup code |
| `admin_log` | Admin sign-in, sign-out, refused try, or passkey added or removed |
| `ways_in` | Player who has linked Google or confirmed an email: Google's number for their account, and the address |
| `tickets` | Link in an email, or trip to Google, that is still open. Holds a digest of its code, never the code itself |
| `throttle` | Limit being counted, such as sign-in tries |

**A Room** stores its game object. It deletes itself 30 days after the game ends, or if the game never starts, after a day
(a week for slow games).

**The `WORDS` store** holds `refused:word` entries for 120 days, and `added:word` entries until they are removed.

Passwords are stored as salted PBKDF2 hashes, or as nothing for someone who only uses Google. Sign-ins last 90 days. `devices`, `activity`, `screen_time`,
`page_time` and `admin_log` are deleted after 90 days. `about` is kept as long as the account.

The privacy page, `privacyView()` in `public/js/app.js`, tells players all this. Change it whenever you change what is kept.

## Google sign-in and forgotten passwords

`src/accounts.js` holds the rules, `src/google.js` talks to Google, `src/email.js` sends emails through Resend, and
`public/js/account.js` draws the screens. Each part stays hidden until its keys are set.

- **Google.** The browser goes to Google and comes back with a code, which the Hub swaps for the number Google uses for that
  person. Only the number is kept. A cookie ties each trip to one browser. Nothing from Google is loaded into our pages.
- **The first time** someone uses Google they pick a username, or give their password once to link the account they have.
- **An email address** counts only once its link has been used, so nobody can add someone else's.
- **A reset link** works once, for an hour, and signs out every other device. Its code comes after a `#` in the address, which
  browsers don't send to servers, so it doesn't end up in any log.
- **Changing how you sign in** needs a sign-in, or your password again, in the last 15 minutes. The player is told by email.
- **Emails are limited** to 100 a day in all, as Resend's free plan is, with some set aside for resets. See `spend()` calls in `src/accounts.js`.

### Setting up Google and email

1. **Google.** At https://console.cloud.google.com make a project, open Google Auth Platform and fill in the app's name. Choose
   External and publish the app. The support email you pick is shown to players. Under Clients, create a Web application with
   the redirect address `https://YOUR-SITE/api/google/return`. Then run `npx wrangler secret put GOOGLE_CLIENT_ID` and
   `npx wrangler secret put GOOGLE_CLIENT_SECRET`, and paste each value when asked.
2. **Resend.** At https://resend.com add your domain and create the DNS records it lists. Make an API key that can only send,
   and run `npx wrangler secret put RESEND_API_KEY`. Set `MAIL_FROM` in `wrangler.jsonc` to an address on that domain.

To try both on your own computer without any accounts, run `npm run dev:stand-ins` and then `npm run test:e2e:accounts`.

## The admin pages

`/admin` shows how the site is doing, `/admin/insights` how players behave, and `/admin/player/NAME` one player's progress,
habits, devices and activity.

Admins are not players. They have no username or password, and sign in with a passkey: a fingerprint, face or PIN on a
phone, computer or password manager. Being signed in to the game makes no difference. To add a passkey:

1. Make a long random code, for example with `openssl rand -hex 16`. Codes under 20 characters are ignored.
2. Run `npx wrangler secret put ADMIN_SETUP_CODE` and paste it in.
3. Open `/admin`, choose **Add a passkey** and type the code.

A code works once. To add another passkey, or if you lose yours, set a new code and do it again. Passkeys only work at the
address they were added on, so add one again if the site moves. Until there is a passkey, nobody can open the pages.

To try it on your computer, put `ADMIN_SETUP_CODE=` and a code in a file called `.dev.vars`, which Git ignores, and start
`npm run dev` again.

`src/admin-auth.js` does all of this, and leaves checking signatures to [SimpleWebAuthn](https://simplewebauthn.dev).
Sign-ins end after 30 minutes without use, after 12 hours, or when the browser closes. **Admin access**, at the bottom of
`/admin`, shows every passkey, who is signed in and what has been tried.

The Worker describes each visitor (`src/visitor.js`) and passes that to the Hub, which writes it down (`src/activity.js`).
A visit lasts while the site is open, and coming back within 30 minutes carries it on. Screen time is stricter:
`public/js/screen-time.js` counts only while the page is showing and has been touched in the last five minutes. `src/admin.js` does the adding up.
The Hub checks for an admin on every request, in `admin()` in `src/hub.js`.

`src/insights.js` works out everything on `/admin/insights`. Most of it comes from what the game needs anyway. A player came
back "after 7 days" if they were here at any time 7 days or more after joining.

## Unwanted traffic

Every public site is visited by programs looking for mistakes to use. This is what they meet here:

- **Only real pages exist.** `public/_redirects` lists the addresses that `route()` in `public/js/app.js` draws. Anything
  else, such as `/.env` or `/wp-login.php`, gets a 404. A new page has to be added in both places.
- **Requests are limited.** One connection can make 300 requests a minute to `/api` and `/ws` (`ratelimits` in
  `wrangler.jsonc`, checked in `src/worker.js` before the Hub is involved). Cloudflare counts this in each of its locations,
  so it is a brake on floods and not an exact count. Pages, scripts and styles don't count.
- **Sign-in tries are limited** to 10 for one name from one connection in 15 minutes, 100 from one connection in 15 minutes,
  and 100 for one name from everywhere in an hour. New accounts are limited to 20 an hour from one connection, and reset requests to 10.
- **Security headers** come from `public/_headers` for pages and files, and from `src/worker.js` for everything else.
- **A connection** is one IPv4 address, or one block of IPv6 addresses (`networkOf()` in `src/visitor.js`).

Firewall rules in Cloudflare's dashboard cover playrackmates.com but not the old workers.dev address. The limits above cover both.

## The old address

The game started at rackmates.rackmates.workers.dev. Opening it now sends people to the same page on playrackmates.com, still
signed in (`src/move.js`). Other requests to the old address still work, because turn alerts set up there depend on them.

To remove it later:

1. Set `workers_dev` to `false` in `wrangler.jsonc`. The old address then stops working, with any alerts set up there.
2. Delete `src/move.js`, `MOVED` in `public/shared/options.js`, and what uses them in `src/hub.js` and `public/js/app.js`.

## The dictionary

```
words.txt        ENABLE, the main list ───────┐
more-words.txt   from SCOWL, by a script ─────┼── npm run words ──► words.bin, common.bin,
extra-words.txt  added by hand or by review ──┘                     computer-avoids.json
```

The `.bin` files hold every word as a graph in which words share their beginnings and endings. That keeps them small and
lets the computer players try only letters that lead somewhere. `scripts/build-dictionary.mjs` describes the format and
`src/dictionary.js` reads it.

`npm run refused` goes through words players tried. Words accepted there work straight away through the `WORDS` store, and
are also put in `extra-words.txt` so that the next deploy includes them.

Not every word players try is real, so `add` takes only words that the dictionary in macOS confirms, and refuses the lot if
one is in doubt. `scripts/confirm.mjs` makes that call: an abbreviation, a prefix or an entry for a different word doesn't
count. After checking a word by hand, `npm run refused -- add-anyway WORD` accepts it regardless.

## The browser side

There is no framework. `h()` in `public/js/dom.js` makes elements, and always adds text as text, so a username can never
turn into HTML.

`public/js/app.js` picks a screen from the address, and each screen fills `<main>`. Three functions describe the screen
you are on: `refresh` redraws it, `reload` fetches its data again and `leaveView` cleans up after it.

`public/js/game-view.js` is the game screen. It keeps the last `state` from the server and, separately, the tiles you have
laid out but not played. `draw()` works out the whole screen from those two, and only touches squares that changed.

The site's security policy (`public/_headers`) blocks inline scripts and `style="..."` attributes. Set styles with a class,
or from JavaScript with `element.style`.

## How to change common things

| To | Do this |
|---|---|
| Add a word | `npm run refused -- add WORD` |
| Add a clock | Add it to `PACES` in `public/shared/options.js`. Games are saved with the key, so don't rename or remove one |
| Change how hard a computer is | Edit `LEVELS` in `src/computer.js`. A new level also needs a name in `LEVEL_NAMES` in `options.js` |
| Add a reaction | Add it to the **end** of `REACTIONS` in `options.js`. They are sent by position |
| Add a badge | Describe it in `public/shared/badges.js` and add its rule, under the same key, to `src/badges.js`. Players can earn it from their next finished game |
| Add an avatar picture | Draw it in `PATHS` in `public/js/icons.js` and add its name to `PICTURES` in `public/shared/avatars.js` |
| Change the database | Add a step to the end of `MIGRATIONS` in `src/migrations.js`. Never edit one that has been deployed, because it won't run again |

Run `npm test` after any change, and `npm run test:e2e` after changing the Hub, the Room or the messages between them.
