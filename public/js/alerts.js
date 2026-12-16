// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Turn alerts: asks the browser for permission and tells the server where to send them.
import { api } from './net.js';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const iPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const current = async () => (supported ? (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null);

/** "on", "off", "blocked" (in browser settings), "install" (iPhone needs the Home Screen app first) or "none". */
export async function alertState() {
  if (!supported) return iPhone ? 'install' : 'none';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && (await current()) ? 'on' : 'off';
}

export async function turnOnAlerts() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are off for this site. You can allow them in your browser’s settings.');
  await navigator.serviceWorker.register('/sw.js');
  const registration = await navigator.serviceWorker.ready;
  const { key } = await api('push-key');
  let subscription;
  try {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch {
    throw new Error('This browser would not set up notifications. Try another browser.');
  }
  await api('push', { endpoint: subscription.endpoint, on: true });
}

export async function turnOffAlerts() {
  const subscription = await current().catch(() => null);
  if (!subscription) return;
  await api('push', { endpoint: subscription.endpoint, on: false }).catch(() => {});
  await subscription.unsubscribe().catch(() => {});
}
