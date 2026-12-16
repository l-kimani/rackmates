// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// A strong player for testing real games end to end.
import { bestPlay } from '../src/computer.js';
import { all } from './words.mjs';

export const findPlay = (board, rack) => bestPlay(board, rack, all, all, { prefer: (score) => score });
