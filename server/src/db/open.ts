import Database from 'better-sqlite3';

export type DB = Database.Database;

/** Pragmas applied on every connection. Asserted by tests. */
export function applyPragmas(db: DB): void {
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('legacy_alter_table = OFF');
}

export function openDb(path: string): DB {
  const db = new Database(path);
  applyPragmas(db);
  return db;
}

/** Run fn inside BEGIN IMMEDIATE ... COMMIT (serialises writers; safe for quota checks). */
export function immediate<T>(db: DB, fn: () => T): T {
  return db.transaction(fn).immediate();
}
