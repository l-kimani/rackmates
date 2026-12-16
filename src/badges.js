// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Decides which badges a finished game earned. Runs after the game and the player's record have been saved.

/** `bestWord`, `allSeven` and `beatHard` come from the game itself. Returns the badges that are new. */
export function award(sql, userId, code, { bestWord = 0, allSeven = false, beatHard = false } = {}) {
  const all = (query, ...args) => sql.exec(query, ...args).toArray();
  const [me] = all('SELECT * FROM users WHERE id = ?', userId);
  const [game] = all('SELECT * FROM games WHERE code = ?', code);
  const [mine] = all('SELECT * FROM seats WHERE user_id = ? AND code = ?', userId, code);
  const others = all('SELECT * FROM seats WHERE user_id != ? AND code = ?', userId, code);
  const wonRated = !!game.counted && mine.outcome === 'win';
  const before = (seat) => seat.rating - seat.rating_change;
  const lastThree = wonRated ? all(
    `SELECT s.outcome FROM seats s JOIN games g ON g.code = s.code
     WHERE s.user_id = ? AND g.counted = 1 AND g.finished_at <= ? ORDER BY g.finished_at DESC LIMIT 3`, userId, game.finished_at,
  ) : [];
  const earned = {
    'first-win': me.wins >= 1,
    'all-seven': allSeven,
    'big-word': Math.max(bestWord, me.best_word_score) >= 50,
    'club-300': me.best_game >= 300,
    'hat-trick': lastThree.length === 3 && lastThree.every((s) => s.outcome === 'win'),
    'giant-killer': wonRated && others.some((o) => before(o) - before(mine) >= 100),
    'table-topper': wonRated && others.length === 3,
    machine: beatHard,
    regular: me.games >= 10,
    'old-hand': me.games >= 50,
    climber: me.rating >= 1300,
    summit: me.rating >= 1500,
  };
  return Object.keys(earned).filter((badge) => earned[badge]
    && all('INSERT OR IGNORE INTO badges VALUES (?, ?, ?, ?) RETURNING badge', userId, badge, code, game.finished_at).length);
}
