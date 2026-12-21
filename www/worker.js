// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Sends www.playrackmates.com to playrackmates.com, keeping the rest of the address. It is a Worker of its own so that the
// game has one address: sign-ins and passkeys belong to the address they were made on.
export default {
  fetch(request) {
    const url = new URL(request.url);
    url.protocol = 'https:';
    url.port = '';
    url.hostname = url.hostname.replace(/^www\./, '');
    return new Response(null, { status: 301, headers: { Location: url.href, 'Strict-Transport-Security': 'max-age=31536000' } });
  },
};
