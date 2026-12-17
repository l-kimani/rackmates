// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Counts the seconds Rackmates is really being looked at, page by page, and reports them every couple of minutes.
const TICK_MS = 5000;
const REPORT_SECONDS = 120;
const IDLE_MS = 5 * 60_000; // no touch, key or mouse for this long means they have walked away

/**
 * `pageNow()` names the page on screen, or gives null for one that isn't counted. `report({ seconds, playing, pages })`
 * returns whether it was sent. If not, the time is kept for the next try.
 */
export function trackScreenTime(report, pageNow) {
  const pages = new Map(); // name -> seconds not yet reported
  let lastTick = Date.now();
  let lastTouch = Date.now();
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(type, () => { lastTouch = Date.now(); }, { passive: true });
  }
  const total = () => [...pages.values()].reduce((a, b) => a + b, 0);

  function count() {
    const now = Date.now();
    // A long gap means the device was asleep, so never count more than one late tick
    const passed = Math.min(now - lastTick, 2 * TICK_MS) / 1000;
    lastTick = now;
    const page = pageNow();
    if (page && now - lastTouch <= IDLE_MS) pages.set(page, (pages.get(page) ?? 0) + passed);
  }
  function send() {
    const whole = {};
    let seconds = 0;
    for (const [page, time] of pages) {
      const n = Math.min(REPORT_SECONDS - seconds, Math.floor(time));
      if (n > 0) { whole[page] = n; seconds += n; }
    }
    if (!seconds) return;
    if (report({ seconds, playing: whole.game ?? 0, pages: whole })) {
      for (const [page, n] of Object.entries(whole)) pages.set(page, pages.get(page) - n);
    } else {
      // Signed out or offline: keep the last couple of minutes at most
      const share = Math.min(1, REPORT_SECONDS / total());
      for (const [page, time] of pages) pages.set(page, time * share);
    }
  }
  setInterval(() => {
    if (document.hidden) return;
    count();
    if (total() >= REPORT_SECONDS) send();
  }, TICK_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { count(); send(); } else lastTouch = lastTick = Date.now();
  });
  window.addEventListener('pagehide', send);
}
