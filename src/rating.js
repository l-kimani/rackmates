// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Elo ratings. A game with more than two players counts as one match against each opponent.
export const START_RATING = 1200;
const LOWEST = 100;
const SETTLING_GAMES = 10; // ratings move faster until a player has finished this many

/**
 * @param {{rating:number, games:number, place:number}[]} players  place 1 is best; equal places are a tie
 * @returns {number[]} each player's new rating, in the same order
 */
export function newRatings(players) {
  return players.map((me, i) => {
    const swing = (me.games < SETTLING_GAMES ? 40 : 24) / (players.length - 1);
    let change = 0;
    players.forEach((other, j) => {
      if (i === j) return;
      const expected = 1 / (1 + 10 ** ((other.rating - me.rating) / 400));
      const actual = me.place < other.place ? 1 : me.place === other.place ? 0.5 : 0;
      change += swing * (actual - expected);
    });
    return Math.max(LOWEST, me.rating + Math.round(change));
  });
}
