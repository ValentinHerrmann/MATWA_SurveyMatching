/**
 * Regenerates src/migrations/migrations.lock.json and schema.snapshot.json.
 * Existing entries are NEVER rewritten: if a locked file's hash changed, this script fails.
 * Usage: pnpm --filter ./server run migrations:lock
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { migrations } from '../src/migrations/index';
import { applyPragmas } from '../src/db/open';
import { migrate } from '../src/db/migrate';
import { describeSchema } from '../src/db/schema';

const migDir = fileURLToPath(new URL('../src/migrations/', import.meta.url));
const fixDir = fileURLToPath(new URL('../test/fixtures/db/', import.meta.url));
const lockPath = `${migDir}migrations.lock.json`;
const snapPath = `${migDir}schema.snapshot.json`;

export const sha = (s: string) => createHash('sha256').update(s.replace(/\r\n/g, '\n')).digest('hex');

const old = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')) : { migrations: {}, fixtures: {} };
const lock = { migrations: { ...old.migrations } as Record<string, string>, fixtures: { ...old.fixtures } as Record<string, string>, head: 0, schemaSha: '' };

const files = readdirSync(migDir).filter((f) => /^\d{4}_.+\.ts$/.test(f)).sort();
for (const f of files) {
  const id = String(Number(f.slice(0, 4)));
  const h = sha(readFileSync(migDir + f, 'utf8'));
  if (lock.migrations[id] && lock.migrations[id] !== h) {
    console.error(`Migration ${f} changed after being locked. Released migrations are immutable. Revert it and add a new migration.`);
    process.exit(1);
  }
  lock.migrations[id] = h;
}
if (existsSync(fixDir)) {
  for (const f of readdirSync(fixDir).filter((x) => /^v\d+\.(sql|expect\.json)$/.test(x)).sort()) {
    const h = sha(readFileSync(fixDir + f, 'utf8'));
    if (lock.fixtures[f] && lock.fixtures[f] !== h) {
      console.error(`Fixture ${f} changed after being locked. Fixtures are immutable.`);
      process.exit(1);
    }
    lock.fixtures[f] = h;
  }
}
const db = new Database(':memory:');
applyPragmas(db);
migrate(db, { migrations, lock: lock.migrations, dbPath: null, backupDir: null, appVersion: 'lock' });
const schema = JSON.stringify(describeSchema(db), null, 2) + '\n';
writeFileSync(snapPath, schema);
lock.head = migrations.length;
lock.schemaSha = sha(schema);
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
console.log(`Locked ${files.length} migrations, ${Object.keys(lock.fixtures).length} fixtures, head v${lock.head}.`);
