/**
 * DatabaseSync-shaped adapter over a Durable Object `ctx.storage` (SQLite backend).
 * Covers the subset the stores use: prepare().run/get/all, exec and transaction.
 *
 * Verified in `wrangler dev`: `SELECT last_insert_rowid(), changes()` right after a
 * statement gives the same values as node:sqlite (cursor.rowsWritten also counts
 * index writes, so it is not used). Positional (?, ?NNN) bindings only.
 */
export function createDurableObjectDatabase(storage) {
  const { sql } = storage;
  const rows = (query, params) => sql.exec(query, ...params).toArray();

  return {
    foreignKeysAlwaysOn: true,
    prepare(query) {
      return {
        run(...params) {
          rows(query, params);
          const { changes, lastInsertRowid } = sql.exec('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid').one();
          return { changes, lastInsertRowid };
        },
        get: (...params) => rows(query, params)[0],
        all: (...params) => rows(query, params),
      };
    },
    exec(query) {
      sql.exec(query).toArray();
    },
    transaction(work) {
      return storage.transactionSync(work);
    },
    close() {},
  };
}
