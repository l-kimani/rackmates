// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Counts the seconds Rackmates is really being looked at, and reports them every couple of minutes.
const TICK_MS = 5000;
const REPORT_SECONDS = 120;
const IDLE_MS = 5 * 60_000; // no touch, key or mouse for this long means they have walked away

/** `report({ seconds, playing })` returns whether it was sent. If not, the time is kept for the next try. */
export function trackScreenTime(report, isPlaying) {
  let seconds = 0;
  let playing = 0;
  let lastTick = Date.now();
  let lastTouch = Date.now();
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(type, () => { lastTouch = Date.now(); }, { passive: true });
  }

  function count() {
    const now = Date.now();
    // A long gap means the device was asleep, so never count more than one late tick
    const passed = Math.min(now - lastTick, 2 * TICK_MS) / 1000;
    lastTick = now;
    if (now - lastTouch > IDLE_MS) return;
    seconds += passed;
    if (isPlaying()) playing += passed;
  }
  function send() {
    const whole = Math.min(REPORT_SECONDS, Math.floor(seconds));
    if (!whole) return;
    const inGames = Math.min(whole, Math.round(playing));
    if (!report({ seconds: whole, playing: inGames })) {
      // Signed out or offline: keep the last couple of minutes at most
      seconds = Math.min(seconds, REPORT_SECONDS);
      playing = Math.min(playing, seconds);
      return;
    }
    seconds -= whole;
    playing = Math.max(0, playing - inGames);
  }
  setInterval(() => {
    if (document.hidden) return;
    count();
    if (seconds >= REPORT_SECONDS) send();
  }, TICK_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { count(); send(); } else lastTouch = lastTick = Date.now();
  });
  window.addEventListener('pagehide', send);
}
