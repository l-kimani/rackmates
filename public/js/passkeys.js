// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Asking the browser to add or use a passkey. The server sends and expects bytes as base64url text.

const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const listed = (credentials = []) => credentials.map((c) => ({ ...c, id: bytes(c.id) }));

export const canUsePasskeys = () => !!(window.PublicKeyCredential && navigator.credentials);

export async function addPasskey(options) {
  const made = await asked(() => navigator.credentials.create({ publicKey: {
    ...options, challenge: bytes(options.challenge), user: { ...options.user, id: bytes(options.user.id) }, excludeCredentials: listed(options.excludeCredentials),
  } }));
  const { clientDataJSON, attestationObject } = made.response;
  return answer(made, { clientDataJSON: text(clientDataJSON), attestationObject: text(attestationObject), transports: made.response.getTransports?.() ?? [] });
}

export async function usePasskey(options) {
  const used = await asked(() => navigator.credentials.get({ publicKey: {
    ...options, challenge: bytes(options.challenge), allowCredentials: listed(options.allowCredentials),
  } }));
  const { clientDataJSON, authenticatorData, signature } = used.response;
  return answer(used, { clientDataJSON: text(clientDataJSON), authenticatorData: text(authenticatorData), signature: text(signature) });
}

const answer = ({ rawId }, response) => ({ id: text(rawId), rawId: text(rawId), type: 'public-key', clientExtensionResults: {}, response });

/** Browsers' own messages for these are hard to follow, and cancelling is not told apart from having no passkey. */
async function asked(ask) {
  try {
    const credential = await ask();
    if (credential) return credential;
  } catch (error) {
    if (error.name === 'InvalidStateError') throw new Error('This device or password manager already has an admin passkey. Sign in with it instead.');
    if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') throw new Error('Your browser couldn’t use a passkey here. Try another browser or device.');
  }
  throw new Error('No passkey was used. Try again when you’re ready.');
}
