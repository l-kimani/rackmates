// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Talking to the server: single requests, and sockets that stay open.

/** Ask the server something: a POST if there is a body, otherwise a GET. Errors have a message fit to show the player, the `status`, and `prove` if the player has to show it's them first. */
export async function api(path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach Rackmates. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Please try again.'), { status: response.status, prove: data.prove });
  return data;
}

/** A socket that keeps itself connected until you close it or the server says goodbye for good (codes 4000+). */
export function connect(path, { onmessage, onstatus, onend }) {
  let socket;
  let stopped = false;
  let delay = 500;
  let retry;
  let lastHeard = 0;

  function open() {
    clearTimeout(retry);
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`);
    const mine = socket;
    mine.onopen = () => { delay = 500; lastHeard = Date.now(); onstatus?.(true); };
    mine.onmessage = (event) => {
      lastHeard = Date.now();
      if (event.data !== 'pong' && !stopped) onmessage(JSON.parse(event.data));
    };
    mine.onclose = (event) => {
      if (stopped || mine !== socket) return;
      if (event.code >= 4000) { stop(); onend?.(event.code, event.reason); return; }
      onstatus?.(false);
      retry = setTimeout(open, delay);
      delay = Math.min(delay * 2, 8000);
    };
  }

  const beat = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastHeard > 45_000) reopen();
    else socket.send('ping');
  }, 20_000);

  function reopen() {
    const old = socket;
    open();
    old.close();
    onstatus?.(false);
  }
  // Phones freeze background tabs, so check straight away when the player comes back.
  const wake = () => { if (!document.hidden && socket.readyState === WebSocket.CLOSED) open(); };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);

  function stop() {
    stopped = true;
    clearTimeout(retry);
    clearInterval(beat);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
  }

  open();
  return {
    send(message) {
      if (socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    },
    close() { stop(); socket.close(); },
  };
}
