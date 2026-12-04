/**
 * Operator CLI (run inside the container):
 *   node dist/cli.js migrate --status     show schema version and pending migrations
 *   node dist/cli.js migrate --dry-run    migrate a temporary copy of the database and report
 *   node dist/cli.js backup               write a consistent backup to DATA_DIR/backups
 *   node dist/cli.js purge-plaintext-backups   delete backups written before encryption at rest (they hold plaintext)
 *
 * There is deliberately no command to reset a survey's admin access: survey data is encrypted with keys derived from
 * the admin link, so the server operator can neither read it nor take a survey over. A lost admin link + PIN cannot
 * be recovered.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION } from './config';
import { dataPaths } from './bootstrap';
import { migrate, migrationStatus, vacuumInto } from './db/migrate';
import { purgePlaintextBackups } from './jobs/maintenance';
import { openDb } from './db/open';
import lock from './migrations/migrations.lock.json';
import { migrations } from './migrations/index';

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const dataDir = process.env.DATA_DIR || '/data';
const paths = dataPaths(dataDir);
const [cmd, ...args] = process.argv.slice(2);

function requireDb() {
  if (!existsSync(paths.dbPath)) fail(`No database at ${paths.dbPath}`);
  return openDb(paths.dbPath);
}

switch (cmd) {
  case 'migrate': {
    const db = requireDb();
    if (args.includes('--status')) {
      console.log(JSON.stringify({ app: APP_VERSION, ...migrationStatus(db, migrations) }, null, 2));
      break;
    }
    if (args.includes('--dry-run')) {
      const dir = mkdtempSync(join(tmpdir(), 'matwa-dryrun-'));
      const copy = join(dir, 'copy.db');
      try {
        vacuumInto(db, copy);
        const c = openDb(copy);
        const res = migrate(c, {
          migrations,
          lock: lock.migrations as Record<string, string>,
          dbPath: null,
          backupDir: null,
          appVersion: APP_VERSION,
        });
        c.close();
        console.log(JSON.stringify({ ok: true, ...res }, null, 2));
      } catch (e) {
        console.log(JSON.stringify({ ok: false, error: (e as Error).message }, null, 2));
        process.exitCode = 1;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      break;
    }
    fail('Usage: migrate --status | --dry-run   (migrations run automatically at server start)');
    break;
  }
  case 'backup': {
    const db = requireDb();
    const target = join(paths.backupDir, `manual-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    vacuumInto(db, target);
    console.log(target);
    break;
  }
  case 'purge-plaintext-backups': {
    const db = requireDb();
    const removed = purgePlaintextBackups(db, paths.backupDir, Date.now(), 0);
    console.log(JSON.stringify({ removed }, null, 2));
    break;
  }
  default:
    fail('Commands: migrate --status | migrate --dry-run | backup | purge-plaintext-backups');
}
