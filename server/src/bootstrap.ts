import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Config } from './config';
import { APP_VERSION } from './config';
import { migrate, type MigrateResult } from './db/migrate';
import { openDb, type DB } from './db/open';
import type { Logger } from './log';
import lock from './migrations/migrations.lock.json';
import { migrations } from './migrations/index';
import { ensureStorageDirs } from './storage';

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
    return { db, paths, secret, migration };
  } catch (e) {
    db.close();
    throw e;
  }
}
