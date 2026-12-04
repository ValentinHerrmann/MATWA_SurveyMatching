import type { DB } from './open';

/** Normalised, order-independent description of the database schema. */
export function describeSchema(db: DB): unknown {
  const objects = db
    .prepare(
      "SELECT type, name, tbl_name AS tbl, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all() as { type: string; name: string; tbl: string; sql: string | null }[];
  return objects.map((o) => {
    const base: Record<string, unknown> = {
      type: o.type,
      name: o.name,
      tbl: o.tbl,
      sql: o.sql ? normalizeSql(o.sql) : null,
    };
    if (o.type === 'table') {
      base.columns = db.prepare(`PRAGMA table_xinfo(${quoteIdent(o.name)})`).all();
      base.foreignKeys = db.prepare(`PRAGMA foreign_key_list(${quoteIdent(o.name)})`).all();
      base.indexes = (db.prepare(`PRAGMA index_list(${quoteIdent(o.name)})`).all() as { name: string }[])
        .map((ix) => ({ ...ix, columns: db.prepare(`PRAGMA index_xinfo(${quoteIdent(ix.name)})`).all() }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    return base;
  });
}

/**
 * Collapse whitespace and drop quoting around identifiers, so a table rebuilt via the 12-step procedure
 * (whose stored SQL becomes `CREATE TABLE "x"`) compares equal to the original DDL.
 */
export function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').replace(/"(\w+)"/g, '$1').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}
