// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// A passkey made of software, for tests. It answers as a phone or laptop would, or wrongly when told to. Works in browsers too.
const join = (...parts) => {
  const lists = parts.map((p) => (typeof p === 'number' ? [p] : typeof p === 'string' ? new TextEncoder().encode(p) : new Uint8Array(p)));
  return Uint8Array.from(lists.flatMap((l) => [...l]));
};
const sha = (data) => crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data);
export const text = (data) => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytes = (words) => Uint8Array.from(atob(words.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** ECDSA signatures leave WebCrypto as two plain numbers, and authenticators send them wrapped as DER. */
function der(signature) {
  const number = (part) => {
    let n = [...part];
    while (n.length > 1 && n[0] === 0) n = n.slice(1);
    if (n[0] & 128) n = [0, ...n];
    return [2, n.length, ...n];
  };
  const both = [...number(signature.slice(0, 32)), ...number(signature.slice(32))];
  return Uint8Array.from([48, both.length, ...both]);
}

export async function softPasskey() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { x, y } = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const id = crypto.getRandomValues(new Uint8Array(16));
  let counter = 0;
  const client = (type, challenge, origin) => new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  // Present is 1 and checked by fingerprint, face or PIN is 4
  const device = async (host, verified, extra = 0) => join(await sha(host), 1 | (verified ? 4 : 0) | extra, [0, 0, 0, counter]);
  const credential = (response) => ({ id: text(id), rawId: text(id), type: 'public-key', clientExtensionResults: {}, response });
  return {
    id: text(id),
    async create({ challenge, rp }, { origin, host = rp.id, verified = true }) {
      const key = join([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32], bytes(x), [0x22, 0x58, 32], bytes(y));
      const data = join(await device(host, verified, 64), new Uint8Array(16), [0, id.length], id, key);
      return credential({
        clientDataJSON: text(client('webauthn.create', challenge, origin)), transports: ['internal'],
        attestationObject: text(join(0xa3, 0x63, 'fmt', 0x64, 'none', 0x67, 'attStmt', 0xa0, 0x68, 'authData', [0x58, data.length], data)),
      });
    },
    async get({ challenge, rpId }, { origin, host = rpId, verified = true, count = counter + 1 }) {
      counter = count;
      const clientData = client('webauthn.get', challenge, origin);
      const data = await device(host, verified);
      const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, join(data, await sha(clientData)));
      return credential({ clientDataJSON: text(clientData), authenticatorData: text(data), signature: text(der(new Uint8Array(signed))) });
    },
  };
}
