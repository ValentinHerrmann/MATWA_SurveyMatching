import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { allocationStatsV1, normalizeName, publishedSnapshotV1, rawResultV1 } from '@matwa/shared';
import { migrations, HEAD } from '../../src/migrations/index';
import type { Migration } from '../../src/migrations/types';
import lock from '../../src/migrations/migrations.lock.json';
import { migrate, MigrationError, pruneBackups, verifyBackup } from '../../src/db/migrate';
import { applyPragmas, openDb, type DB } from '../../src/db/open';
import { describeSchema } from '../../src/db/schema';
import { dumpDatabase, loadDump } from '../../src/db/dump';
import { rebuildTable } from '../../src/migrations/lib/v1/rebuildTable';
import { createTestContext } from '../helpers';
import { projectAll, type FixtureExpect } from './projection';

const migDir = fileURLToPath(new URL('../../src/migrations/', import.meta.url));
const fixDir = fileURLToPath(new URL('../fixtures/db/', import.meta.url));
const sha = (s: string) => createHash('sha256').update(s.replace(/\r\n/g, '\n')).digest('hex');
const LOCK = lock.migrations as Record<string, string>;

const temps: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'matwa-mig-'));
  temps.push(d);
  return d;
}
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function memDb(): DB {
  const db = new Database(':memory:');
  applyPragmas(db);
  return db;
}

function freshHead(): DB {
  const db = memDb();
  migrate(db, { migrations, lock: LOCK, dbPath: null, backupDir: null, appVersion: 'test' });
  return db;
}

function fixtureVersions(): number[] {
  return readdirSync(fixDir)
    .map((f) => /^v(\d+)\.sql$/.exec(f))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
}

/** Load fixture vN into a file database in a fresh data dir. */
function loadFixture(version: number): { dir: string; dbPath: string } {
  const dir = tempDir();
  const dbPath = join(dir, 'app.db');
  const db = openDb(dbPath);
  loadDump(db, readFileSync(join(fixDir, `v${version}.sql`), 'utf8'));
  db.close();
  return { dir, dbPath };
}

/** Data invariants that must hold for every database at head. */
function assertInvariants(db: DB): void {
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect((db.prepare('PRAGMA integrity_check').get() as any).integrity_check).toBe('ok');
  // ranks contiguous from 1 per submission
  const ranks = db.prepare('SELECT submission_id AS s, rank FROM submission_ranks ORDER BY s, rank').all() as { s: number; rank: number }[];
  const bySub = new Map<number, number[]>();
  for (const r of ranks) bySub.set(r.s, [...(bySub.get(r.s) ?? []), r.rank]);
  for (const list of bySub.values()) expect(list).toEqual(list.map((_, i) => i + 1));
  // ranked projects belong to the same survey as the submission
  expect(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM submission_ranks r JOIN submissions s ON s.id = r.submission_id
         JOIN projects p ON p.id = r.project_id WHERE p.survey_id <> s.survey_id`,
      )
      .get(),
  ).toEqual({ n: 0 });
  // name_norm is the canonical normalisation of name
  for (const s of db.prepare('SELECT name, name_norm FROM submissions').all() as { name: string; name_norm: string }[]) {
    expect(s.name_norm).toBe(normalizeName(s.name));
  }
  // JSON documents parse with the current schemas
  for (const a of db.prepare('SELECT stats, raw_result FROM allocations').all() as { stats: string; raw_result: string | null }[]) {
    allocationStatsV1.parse(JSON.parse(a.stats));
    if (a.raw_result) rawResultV1.parse(JSON.parse(a.raw_result));
  }
  for (const s of db.prepare('SELECT status, published_snapshot, published_allocation_id FROM surveys').all() as any[]) {
    expect(s.status === 'published').toBe(s.published_snapshot !== null);
    expect(s.published_allocation_id === null).toBe(s.published_snapshot === null);
    if (s.published_snapshot) publishedSnapshotV1.parse(JSON.parse(s.published_snapshot));
  }
  // published allocations respect capacities
  const over = db
    .prepare(
      `SELECT a.project_id, COUNT(*) AS n, p.capacity FROM surveys s JOIN allocation_assignments a ON a.allocation_id = s.published_allocation_id
       JOIN projects p ON p.id = a.project_id GROUP BY s.id, a.project_id HAVING n > p.capacity`,
    )
    .all();
  expect(over).toEqual([]);
  // ready files have UUID storage keys and checksums
  for (const f of db.prepare(`SELECT uuid, sha256 FROM files WHERE status = 'ready'`).all() as any[]) {
    expect(f.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  }
}

const COUNTED_TABLES = ['surveys', 'projects', 'submissions', 'submission_ranks', 'allocations', 'allocation_assignments', 'files'];
function rowCounts(db: DB): Record<string, number> {
  return Object.fromEntries(COUNTED_TABLES.map((t) => [t, (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]));
}

// ---------------------------------------------------------------------------------------------

describe('migration registry, lock and snapshot (immutability guards)', () => {
  it('registry ids are contiguous from 1 and match file names', () => {
    const files = readdirSync(migDir).filter((f) => /^\d{4}_.+\.ts$/.test(f)).sort();
    expect(files).toHaveLength(migrations.length);
    migrations.forEach((m, i) => {
      expect(m.id).toBe(i + 1);
      expect(files[i]).toBe(`${String(m.id).padStart(4, '0')}_${m.name}.ts`);
    });
  });

  it('every migration file matches its locked sha256 (released migrations are immutable)', () => {
    const files = readdirSync(migDir).filter((f) => /^\d{4}_.+\.ts$/.test(f));
    expect(Object.keys(LOCK).sort()).toEqual(files.map((f) => String(Number(f.slice(0, 4)))).sort());
    for (const f of files) {
      expect(sha(readFileSync(join(migDir, f), 'utf8')), `${f} was modified after being locked`).toBe(LOCK[String(Number(f.slice(0, 4)))]);
    }
  });

  it('every fixture matches its locked sha256 and a fixture exists for every version', () => {
    const fixtures = readdirSync(fixDir).filter((f) => /^v\d+\.(sql|expect\.json)$/.test(f));
    expect(Object.keys(lock.fixtures).sort()).toEqual(fixtures.sort());
    for (const f of fixtures) expect(sha(readFileSync(join(fixDir, f), 'utf8')), `${f} modified`).toBe((lock.fixtures as Record<string, string>)[f]);
    expect(fixtureVersions()).toEqual(Array.from({ length: HEAD }, (_, i) => i + 1));
  });

  it('schema snapshot equals a fresh install and is locked for the current head', () => {
    const snap = readFileSync(join(migDir, 'schema.snapshot.json'), 'utf8');
    expect(JSON.stringify(describeSchema(freshHead()), null, 2) + '\n').toBe(snap);
    expect(lock.head).toBe(HEAD);
    expect(lock.schemaSha).toBe(sha(snap));
  });

  it('migrations never import application code', () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    for (const f of walk(migDir).filter((x) => x.endsWith('.ts'))) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        const spec = m[1]!;
        const allowed = spec === 'better-sqlite3' || spec.startsWith('./') || (spec.startsWith('../') && !/\.\.\/\.\.\/\.\.\//.test(spec) && !spec.includes('src/'));
        expect(allowed, `${f} imports ${spec}`).toBe(true);
        if (spec.startsWith('../')) {
          // resolved path must stay inside migrations/
          const resolved = join(f, '..', spec);
          expect(resolved.startsWith(migDir), `${f} imports outside migrations: ${spec}`).toBe(true);
        }
      }
    }
  });
});

describe('migrator behaviour', () => {
  it('fresh install reaches head, records audit rows, keeps foreign keys on, second run is a no-op', () => {
    const db = memDb();
    const r1 = migrate(db, { migrations, lock: LOCK, dbPath: null, backupDir: null, appVersion: 'test' });
    expect(r1).toMatchObject({ from: 0, to: HEAD });
    expect(db.pragma('user_version', { simple: true })).toBe(HEAD);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as any).n).toBe(HEAD);
    const r2 = migrate(db, { migrations, lock: LOCK, dbPath: null, backupDir: null, appVersion: 'test' });
    expect(r2.applied).toEqual([]);
  });

  it('applies connection pragmas', () => {
    const dir = tempDir();
    const db = openDb(join(dir, 'x.db'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(db.pragma('synchronous', { simple: true })).toBe(1);
    db.close();
  });

  it('refuses databases from a newer version', () => {
    const db = freshHead();
    db.pragma(`user_version = ${HEAD + 1}`);
    expect(() => migrate(db, { migrations, lock: LOCK, dbPath: null, backupDir: null, appVersion: 't' })).toThrow(
      expect.objectContaining({ code: 'DB_TOO_NEW' }),
    );
  });

  it('refuses when an applied migration differs from the bundled one', () => {
    const db = freshHead();
    const tampered = { ...LOCK, '1': 'f'.repeat(64) };
    expect(() => migrate(db, { migrations, lock: tampered, dbPath: null, backupDir: null, appVersion: 't' })).toThrow(
      expect.objectContaining({ code: 'HASH_MISMATCH' }),
    );
  });

  it('refuses a registry entry without a lock hash', () => {
    const extra: Migration = { id: HEAD + 1, name: 'x', up: () => {} };
    expect(() =>
      migrate(memDb(), { migrations: [...migrations, extra], lock: LOCK, dbPath: null, backupDir: null, appVersion: 't' }),
    ).toThrow(expect.objectContaining({ code: 'MISSING_LOCK' }));
  });

  it('a failing migration rolls back everything: database byte-identical in schema and data', () => {
    const { dbPath, dir } = loadFixture(HEAD);
    const db = openDb(dbPath);
    const before = dumpDatabase(db);
    const failing: Migration = {
      id: HEAD + 1,
      name: 'failing',
      up(d) {
        d.exec('CREATE TABLE half_done (x INTEGER) STRICT');
        d.exec("UPDATE surveys SET title = 'CORRUPTED'");
        d.exec('DELETE FROM submission_ranks');
        throw new Error('boom');
      },
    };
    let err: unknown;
    try {
      migrate(db, {
        migrations: [...migrations, failing],
        lock: { ...LOCK, [String(HEAD + 1)]: 'a'.repeat(64) },
        dbPath,
        backupDir: join(dir, 'backups'),
        appVersion: 't',
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MigrationError);
    expect((err as MigrationError).code).toBe('MIGRATION_FAILED');
    expect((err as MigrationError).migrationId).toBe(HEAD + 1);
    expect(dumpDatabase(db)).toBe(before);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    // a verified backup was taken before attempting
    const backups = readdirSync(join(dir, 'backups'));
    expect(backups).toHaveLength(1);
    expect(verifyBackup(join(dir, 'backups', backups[0]!), HEAD)).toBe(true);
    db.close();
  });

  it('a migration that breaks foreign keys is rejected and rolled back', () => {
    const { dbPath } = loadFixture(HEAD);
    const db = openDb(dbPath);
    const before = dumpDatabase(db);
    const bad: Migration = { id: HEAD + 1, name: 'fk', up: (d) => d.exec('DELETE FROM projects') };
    expect(() =>
      migrate(db, { migrations: [...migrations, bad], lock: { ...LOCK, [String(HEAD + 1)]: 'b'.repeat(64) }, dbPath: null, backupDir: null, appVersion: 't' }),
    ).toThrow(expect.objectContaining({ code: 'INTEGRITY' }));
    expect(dumpDatabase(db)).toBe(before);
    db.close();
  });

  it('a table rebuild via rebuildTable keeps child rows (FK cascade not triggered) and passes all checks', () => {
    const { dbPath, dir } = loadFixture(HEAD);
    const db = openDb(dbPath);
    const countsBefore = rowCounts(db);
    const rebuild: Migration = {
      id: HEAD + 1,
      name: 'rebuild_projects',
      up(d) {
        const cols = d.prepare('PRAGMA table_info(projects)').all() as { name: string }[];
        const names = cols.map((c) => c.name).join(', ');
        const orig = (d.prepare("SELECT sql FROM sqlite_master WHERE name = 'projects'").get() as { sql: string }).sql;
        rebuildTable(d, {
          table: 'projects',
          createSql: orig.replace(/CREATE TABLE "?projects"?/, 'CREATE TABLE new_projects'),
          columns: names,
          select: names,
          after: ['CREATE INDEX projects_survey ON projects (survey_id, position)'],
        });
      },
    };
    const res = migrate(db, {
      migrations: [...migrations, rebuild],
      lock: { ...LOCK, [String(HEAD + 1)]: 'c'.repeat(64) },
      dbPath,
      backupDir: join(dir, 'backups'),
      appVersion: 't',
    });
    expect(res.applied).toEqual([HEAD + 1]);
    expect(res.backup).toBeTruthy();
    expect(rowCounts(db)).toEqual(countsBefore);
    assertInvariants(db);
    db.close();
  });

  it('rebuildTable refuses to run with foreign keys enabled', () => {
    const db = freshHead();
    expect(() => rebuildTable(db, { table: 'projects', createSql: 'CREATE TABLE new_projects (x)', columns: 'x', select: 'x' })).toThrow(
      /foreign_keys=OFF/,
    );
  });

  it('prunes old backups but keeps the newest N and anything younger than the age limit', () => {
    const dir = tempDir();
    const now = Date.now();
    for (let i = 0; i < 8; i++) {
      const p = join(dir, `pre-v1-to-v2-${i}.db`);
      writeFileSync(p, 'x');
      const t = (now - (i + 1) * 40 * 86_400_000) / 1000;
      utimesSync(p, t, t);
    }
    writeFileSync(join(dir, 'pre-v1-to-v2-young.db'), 'x');
    const removed = pruneBackups(dir, 'pre-v', 5, 30, now);
    expect(removed).toHaveLength(4);
    expect(readdirSync(dir)).toHaveLength(5);
    expect(existsSync(join(dir, 'pre-v1-to-v2-young.db'))).toBe(true);
  });

  it('reuses a recent valid backup instead of creating a new one on restart loops', () => {
    const { dbPath, dir } = loadFixture(HEAD);
    const failing: Migration = { id: HEAD + 1, name: 'f', up: () => { throw new Error('x'); } };
    const opts = {
      migrations: [...migrations, failing],
      lock: { ...LOCK, [String(HEAD + 1)]: 'd'.repeat(64) },
      dbPath,
      backupDir: join(dir, 'backups'),
      appVersion: 't',
    };
    for (let i = 0; i < 3; i++) {
      const db = openDb(dbPath);
      expect(() => migrate(db, opts)).toThrow();
      db.close();
    }
    expect(readdirSync(join(dir, 'backups'))).toHaveLength(1);
    expect(statSync(dbPath).size).toBeGreaterThan(0);
  });
});

describe.each(fixtureVersions())('fixture v%i upgraded to head', (version) => {
  it('migrates, preserves counts, satisfies invariants, matches fresh schema and serves identical data', async () => {
    const { dir, dbPath } = loadFixture(version);
    const raw = openDb(dbPath);
    const countsBefore = rowCounts(raw);
    raw.close();
    const expected = JSON.parse(readFileSync(join(fixDir, `v${version}.expect.json`), 'utf8')) as FixtureExpect;

    // Boot the real app (runs migrate() with backups) on the fixture database.
    const ctx = createTestContext({ dir });
    try {
      const db = ctx.deps.db;
      expect(db.pragma('user_version', { simple: true })).toBe(HEAD);
      expect(rowCounts(db)).toEqual(countsBefore);
      assertInvariants(db);
      expect(describeSchema(db)).toEqual(describeSchema(freshHead()));
      if (version < HEAD) expect(readdirSync(join(dir, 'backups')).some((f) => f.startsWith(`pre-v${version}-to-v${HEAD}-`))).toBe(true);
      ctx.clock.t = expected.now;
      const projection = await projectAll(ctx, expected.credentials);
      expect(projection).toEqual(expected.projection);
    } finally {
      ctx.close();
    }
  });

  it('a backup copy of the fixture restores to the same data', () => {
    const { dbPath, dir } = loadFixture(version);
    const copy = join(dir, 'copy.db');
    copyFileSync(dbPath, copy);
    const a = openDb(dbPath);
    const b = openDb(copy);
    expect(dumpDatabase(b)).toBe(dumpDatabase(a));
    a.close();
    b.close();
  });
});
