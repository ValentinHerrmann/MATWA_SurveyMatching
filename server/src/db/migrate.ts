import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, statfsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Migration } from '../migrations/types';
import type { DB } from './open';

export type MigrationErrorCode =
  | 'DB_TOO_NEW'
  | 'HASH_MISMATCH'
  | 'MISSING_LOCK'
  | 'BAD_REGISTRY'
  | 'DISK_SPACE'
  | 'BACKUP_FAILED'
  | 'MIGRATION_FAILED'
  | 'INTEGRITY';

export class MigrationError extends Error {
  constructor(
    public readonly code: MigrationErrorCode,
    message: string,
    public readonly migrationId?: number,
  ) {
    super(message);
    this.name = 'MigrationError';
  }
}

export interface MigrateOptions {
  migrations: Migration[];
  /** migration id (as string) -> sha256 of the migration source file */
  lock: Record<string, string>;
  /** Path of the database file; null for in-memory databases (no backup). */
  dbPath: string | null;
  /** Directory for pre-migration backups; null disables backups (tests only). */
  backupDir: string | null;
  appVersion: string;
  backupKeep?: number;
  backupMaxAgeDays?: number;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export interface MigrateResult {
  from: number;
  to: number;
  applied: number[];
  backup: string | null;
}

export function getUserVersion(db: DB): number {
  return db.pragma('user_version', { simple: true }) as number;
}

export function validateRegistry(migrations: Migration[], lock: Record<string, string>): void {
  migrations.forEach((m, idx) => {
    if (m.id !== idx + 1) throw new MigrationError('BAD_REGISTRY', `Migration ids must be contiguous from 1 (got ${m.id} at ${idx})`);
    if (!lock[String(m.id)]) throw new MigrationError('MISSING_LOCK', `Migration ${m.id} has no entry in migrations.lock.json`, m.id);
  });
}

function verifyApplied(db: DB, upTo: number, lock: Record<string, string>): void {
  if (upTo === 0) return;
  const rows = db.prepare('SELECT id, sha256 FROM schema_migrations ORDER BY id').all() as { id: number; sha256: string }[];
  for (let i = 1; i <= upTo; i++) {
    const row = rows.find((r) => r.id === i);
    if (!row) throw new MigrationError('HASH_MISMATCH', `Migration ${i} is not recorded in schema_migrations`, i);
    if (row.sha256 !== lock[String(i)]) {
      throw new MigrationError(
        'HASH_MISMATCH',
        `Migration ${i} differs from the one applied to this database (applied ${row.sha256}, bundled ${lock[String(i)]}). ` +
          'Released migrations must never be edited.',
        i,
      );
    }
  }
}

function integrityOk(db: DB): boolean {
  const rows = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
  return rows.length === 1 && rows[0]?.integrity_check === 'ok';
}

function backupName(from: number, to: number, now: number): string {
  return `pre-v${from}-to-v${to}-${new Date(now).toISOString().replace(/[:.]/g, '-')}.db`;
}

/** Open a backup read-only and check integrity + expected user_version. */
export function verifyBackup(path: string, expectedVersion: number): boolean {
  let b: Database.Database | null = null;
  try {
    b = new Database(path, { readonly: true, fileMustExist: true });
    const ok = integrityOk(b);
    const v = b.pragma('user_version', { simple: true }) as number;
    return ok && v === expectedVersion;
  } catch {
    return false;
  } finally {
    b?.close();
  }
}

/** Consistent online copy via VACUUM INTO (temp name, then atomic rename). */
export function vacuumInto(db: DB, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.partial`;
  rmSync(tmp, { force: true });
  db.prepare('VACUUM INTO ?').run(tmp);
  renameSync(tmp, target);
}

export function pruneBackups(dir: string, prefix: string, keep: number, maxAgeDays: number, now: number): string[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
    .map((f) => ({ f, mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const removed: string[] = [];
  files.forEach((entry, idx) => {
    const young = now - entry.mtime < maxAgeDays * 86_400_000;
    if (idx < keep || young) return;
    rmSync(join(dir, entry.f), { force: true });
    removed.push(entry.f);
  });
  return removed;
}

function ensureFreeSpace(dbPath: string, backupDir: string): void {
  const size = existsSync(dbPath) ? statSync(dbPath).size : 0;
  const need = size * 2 + 50 * 1024 * 1024;
  mkdirSync(backupDir, { recursive: true });
  const fs = statfsSync(backupDir);
  const free = Number(fs.bavail) * Number(fs.bsize);
  if (free < need) {
    throw new MigrationError('DISK_SPACE', `Not enough free disk space for a safe migration (need ${need} bytes, have ${free})`);
  }
}

function findReusableBackup(dir: string, from: number, to: number, now: number): string | null {
  if (!existsSync(dir)) return null;
  const prefix = `pre-v${from}-to-v${to}-`;
  const candidates = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.db'))
    .map((f) => ({ p: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
    .filter((c) => now - c.mtime < 3_600_000)
    .sort((a, b) => b.mtime - a.mtime);
  for (const c of candidates) if (verifyBackup(c.p, from)) return c.p;
  return null;
}

/**
 * Bring the database to the head schema version.
 *
 * Guarantees: either all pending migrations are committed together (with user_version = head and audit rows), or
 * nothing changes. A verified backup is taken first. Refuses to run on databases from a newer version or whose
 * applied migrations differ from the bundled ones.
 */
export function migrate(db: DB, opts: MigrateOptions): MigrateResult {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const head = opts.migrations.length;
  validateRegistry(opts.migrations, opts.lock);

  const from = getUserVersion(db);
  if (from > head) {
    throw new MigrationError(
      'DB_TOO_NEW',
      `Database schema v${from} was created by a newer app version (this app supports up to v${head}). ` +
        'Use the newer image or restore a backup.',
    );
  }
  verifyApplied(db, from, opts.lock);
  if (from === head) return { from, to: head, applied: [], backup: null };

  let backup: string | null = null;
  if (opts.dbPath && opts.backupDir && from > 0) {
    ensureFreeSpace(opts.dbPath, opts.backupDir);
    backup = findReusableBackup(opts.backupDir, from, head, now());
    if (backup) {
      log('migrate.backup.reused', { backup });
    } else {
      const target = join(opts.backupDir, backupName(from, head, now()));
      try {
        vacuumInto(db, target);
      } catch (e) {
        throw new MigrationError('BACKUP_FAILED', `Pre-migration backup failed: ${(e as Error).message}`);
      }
      if (!verifyBackup(target, from)) throw new MigrationError('BACKUP_FAILED', `Backup ${target} failed verification`);
      backup = target;
      log('migrate.backup.created', { backup });
    }
  }

  const pending = opts.migrations.filter((m) => m.id > from);
  // foreign_keys cannot be changed inside a transaction; turn it off for table rebuilds.
  db.pragma('foreign_keys = OFF');
  let current: Migration | undefined;
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const m of pending) {
        current = m;
        log('migrate.apply', { id: m.id, name: m.name });
        m.up(db);
      }
      current = undefined;
      const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
      if (fkViolations.length > 0) {
        throw new MigrationError('INTEGRITY', `Foreign key violations after migration: ${JSON.stringify(fkViolations.slice(0, 5))}`);
      }
      if (!integrityOk(db)) throw new MigrationError('INTEGRITY', 'integrity_check failed after migration');
      const ins = db.prepare('INSERT INTO schema_migrations (id, name, sha256, applied_at, app_version) VALUES (?, ?, ?, ?, ?)');
      const t = now();
      for (const m of pending) ins.run(m.id, m.name, opts.lock[String(m.id)], t, opts.appVersion);
      db.pragma(`user_version = ${head}`);
      db.exec('COMMIT');
    } catch (e) {
      if (db.inTransaction) db.exec('ROLLBACK');
      if (e instanceof MigrationError) throw e;
      throw new MigrationError(
        'MIGRATION_FAILED',
        `Migration ${current ? `${current.id} (${current.name})` : 'verification'} failed: ${(e as Error).message}`,
        current?.id,
      );
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }

  if (opts.backupDir) pruneBackups(opts.backupDir, 'pre-v', opts.backupKeep ?? 5, opts.backupMaxAgeDays ?? 30, now());
  log('migrate.done', { from, to: head });
  return { from, to: head, applied: pending.map((m) => m.id), backup };
}

export function migrationStatus(db: DB, migrations: Migration[]): { current: number; head: number; pending: string[] } {
  const current = getUserVersion(db);
  return {
    current,
    head: migrations.length,
    pending: migrations.filter((m) => m.id > current).map((m) => `${m.id}_${m.name}`),
  };
}
