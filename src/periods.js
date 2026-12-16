// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

/** When the current week (from Monday) or month started and will end, in UTC milliseconds. */
export function periodBounds(period, now) {
  const [y, m, d] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
  if (period === 'month') return { since: Date.UTC(y, m, 1), until: Date.UTC(y, m + 1, 1) };
  const monday = d - ((now.getUTCDay() + 6) % 7);
  return { since: Date.UTC(y, m, monday), until: Date.UTC(y, m, monday + 7) };
}
