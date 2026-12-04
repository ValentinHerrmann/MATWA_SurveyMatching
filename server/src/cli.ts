/**
 * Operator CLI (run inside the container):
 *   node dist/cli.js migrate --status     show schema version and pending migrations
 *   node dist/cli.js migrate --dry-run    migrate a temporary copy of the database and report
 *   node dist/cli.js backup               write a consistent backup to DATA_DIR/backups
 *   node dist/cli.js reset-admin <slug>   issue a new admin link + PIN for a survey (old ones stop working)
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION } from './config';
import { hashPin, randomPin, randomToken, sha256Hex } from './auth';
import { dataPaths } from './bootstrap';
import { getUserVersion, migrate, migrationStatus, vacuumInto } from './db/migrate';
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
  case 'reset-admin': {
    const slug = args[0];
    if (!slug) fail('Usage: reset-admin <slug>');
    const db = requireDb();
    if (getUserVersion(db) !== migrations.length) fail('Database is not at the current schema version; start the server first.');
    const token = randomToken();
    const pin = randomPin();
    const res = db
      .prepare(
        `UPDATE surveys SET admin_token_hash = ?, pin_hash = ?, admin_epoch = admin_epoch + 1, pin_fail_count = 0,
           pin_locked_until = NULL, updated_at = ? WHERE slug = ?`,
      )
      .run(sha256Hex(token), hashPin(pin), Date.now(), slug);
    if (res.changes !== 1) fail(`No survey with slug ${slug}`);
    db.prepare('DELETE FROM admin_sessions WHERE survey_id = (SELECT id FROM surveys WHERE slug = ?)').run(slug);
    const origin = process.env.PUBLIC_ORIGIN ?? '';
    console.log(JSON.stringify({ adminLink: `${origin}/a/${slug}#t=${token}`, pin }, null, 2));
    break;
  }
  default:
    fail('Commands: migrate --status | migrate --dry-run | backup | reset-admin <slug>');
}
