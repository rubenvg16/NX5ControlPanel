// Backend seam: the stores talk to a DatabaseSync-shaped object. Besides node:sqlite
// this can be the Durable Object adapter (src/do-sqlite.mjs), which cannot run
// BEGIN/COMMIT/ROLLBACK or PRAGMA statements.

/**
 * Runs `work` atomically and returns its result; a throw rolls everything back.
 * An adapter provides `db.transaction(work)`; plain DatabaseSync uses BEGIN IMMEDIATE.
 * `work` must be synchronous and transactions must not be nested.
 */
export function transaction(db, work) {
  if (typeof db.transaction === 'function') return db.transaction(work);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Column names of a table, empty when it does not exist (works on every backend, unlike PRAGMA table_info). */
export function columnsOf(db, table) {
  return new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
}

/**
 * Records the task schema level where PRAGMA is allowed (node:sqlite), so an older build that
 * still reads PRAGMA user_version can open an upgraded file. Durable Objects skip it.
 */
export function recordSchemaVersion(db, version) {
  if (db.foreignKeysAlwaysOn) return;
  // Write only when lower: no write on ordinary starts, and a newer build's version is kept.
  if (db.prepare('PRAGMA user_version').get().user_version < version) db.exec(`PRAGMA user_version = ${Number(version)}`);
}

/** Foreign keys are always on in Durable Objects, where PRAGMA is not authorized. */
export function enforceForeignKeys(db) {
  if (!db.foreignKeysAlwaysOn) db.exec('PRAGMA foreign_keys = ON');
}
