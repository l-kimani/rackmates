// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Sounds, made on the spot so there is nothing to download. Browsers only allow them after the first tap or key press.
const KEY = 'rackmates-sound';
let on = true;
try { on = localStorage.getItem(KEY) !== 'off'; } catch { /* storage is turned off */ }
let audio = null;

function wake() {
  const Audio = window.AudioContext;
  if (!on || !Audio) return;
  audio ??= new Audio();
  if (audio.state === 'suspended') audio.resume().catch(() => {});
}
for (const type of ['pointerup', 'keydown']) document.addEventListener(type, wake, { capture: true, passive: true });

export const soundOn = () => on;
export function setSound(value) {
  on = value;
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* lasts until the page closes */ }
  if (on) { wake(); play.tile(); }
}

/** One note that fades away. `wait` is in seconds. */
function note(pitch, wait, length, volume, shape = 'sine', slide = pitch) {
  if (!on || audio?.state !== 'running') return;
  const at = audio.currentTime + wait;
  const tone = audio.createOscillator();
  const level = audio.createGain();
  tone.type = shape;
  tone.frequency.setValueAtTime(pitch, at);
  tone.frequency.exponentialRampToValueAtTime(slide, at + length);
  level.gain.setValueAtTime(0.0001, at);
  level.gain.exponentialRampToValueAtTime(volume, at + 0.006);
  level.gain.exponentialRampToValueAtTime(0.0001, at + length);
  tone.connect(level).connect(audio.destination);
  tone.start(at);
  tone.stop(at + length + 0.02);
}

export const play = {
  /** A wooden tap, for a tile touching the board */
  tile(wait = 0, pitch = 520) { note(pitch, wait, 0.07, 0.22, 'triangle', pitch * 0.45); note(pitch * 3.1, wait, 0.025, 0.07, 'square', pitch * 2); },
  lift() { play.tile(0, 380); },
  word() { note(523, 0, 0.16, 0.12); note(784, 0.09, 0.24, 0.12); },
  turn(wait = 0) { note(659, wait, 0.35, 0.16); note(988, wait + 0.13, 0.55, 0.14); },
  no() { note(196, 0, 0.14, 0.14, 'triangle'); note(165, 0.11, 0.2, 0.14, 'triangle'); },
  pop() { note(440, 0, 0.1, 0.1, 'sine', 880); },
  win() { [523, 659, 784, 1047].forEach((pitch, k) => note(pitch, k * 0.12, 0.5, 0.15)); },
  end() { note(523, 0, 0.35, 0.12); note(392, 0.18, 0.6, 0.12); },
};
