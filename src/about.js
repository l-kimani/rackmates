// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// How a player found Rackmates.

/** `from` is sent by the browser at sign-up: "invite", or the name of the site that had the link. Never a whole address. */
export function cameFrom(sql, userId, from, host) {
  const site = typeof from === 'string' ? from.toLowerCase().replace(/^www\./, '') : '';
  const known = site === 'invite' || (/^(?=.{4,60}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site) && site !== host) ? site : 'direct';
  sql.exec('INSERT OR IGNORE INTO about (user_id, came_from) VALUES (?, ?)', userId, known);
}
