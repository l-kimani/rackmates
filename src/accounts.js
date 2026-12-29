// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Ways into an account besides typing its password: Google, and a reset link sent by email. Also what a player can change
// about them. The Hub owns the database, the limits and signing in, and passes what is asked for here.
import { MOVED } from '../public/shared/options.js';
import * as Activity from './activity.js';
import { checkPassword, checkUsername, hashPassword, passwordMatches } from './auth.js';
import * as Email from './email.js';
import * as Google from './google.js';
import * as Move from './move.js';
import { Problem } from './problem.js';
import * as Tickets from './tickets.js';
import { visitorFrom } from './visitor.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PROOF_MS = 15 * MINUTE; // how long after signing in you can change how to get in
const MOST_PER_ADDRESS = 5; // accounts one reset email covers
const SLOW_DOWN = 'Too many tries. Wait 15 minutes and try again.';

export class Accounts {
  constructor(hub) { this.hub = hub; this.sql = hub.sql; this.env = hub.env; }

  /** What this copy of Rackmates has been set up for. The site hides the rest. */
  offers() { return { google: Google.isSetUp(this.env), email: Email.isSetUp(this.env) }; }

  /** Answers the requests that are about this, and returns null for any other. */
  async route(key, request, url, body, address, user) {
    const mine = () => { if (!user) throw new Problem('Sign in to do that.', 401); return user; };
    switch (key) {
      case 'POST google/start': return this.googleStart(request, url, body, address, user);
      case 'GET google/return': return this.googleReturn(request, url, user);
      case 'POST google/finish': return this.googleFinish(request, body, address);
      case 'POST forgot': return this.forgot(url, body, address);
      case 'POST reset-check': return Response.json({ name: (await this.resetFor(body.code, address)).name });
      case 'POST reset': return this.reset(request, url, body, address);
      case 'POST email-confirm': return this.confirmEmail(request, url, body, address);
      case 'GET account': return Response.json(this.account(mine()));
      case 'POST prove': return this.prove(mine(), body);
      case 'POST email': return this.setEmail(request, url, mine(), body, address);
      case 'POST password': return this.setPassword(request, url, mine(), body);
      case 'POST google/unlink': return this.googleUnlink(request, url, mine());
      default: return null;
    }
  }

  // ---------------------------------------------------------------- what an account has

  waysIn(id) { return this.hub.one('SELECT google, email FROM ways_in WHERE user_id = ?', id) ?? { google: null, email: null }; }

  account(user) {
    const id = Number(user.id);
    const { google, email } = this.waysIn(id);
    const waiting = this.hub.one("SELECT data FROM tickets WHERE kind = 'confirm' AND user_id = ? AND expires_at > ? ORDER BY expires_at DESC", id, Date.now());
    return { google: !!google, email, waiting: waiting ? JSON.parse(waiting.data) : null, password: !!this.savedPassword(id), offers: this.offers() };
  }

  savedPassword(id) { return this.hub.one('SELECT password FROM users WHERE id = ?', id).password; }

  /** Someone at a computer left signed in shouldn't be able to take the account over, so these changes need a recent sign-in. */
  needProof(user) {
    const { proved_at: at } = this.hub.one('SELECT proved_at FROM sessions WHERE token = ?', user.session) ?? { proved_at: 0 };
    if (Date.now() - at > PROOF_MS) throw new Problem('Check it’s you first.', 403, { prove: true });
  }

  proved(user) { this.sql.exec('UPDATE sessions SET proved_at = ? WHERE token = ?', Date.now(), user.session); }

  async prove(user, { password }) {
    this.hub.spend(`prove|${user.id}`, 10, 15 * MINUTE, SLOW_DOWN);
    const saved = this.savedPassword(Number(user.id));
    if (!saved || typeof password !== 'string' || password.length > 200 || !(await passwordMatches(password, saved))) throw new Problem('That isn’t your password.', 401);
    this.proved(user);
    return Response.json({});
  }

  note(request, what, user) {
    const visitor = visitorFrom(request);
    this.hub.record(() => Activity.note(this.sql, what, Number(user.id), user.session ? this.hub.deviceOf(user, visitor) : null, visitor, Date.now()));
  }

  // ---------------------------------------------------------------- Google

  /** `why` is "signin", "link" (add Google to the account you're in) or "prove" (show it's still you). */
  async googleStart(request, url, { why, to, from }, address, user) {
    if (!this.offers().google) throw new Problem('Google sign-in isn’t available yet.', 404);
    if (!['signin', 'link', 'prove'].includes(why)) throw new Problem('That request could not be read.');
    if (why !== 'signin' && !user) throw new Problem('Sign in to do that.', 401);
    if (why === 'link') this.needProof(user);
    this.hub.spend(`google|${address}`, 40, 15 * MINUTE, SLOW_DOWN);
    const trip = Google.newTrip();
    const data = { ...trip, why, to: new URL(Move.pageOf(to, url.origin)).pathname, from: typeof from === 'string' ? from.slice(0, 60) : null };
    const state = await Tickets.give(this.sql, 'google', { userId: user && why !== 'signin' ? Number(user.id) : null, data, ms: Google.TRIP_MS }, Date.now());
    return Response.json({ address: await Google.address(this.env, url.origin, state, trip) }, { headers: { 'Set-Cookie': Google.tripCookie(request, state) } });
  }

  /** Google sends the browser here. Always ends by opening one of our pages, with a word after # if there is something to say. */
  async googleReturn(request, url, user) {
    const state = url.searchParams.get('state');
    const trip = state && state === Google.codeFrom(request) ? await Tickets.take(this.sql, 'google', state, Date.now()) : null;
    const open = (page, { cookies = [], next = null } = {}) => {
      const headers = new Headers({ Location: page, 'Cache-Control': 'no-store' });
      for (const cookie of [Google.tripCookie(request, next), ...cookies]) headers.append('Set-Cookie', cookie);
      return new Response(null, { status: 302, headers });
    };
    if (!trip) return open('/#google-failed');
    const { why, to, from } = trip.data;
    const code = url.searchParams.get('code');
    if (!code) return open(`${to}#google-${url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed'}`);

    let google;
    try {
      google = await Google.whoCameBack(this.env, url.origin, code, trip.data, Date.now(), this.standIn(url, 'token'));
    } catch (error) { console.error(error); return open(`${to}#google-failed`); }
    const owner = this.hub.one('SELECT u.id, u.name, u.avatar FROM ways_in w JOIN users u ON u.id = w.user_id WHERE w.google = ?', google);

    if (why !== 'signin') {
      if (Number(user?.id) !== trip.userId) return open('/#google-failed'); // signed out, or in as someone else, on the way
      if (why === 'prove') {
        if (owner?.id !== trip.userId) return open(`${to}#google-other`);
        this.proved(user);
        return open(`${to}#google-proved`);
      }
      if (owner && owner.id !== trip.userId) return open(`${to}#google-taken`);
      this.link(trip.userId, google);
      this.note(request, 'google-linked', user);
      this.tell(url, user, 'A Google account can now sign in to it.');
      return open(`${to}#google-linked`);
    }
    if (owner) {
      const signedIn = await this.hub.openSession(request, owner, 'signin');
      return open(to, { cookies: [signedIn.headers.get('Set-Cookie')] });
    }
    const finish = await Tickets.give(this.sql, 'google-new', { data: { google, to, from }, ms: Google.TRIP_MS }, Date.now());
    return open('/finish', { next: finish });
  }

  /** Someone new from Google picks a username, or gives the password of the account they already have. */
  async googleFinish(request, { name, password, have }, address) {
    const code = Google.codeFrom(request);
    const ticket = code && await Tickets.look(this.sql, 'google-new', code, Date.now());
    if (!ticket) throw new Problem('That took too long. Go back and choose Google again.', 410);
    const { google, to, from } = ticket.data;
    let user;
    if (have) {
      user = await this.hub.checkSignIn(request, { name, password }, address);
      const linked = this.waysIn(user.id).google;
      if (linked && linked !== google) throw new Problem('That account already uses a different Google account. Sign in with its password instead.', 409);
      if (this.hub.one('SELECT 1 AS yes FROM ways_in WHERE google = ? AND user_id != ?', google, user.id)) throw new Problem('That Google account is already in use. Go back and sign in with it.', 409);
      this.link(user.id, google);
      this.note(request, 'google-linked', user);
      this.tell(new URL(request.url), user, 'A Google account can now sign in to it.');
    } else {
      const problem = checkUsername(name);
      if (problem) throw new Problem(problem);
      user = this.hub.createPlayer(request, { name, hash: '', from }, address, (id) => this.link(id, google));
    }
    await Tickets.take(this.sql, 'google-new', code, Date.now());
    const signedIn = await this.hub.openSession(request, user, have ? 'signin' : 'signup');
    const answer = Response.json({ ...(await signedIn.json()), to }, { headers: { 'Set-Cookie': signedIn.headers.get('Set-Cookie') } });
    answer.headers.append('Set-Cookie', Google.tripCookie(request, null));
    return answer;
  }

  link(id, google) {
    this.sql.exec('INSERT INTO ways_in (user_id, google) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET google = excluded.google', id, google);
  }

  googleUnlink(request, url, user) {
    this.needProof(user);
    if (!this.savedPassword(Number(user.id))) throw new Problem('Set a password first, or you won’t be able to get back in.', 409);
    this.sql.exec('UPDATE ways_in SET google = NULL WHERE user_id = ?', Number(user.id));
    this.note(request, 'google-unlinked', user);
    this.tell(url, user, 'Google can no longer sign in to it.');
    return Response.json(this.account(user));
  }

  // ---------------------------------------------------------------- email and passwords

  /** Start using an address, or stop with an empty one. The old address stays until the new one is confirmed. */
  async setEmail(request, url, user, { email }, address) {
    this.needProof(user);
    const id = Number(user.id);
    if (email === '') {
      this.tell(url, user, 'This email address was removed from it.');
      this.sql.exec('UPDATE ways_in SET email = NULL WHERE user_id = ?', id);
      this.sql.exec("DELETE FROM tickets WHERE user_id = ? AND kind IN ('confirm', 'reset')", id);
      this.note(request, 'email', user);
      return Response.json(this.account(user));
    }
    if (!this.offers().email) throw new Problem('Adding an email isn’t available yet.', 404);
    const to = Email.cleanAddress(email);
    if (!to) throw new Problem('That doesn’t look like an email address.');
    if (to === this.waysIn(id).email) throw new Problem('That address is already confirmed.');
    this.hub.spend(`mail|user|${id}`, 5, HOUR, 'Too many emails. Wait an hour and try again.');
    this.hub.spend(`mail|from|${address}`, 10, HOUR, 'Too many emails from this connection. Wait an hour and try again.');
    this.hub.spend(`mail|to|${to}`, 3, HOUR, 'Too many emails to that address. Wait an hour and try again.');
    this.hub.spend('mail|confirm', 50, DAY, 'We’ve sent all the emails we can today. Please try again tomorrow.');
    this.sql.exec("DELETE FROM tickets WHERE user_id = ? AND kind = 'confirm'", id);
    const code = await Tickets.give(this.sql, 'confirm', { userId: id, data: to, ms: DAY }, Date.now());
    try {
      await this.send(url, to, Email.confirmation(user.name, `${this.site(url)}/confirm#${code}`));
    } catch (error) {
      console.error(error);
      await Tickets.take(this.sql, 'confirm', code, Date.now());
      throw new Problem('We couldn’t send an email to that address. Check it and try again.', 502);
    }
    return Response.json(this.account(user));
  }

  async confirmEmail(request, url, { code }, address) {
    this.hub.spend(`code|${address}`, 40, 15 * MINUTE, SLOW_DOWN);
    const ticket = await Tickets.take(this.sql, 'confirm', code, Date.now());
    if (!ticket) throw new Problem('This link has been used or is too old. You can send another from your profile.', 410);
    const user = this.hub.one('SELECT id, name FROM users WHERE id = ?', ticket.userId);
    this.tell(url, user, 'Its email address was changed to a different one.');
    this.sql.exec("DELETE FROM tickets WHERE user_id = ? AND kind = 'reset'", user.id);
    this.sql.exec('INSERT INTO ways_in (user_id, email) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET email = excluded.email', user.id, ticket.data);
    this.note(request, 'email', user);
    return Response.json({ name: user.name });
  }

  /** The answer never says whether there is such an account or address, and comes back before the email is sent. */
  forgot(url, { who }, address) {
    if (!this.offers().email) throw new Problem('Resetting by email isn’t available yet.', 404);
    if (typeof who !== 'string' || !who.trim() || who.length > 254) throw new Problem('Enter your username or email address.');
    this.hub.spend(`forgot|${address}`, 10, HOUR, 'Too many tries. Wait an hour and try again.');
    this.hub.ctx.waitUntil(this.sendResets(url, who.trim().toLowerCase()).catch((error) => console.error('reset email not sent', error)));
    return Response.json({});
  }

  async sendResets(url, who) {
    const accounts = who.includes('@')
      ? this.hub.all('SELECT u.id, u.name, w.email FROM ways_in w JOIN users u ON u.id = w.user_id WHERE w.email = ? ORDER BY u.id LIMIT ?', who, MOST_PER_ADDRESS)
      : this.hub.all('SELECT u.id, u.name, w.email FROM users u JOIN ways_in w ON w.user_id = u.id WHERE u.name_key = ? AND w.email IS NOT NULL', who);
    if (!accounts.length) return;
    this.hub.spend(`mail|reset|${accounts[0].email}`, 3, HOUR, 'too many resets for one address');
    this.hub.spend('mail|resets', 40, DAY, 'the most resets for one day');
    const links = [];
    for (const { id, name } of accounts) {
      links.push({ name, link: `${this.site(url)}/reset#${await Tickets.give(this.sql, 'reset', { userId: id, ms: HOUR }, Date.now())}` });
    }
    await this.send(url, accounts[0].email, Email.resets(links));
  }

  async resetFor(code, address) {
    this.hub.spend(`code|${address}`, 40, 15 * MINUTE, SLOW_DOWN);
    const ticket = await Tickets.look(this.sql, 'reset', code, Date.now());
    if (!ticket) throw new Problem('This link has been used or is too old. Ask for a new one.', 410);
    return this.hub.one('SELECT id, name, avatar FROM users WHERE id = ?', ticket.userId);
  }

  /** Set a new password from a link, and sign in here and nowhere else. */
  async reset(request, url, { code, password }, address) {
    const user = await this.resetFor(code, address);
    const problem = checkPassword(password);
    if (problem) throw new Problem(problem);
    const hash = await hashPassword(password);
    if (!(await Tickets.take(this.sql, 'reset', code, Date.now()))) throw new Problem('This link has been used or is too old. Ask for a new one.', 410);
    this.changePassword(user.id, hash, null);
    this.note(request, 'reset', user);
    this.tell(url, user, 'Its password was changed using a link sent to this address.');
    return this.hub.openSession(request, user, 'signin');
  }

  async setPassword(request, url, user, { password }) {
    this.needProof(user);
    const problem = checkPassword(password);
    if (problem) throw new Problem(problem);
    this.changePassword(Number(user.id), await hashPassword(password), user);
    this.note(request, 'password', user);
    this.tell(url, user, 'Its password was changed.');
    return Response.json(this.account(user));
  }

  /** Every other device is signed out, in case one of them is why the password was changed. */
  changePassword(id, hash, keep) {
    const device = keep && this.hub.one('SELECT id FROM devices WHERE session = ?', keep.session)?.id;
    this.hub.ctx.storage.transactionSync(() => {
      this.sql.exec('UPDATE users SET password = ? WHERE id = ?', hash, id);
      this.sql.exec('DELETE FROM sessions WHERE user_id = ? AND token != ?', id, keep?.session ?? '');
      this.sql.exec("DELETE FROM tickets WHERE user_id = ? AND kind != 'confirm'", id);
    });
    for (const socket of this.hub.sockets(String(id))) {
      if (!device || socket.deserializeAttachment().device !== device) socket.close(4401, 'Your password was changed.');
    }
  }

  /** Let the player know about a change, at their confirmed address if they have one. Nothing waits for it. */
  tell(url, { id, name }, what) {
    const { email } = this.waysIn(Number(id));
    if (!email || !this.offers().email) return;
    this.hub.ctx.waitUntil((async () => {
      this.hub.spend('mail|notices', 10, DAY, 'the most notices for one day');
      await this.send(url, email, Email.notice(name, what, this.site(url)));
    })().catch((error) => console.error('notice not sent', error)));
  }

  send(url, to, [subject, lines]) { return Email.send(this.env, to, subject, lines, this.standIn(url, 'emails')); }

  /** The address to put in links. The old address would work, but only by way of the new one. */
  site(url) { return url.origin === MOVED.from ? MOVED.to : url.origin; }

  /** Tests on this computer talk to a pretend Google and Resend. See test/stand-ins.mjs. */
  standIn(url, path) { return url.hostname === 'localhost' && this.env.STAND_INS ? `${this.env.STAND_INS}/${path}` : undefined; }
}
