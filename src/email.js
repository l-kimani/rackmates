// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// The few emails Rackmates sends, by way of Resend. https://resend.com/docs/api-reference/emails/send-email

export const isSetUp = (env) => !!(env.RESEND_API_KEY && env.MAIL_FROM);

/** An address in the form it is saved, or null if it doesn't look like one. Only the confirmation email shows it is real. */
export function cleanAddress(text) {
  const address = typeof text === 'string' ? text.trim().toLowerCase() : '';
  return address.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(address) ? address : null;
}

/** `lines` are paragraphs. A line of { label, href } is a link. */
export async function send(env, to, subject, lines, sendAddress = 'https://api.resend.com/emails') {
  const response = await fetch(sendAddress, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'User-Agent': 'rackmates/1.0' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, ...write(lines) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Resend answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
}

export function write(lines) {
  const safe = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return {
    text: lines.map((line) => (line.href ? `${line.label}:\n${line.href}` : line)).join('\n\n'),
    html: `<div style="font:16px/1.5 sans-serif;max-width:32em">${lines.map((line) => `<p>${line.href
      ? `<a href="${safe(line.href)}">${safe(line.label)}</a>` : safe(line)}</p>`).join('')}</div>`,
  };
}

export const confirmation = (name, link) => ['Confirm your email for Rackmates', [
  `Someone, hopefully you, added this address to the Rackmates account ${name}. Confirm it and you can use it to get back in if you forget your password.`,
  { label: 'Confirm this address', href: link },
  'The link works for one day. If this wasn’t you, ignore this email and nothing will happen.',
]];

/** `accounts` is a list of { name, link }: one address can be on several accounts. */
export const resets = (accounts) => ['Reset your Rackmates password', [
  'Someone, hopefully you, asked to reset a Rackmates password.',
  ...accounts.map(({ name, link }) => ({ label: `Choose a new password for ${name}`, href: link })),
  'Each link works once, for an hour. If this wasn’t you, ignore this email. Your password hasn’t changed.',
]];

export const notice = (name, what, origin) => [`Your Rackmates account ${name}`, [
  what, 'If this was you, there’s nothing to do. If it wasn’t, reset your password now:', { label: 'Reset password', href: `${origin}/forgot` },
]];
