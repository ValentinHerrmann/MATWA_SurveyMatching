// FROZEN helper (v1). Never change; copy to lib/v2/ if behaviour must change.
import type { MigrationDb } from '../../types';

export interface RebuildSpec {
  /** Existing table name. */
  table: string;
  /** Full CREATE TABLE statement for the new table, using the name `new_<table>`. */
  createSql: string;
  /** Comma-separated target column list for the INSERT. */
  columns: string;
  /** SELECT expression list producing values for `columns` from the old table. */
  select: string;
  /** CREATE INDEX / CREATE TRIGGER statements to recreate afterwards. */
  after?: string[];
}

/**
 * SQLite's 12-step "generalized ALTER TABLE" procedure (https://sqlite.org/lang_altertable.html#otheralter).
 * Must run with foreign_keys=OFF (the migrator guarantees this). With foreign keys ON, DROP TABLE performs an
 * implicit DELETE which would fire ON DELETE CASCADE and wipe child tables.
 */
export function rebuildTable(db: MigrationDb, spec: RebuildSpec): void {
  const fk = db.pragma('foreign_keys', { simple: true });
  if (fk !== 0) throw new Error('rebuildTable requires foreign_keys=OFF');
  const tmp = `new_${spec.table}`;
  if (!spec.createSql.includes(tmp)) throw new Error(`createSql must create table ${tmp}`);
  db.exec(spec.createSql);
  db.exec(`INSERT INTO ${tmp} (${spec.columns}) SELECT ${spec.select} FROM ${spec.table}`);
  db.exec(`DROP TABLE ${spec.table}`);
  db.exec(`ALTER TABLE ${tmp} RENAME TO ${spec.table}`);
  for (const stmt of spec.after ?? []) db.exec(stmt);
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length > 0) throw new Error(`Foreign key violations after rebuilding ${spec.table}`);
}
