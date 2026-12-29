// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Getting into an account other than by typing its password, and changing how you get in. The server's side is src/accounts.js.
import { ask, confirmAction, h, picker, svg, toast } from './dom.js';
import { api } from './net.js';

/** Google's own logo and wording, which its rules say must not be changed. `from` is how a new player found the site. */
export function googleButton({ why = 'signin', to = location.pathname, from, label = 'Continue with Google' } = {}) {
  const logo = svg('svg', { viewBox: '0 0 48 48', width: 20, height: 20, 'aria-hidden': 'true' }, ...[
    ['#EA4335', 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'],
    ['#4285F4', 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'],
    ['#FBBC05', 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'],
    ['#34A853', 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'],
  ].map(([fill, d]) => svg('path', { fill, d })));
  const button = h('button.google', { type: 'button', onclick: async () => {
    button.disabled = true;
    try { location.assign((await api('google/start', { why, to, from })).address); } catch (error) { toast(error.message); button.disabled = false; }
  } }, logo, h('span', label));
  window.addEventListener('pageshow', () => { button.disabled = false; }); // came back with the browser's back button
  return button;
}

const NOTES = {
  'google-failed': 'Google sign-in didn’t work. Please try again.',
  'google-cancelled': 'Google sign-in was cancelled.',
  'google-linked': 'Google is linked. You can sign in with it from now on.',
  'google-taken': 'That Google account is already linked to another Rackmates account.',
  'google-other': 'That isn’t the Google account linked here.',
  'google-proved': 'Thanks, that’s you. You can make your change now.',
};
/** Coming back from Google leaves a word after the # in the address. Show what it means and take it away. */
export function showNote() {
  const note = NOTES[location.hash.slice(1)];
  if (!note) return;
  history.replaceState(null, '', location.pathname);
  toast(note, { ms: 7000 });
}

/** A form that shows its own errors. `send` does the work, and the button is only pressed once at a time. */
function form(title, parts, label, send) {
  const problem = h('p.problem', { role: 'alert' });
  const button = h('button.primary.big', { type: 'submit' }, label);
  return h('form.card.narrow', { onsubmit: async (event) => {
    event.preventDefault();
    button.disabled = true;
    problem.textContent = '';
    try { await send(); } catch (error) { problem.textContent = error.message; }
    button.disabled = false;
  } }, title && h('h1', title), parts, problem, button);
}
const newPassword = (label = 'New password') => {
  const input = h('input', { name: 'password', type: 'password', autocomplete: 'new-password', maxlength: 200, required: true });
  return [input, h('label', label, input, h('small', 'At least 8 characters.'))];
};
const home = () => h('a', { href: '/', 'data-link': true }, 'Back to home');

/** Someone new from Google picks a username, or links the account they already have. */
export function finishView(main, app) {
  document.title = 'Nearly there · Rackmates';
  let have = false;
  const draw = (typed = '') => {
    const name = h('input', { name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', maxlength: 16, required: true, value: typed });
    const password = h('input', { name: 'password', type: 'password', autocomplete: 'current-password', maxlength: 200, required: true });
    main.replaceChildren(form('Nearly there', [
      picker('Have you played here before?', 'have', [[false, 'I’m new'], [true, 'I have an account']], have, (value) => {
        have = value;
        draw(name.value);
        main.querySelector('input[name=have]:checked').focus();
      }),
      h('label', have ? 'Your username' : 'Pick a username', name, !have && h('small', '3 to 16 letters, numbers or underscores. It’s yours alone.')),
      have && h('label', 'Your password', password, h('small', 'Just this once, to link your account to Google.')),
    ], have ? 'Link and sign in' : 'Create account', async () => {
      const { user, to } = await api('google/finish', { have, name: name.value.trim(), ...(have && { password: password.value }) });
      app.signedIn(user);
      app.go(to);
    }), h('p.center', home()));
  };
  draw();
}

export function forgotView(main, app) {
  document.title = 'Reset your password · Rackmates';
  const who = h('input', { name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', maxlength: 254, required: true });
  main.replaceChildren(app.offers.email ? form('Reset your password', [
    h('p', 'We’ll email you a link, if you’ve added an email address to your account.'),
    h('label', 'Username or email', who),
  ], 'Send the link', async () => {
    await api('forgot', { who: who.value });
    main.replaceChildren(h('section.card.narrow', h('h1', 'Check your email'),
      h('p', 'If that account has a confirmed email address, a link is on its way. It works for an hour.'),
      h('p.muted', 'Nothing after a few minutes? Look in your spam folder.'), home()));
  }) : h('section.card.narrow', h('h1', 'Reset your password'), h('p', 'Resetting by email isn’t available yet.'), home()),
  app.offers.google && h('div.narrow.or', h('p.muted', 'If your account is linked to Google, you don’t need your password.'), googleButton({ to: '/' })));
}

export async function resetView(main, app) {
  document.title = 'New password · Rackmates';
  const code = location.hash.slice(1);
  main.replaceChildren(h('p.loading', 'Loading…'));
  try {
    const { name } = await api('reset-check', { code });
    if (location.pathname !== '/reset') return;
    const [password, label] = newPassword();
    main.replaceChildren(form(`New password for ${name}`, [
      h('input', { type: 'text', name: 'username', autocomplete: 'username', value: name, hidden: true }), // for password managers
      label, h('p.muted', 'You’ll be signed out on every other device.'),
    ], 'Save and sign in', async () => {
      const { user } = await api('reset', { code, password: password.value });
      app.signedIn(user);
      app.go('/');
      toast('Your new password is saved.');
    }));
  } catch (error) { main.replaceChildren(problemCard(error.message, h('a', { href: '/forgot', 'data-link': true }, 'Ask for a new link'))); }
}
const problemCard = (message, ...rest) => h('section.card.narrow', h('p.problem', { role: 'alert' }, message), ...rest);

/** Needs a press, because some mail programs open links by themselves. */
export function confirmView(main) {
  document.title = 'Confirm your email · Rackmates';
  main.replaceChildren(form('Confirm your email', [h('p', 'You’ll be able to use it to reset your password.')], 'Confirm', async () => {
    const { name } = await api('email-confirm', { code: location.hash.slice(1) });
    main.replaceChildren(h('section.card.narrow', h('h1', 'All done'), h('p', `Your email is confirmed for ${name}.`), home()));
  }));
}

/** The part of your own profile about how you sign in. */
export function accountCard() {
  const card = h('section.card', h('h2', 'Signing in'), h('p.loading', 'Loading…'));
  const small = (label, onclick) => h('button.small', { type: 'button', onclick }, label);
  const item = (title, text, ...buttons) => h('li', h('div.grow', h('b', title), h('div.muted', text)), h('div.row', buttons));
  let account;

  /** Make a change, checking first that it's really them if the server wants that. Resolves with whether it was made. */
  async function change(path, body, done) {
    try {
      const answer = await api(path, body);
      if (answer.address) { location.assign(answer.address); return true; }
      draw(answer);
      toast(done);
      return true;
    } catch (error) {
      if (!error.prove) throw error;
      return (await prove()) ? change(path, body, done) : false;
    }
  }
  const press = (...args) => change(...args).catch((error) => toast(error.message));

  const prove = () => ask('Check it’s you', (done) => {
    const password = h('input', { name: 'password', type: 'password', autocomplete: 'current-password', maxlength: 200, required: true });
    return [
      account.password && form(null, [h('label', 'Your password', password)], 'Continue', async () => { await api('prove', { password: password.value }); done(true); }),
      account.google && account.offers.google && googleButton({ why: 'prove' }),
      h('div.row.end', h('button', { type: 'button', onclick: () => done(false) }, 'Cancel')),
    ].filter(Boolean);
  });

  const askEmail = () => ask(account.email ? 'Change your email' : 'Add an email', (done) => {
    const email = h('input', { name: 'email', type: 'email', autocomplete: 'email', maxlength: 254, required: true });
    return [form(null, [h('label', 'Email', email, h('small', 'Only used to reset your password and to tell you about changes to your account.'))],
      'Send a confirmation', async () => { if (await change('email', { email: email.value }, 'Check your email for a link to confirm it.')) done(); }),
    h('div.row.end', h('button', { type: 'button', onclick: () => done() }, 'Cancel'))];
  });
  const askPassword = () => ask(account.password ? 'Change your password' : 'Set a password', (done) => {
    const [password, label] = newPassword();
    return [form(null, [label, h('p.muted', 'You’ll be signed out on every other device.')], 'Save', async () => {
      if (await change('password', { password: password.value }, 'Your new password is saved.')) done();
    }), h('div.row.end', h('button', { type: 'button', onclick: () => done() }, 'Cancel'))];
  });
  const removeEmail = async () => {
    if (await confirmAction('Remove your email?', 'You won’t be able to reset your password by email.', 'Remove')) press('email', { email: '' }, 'Your email is removed.');
  };
  const unlink = async () => {
    if (await confirmAction('Unlink Google?', 'You’ll sign in with your username and password only.', 'Unlink')) press('google/unlink', {}, 'Google is unlinked.');
  };

  function draw(fresh) {
    account = fresh;
    const { google, email, waiting, password, offers } = account;
    card.replaceChildren(h('h2', 'Signing in'), h('ul.ways', [
      item('Password', password ? 'Set' : 'Not set. You sign in with Google.', small(password ? 'Change' : 'Set a password', askPassword)),
      (google || offers.google) && item('Google', google ? 'Linked' : 'Not linked',
        google ? password && small('Unlink', unlink) : small('Link Google', () => press('google/start', { why: 'link', to: location.pathname }))),
      (email || offers.email) && item('Email', [email ?? (waiting ? '' : 'None. Add one so that you can reset a forgotten password.'),
        waiting && h('div', `Waiting for you to confirm ${waiting}. Check your email.`)],
      offers.email && small(email || waiting ? 'Change' : 'Add email', askEmail), email && small('Remove', removeEmail)),
    ].filter(Boolean)));
  }
  api('account').then(draw).catch((error) => card.replaceChildren(h('h2', 'Signing in'), h('p.problem', error.message)));
  return card;
}
