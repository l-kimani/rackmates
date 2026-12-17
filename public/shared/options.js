// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Choices shared by the server and the browser.
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** `perTurn` restarts every turn. `perGame` is each player's whole allowance: run out and you are out. */
export const PACES = {
  one: { label: '1 min a turn', perTurn: MINUTE, misses: 3 },
  turn: { label: '2 min a turn', perTurn: 2 * MINUTE, misses: 3 },
  five: { label: '5 min each', perGame: 5 * MINUTE },
  ten: { label: '10 min each', perGame: 10 * MINUTE },
  day: { label: '1 day a turn', perTurn: DAY, misses: 2, slow: true },
};

/** Custom clocks, in minutes. They are saved as "turn-90" or "each-900": the kind, then the seconds. */
export const CUSTOM = { turn: { min: 0.5, max: 60, unit: 'min a turn' }, each: { min: 1, max: 120, unit: 'min each' } };

/** The saved form of a custom clock, or null if the minutes are out of range or not in halves. */
export function customPace(kind, minutes) {
  const { min, max } = CUSTOM[kind];
  return minutes >= min && minutes <= max && Number.isInteger(minutes * 2) ? `${kind}-${minutes * 60}` : null;
}

/** The clock for a saved pace, preset or custom. Undefined if there is no such clock. */
export function clockFor(pace) {
  if (typeof pace !== 'string') return undefined;
  if (Object.hasOwn(PACES, pace)) return PACES[pace];
  const [, kind, seconds] = /^(turn|each)-([1-9]\d{1,3})$/.exec(pace) ?? [];
  if (!kind || customPace(kind, seconds / 60) !== pace) return undefined;
  const length = seconds < 60 ? `${seconds} sec` : `${seconds / 60} min`;
  return kind === 'turn'
    ? { label: `${length} a turn`, perTurn: seconds * 1000, misses: 3 }
    : { label: `${length} each`, perGame: seconds * 1000 };
}

export const LEVEL_NAMES = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
export const REACTIONS = ['👏 Nice one!', '😮 Wow!', '😅 Ouch!', '🤏 So close!', '🍀 Good luck!', '🤝 Good game!'];

/** What players can say about themselves if they want to. Changing a key loses the answers already saved under it. */
export const AGES = { under18: 'Under 18', '18-24': '18 to 24', '25-34': '25 to 34', '35-44': '35 to 44', '45-54': '45 to 54', '55+': '55 or over' };
export const GENDERS = { woman: 'Woman', man: 'Man', nonbinary: 'Non-binary', other: 'Another gender' };

/** The pages screen time is counted on. */
export const PAGES = { game: 'Games', home: 'Home', leaderboard: 'Leaderboard', profile: 'Profiles', other: 'Other pages' };

/** How long addresses, devices and visits are kept. The privacy page promises this, and src/activity.js does the deleting. */
export const KEEP_ACTIVITY_DAYS = 90;
