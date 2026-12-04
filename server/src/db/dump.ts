import type { DB } from './open';
import { quoteIdent } from './schema';

function literal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toPrecision(17);
  if (typeof v === 'bigint') return v.toString();
  if (Buffer.isBuffer(v)) return `X'${v.toString('hex')}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

/**
 * Deterministic SQL dump of a whole database (schema + data + user_version).
 * Used for committed migration fixtures; loadDump() restores it.
 */
export function dumpDatabase(db: DB): string {
  const out: string[] = [];
  const version = db.pragma('user_version', { simple: true }) as number;
  out.push('-- matwa-survey fixture dump. DO NOT EDIT: regenerate with `pnpm db:fixture`.');
  out.push(`PRAGMA user_version = ${version};`);
  const objects = db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid")
    .all() as { type: string; name: string; sql: string }[];
  const tables = objects.filter((o) => o.type === 'table');
  for (const t of tables) out.push(`${t.sql};`);
  for (const t of tables) {
    const cols = (db.prepare(`PRAGMA table_xinfo(${quoteIdent(t.name)})`).all() as { name: string; hidden: number }[])
      .filter((c) => c.hidden === 0)
      .map((c) => c.name);
    const pk = (db.prepare(`PRAGMA table_info(${quoteIdent(t.name)})`).all() as { name: string; pk: number }[])
      .filter((c) => c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((c) => quoteIdent(c.name));
    const order = pk.length ? pk.join(', ') : 'rowid';
    const rows = db
      .prepare(`SELECT ${cols.map(quoteIdent).join(', ')} FROM ${quoteIdent(t.name)} ORDER BY ${order}`)
      .raw()
      .all() as unknown[][];
    for (const r of rows) {
      out.push(`INSERT INTO ${quoteIdent(t.name)} (${cols.map(quoteIdent).join(', ')}) VALUES (${r.map(literal).join(', ')});`);
    }
  }
  const hasSeq = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get();
  if (hasSeq) {
    const seq = db.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all() as { name: string; seq: number }[];
    for (const s of seq) out.push(`INSERT INTO sqlite_sequence (name, seq) VALUES (${literal(s.name)}, ${s.seq});`);
  }
  for (const o of objects.filter((x) => x.type !== 'table')) out.push(`${o.sql};`);
  return out.join('\n') + '\n';
}

/** Load a dump produced by dumpDatabase() into an empty database. */
export function loadDump(db: DB, sql: string): void {
  db.pragma('foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(sql);
    db.exec('COMMIT');
  } finally {
    if (db.inTransaction) db.exec('ROLLBACK');
    db.pragma('foreign_keys = ON');
  }
}
