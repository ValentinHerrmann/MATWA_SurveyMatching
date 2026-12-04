import type BetterSqlite3 from 'better-sqlite3';

/** The database handle passed to migrations. Migrations must be synchronous. */
export type MigrationDb = BetterSqlite3.Database;

export interface Migration {
  id: number;
  name: string;
  up(db: MigrationDb): void;
}
