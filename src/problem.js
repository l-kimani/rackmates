// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

/** Something the person can put right. Its message is shown to them; any other error becomes a plain "went wrong". */
export class Problem extends Error {
  /** `more` goes to the browser along with the message. */
  constructor(message, status = 400, more = {}) { super(message); this.status = status; this.more = more; }
}
