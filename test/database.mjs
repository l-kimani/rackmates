// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// An empty, up-to-date database in memory that answers like a Durable Object's.
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/migrations.js';

export function openDatabase() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(query, ...args) {
      if (!args.length && !/^\s*SELECT/i.test(query)) { db.exec(query); return { toArray: () => [] }; }
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  };
  migrate(sql, 0);
  return sql;
}
