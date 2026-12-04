import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Config } from './config';
import { APP_VERSION } from './config';
import { migrate, type MigrateResult } from './db/migrate';
import { openDb, type DB } from './db/open';
import type { Logger } from './log';
import lock from './migrations/migrations.lock.json';
import { migrations } from './migrations/index';
import { encryptFileSync, fromB64u, hasFileMagic, FILE_MAGIC } from './crypto';
import { ensureStorageDirs, filePath, isUuid, unlinkQuiet } from './storage';

export interface DataPaths {
  dbPath: string;
  filesDir: string;
  backupDir: string;
  secretPath: string;
}

export function dataPaths(dataDir: string): DataPaths {
  return {
    dbPath: join(dataDir, 'app.db'),
    filesDir: join(dataDir, 'files'),
    backupDir: join(dataDir, 'backups'),
    secretPath: join(dataDir, 'secret'),
  };
}

export function loadOrCreateSecret(path: string): string {
  if (existsSync(path)) {
    const s = readFileSync(path, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(s)) return s;
    throw new Error(`${path} is corrupt; expected 64 hex characters`);
  }
  const s = randomBytes(32).toString('hex');
  writeFileSync(path, s + '\n', { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return s;
}

function readHead(path: string, n: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

/**
 * Encrypt files that were stored in plaintext before migration 0002. The migration queued each file's key; a file is
 * encrypted to a temp name, renamed over the original, then its queue entry (the only plaintext copy of the key) is
 * deleted. Re-running after a crash is safe: files that already carry the encrypted-file magic are skipped.
 */
export function encryptQueuedFiles(db: DB, filesDir: string, log: Logger): number {
  const queue = db.prepare('SELECT uuid, file_key FROM file_encryption_queue ORDER BY uuid').all() as { uuid: string; file_key: string }[];
  let done = 0;
  for (const q of queue) {
    const path = isUuid(q.uuid) ? filePath(filesDir, q.uuid) : null;
    if (path && existsSync(path) && !hasFileMagic(readHead(path, FILE_MAGIC.length))) {
      const tmp = join(filesDir, '.tmp', `enc-${randomUUID()}`);
      try {
        encryptFileSync(path, tmp, fromB64u(q.file_key));
        renameSync(tmp, path);
      } catch (e) {
        unlinkQuiet(tmp);
        throw e;
      }
      done++;
    }
    db.prepare('DELETE FROM file_encryption_queue WHERE uuid = ?').run(q.uuid);
  }
  if (queue.length) log.info('files.encrypted', { files: done, queued: queue.length });
  return done;
}

/**
 * After the encryption migration: rewrite the database so no freed page still holds plaintext, and remember when that
 * happened so backups taken before can be purged (see purgePlaintextBackups).
 */
export function scrubAfterEncryption(db: DB, now: number, log: Logger, hadPlaintext: boolean, backupDir: string): void {
  db.exec('VACUUM');
  db.pragma('wal_checkpoint(TRUNCATE)');
  // Every backup that exists now was written from the plaintext schema.
  const plaintextBackups = hadPlaintext && existsSync(backupDir) ? readdirSync(backupDir).filter((f) => /\.db$/.test(f)) : [];
  const upsert = db.prepare(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
  upsert.run('plaintext_backups', JSON.stringify(plaintextBackups));
  upsert.run('encrypted_at', String(now));
  if (hadPlaintext) {
    log.warn('encryption.migrated', {
      note: 'Backups made before this upgrade contain plaintext. They are deleted automatically after PLAINTEXT_BACKUP_GRACE_DAYS; run `node dist/cli.js purge-plaintext-backups` to delete them now.',
    });
  }
}

export function initData(config: Config, log: Logger): { db: DB; paths: DataPaths; secret: string; migration: MigrateResult } {
  const paths = dataPaths(config.dataDir);
  mkdirSync(config.dataDir, { recursive: true });
  mkdirSync(paths.backupDir, { recursive: true });
  ensureStorageDirs(paths.filesDir);
  const secret = loadOrCreateSecret(paths.secretPath);
  const db = openDb(paths.dbPath);
  try {
    const migration = migrate(db, {
      migrations,
      lock: lock.migrations as Record<string, string>,
      dbPath: paths.dbPath,
      backupDir: paths.backupDir,
      appVersion: APP_VERSION,
      backupKeep: config.backupKeep,
      log: (msg, extra) => log.info(msg, extra),
    });
    encryptQueuedFiles(db, paths.filesDir, log);
    // First start on the encrypted schema (also after a crash right after the migration): scrub freed pages.
    if (!db.prepare(`SELECT 1 FROM meta WHERE key = 'encrypted_at'`).get()) scrubAfterEncryption(db, Date.now(), log, migration.from > 0, paths.backupDir);
    return { db, paths, secret, migration };
  } catch (e) {
    db.close();
    throw e;
  }
}
