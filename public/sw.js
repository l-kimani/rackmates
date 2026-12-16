// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Shows "your turn" notifications. The push itself is empty, so ask our own site what is new.
self.addEventListener('push', (event) => event.waitUntil(show()));

async function show() {
  const windows = await self.clients.matchAll({ type: 'window' });
  if (windows.some((w) => w.focused)) return; // the open page already says so
  let turns = [];
  try { turns = (await (await fetch('/api/turns')).json()).turns ?? []; } catch { /* offline or signed out */ }
  const [first] = turns;
  await self.registration.showNotification('It’s your turn', {
    body: turns.length > 1 ? `${turns.length} games are waiting for you.` : first ? `Your game with ${first.against.join(', ')}` : 'Open Rackmates to see your games.',
    icon: '/icon-192.png',
    tag: 'turn',
    renotify: true,
    data: turns.length === 1 ? `/game/${first.code}` : '/',
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data));
});
