# Database migrations

Deployed databases must upgrade without losing or corrupting data. This document explains how the
migration system works and the rules for changing the schema. CI enforces most of them.

## How it works

- **Version:** the schema version lives in `PRAGMA user_version`, and that value is what counts.
  `schema_migrations` is an audit log (id, name, sha256, applied_at, app_version) written in the same
  transaction.
- **Registry:** migrations are TypeScript modules `server/src/migrations/NNNN_name.ts` that export
  `id`, `name` and a **synchronous** `up(db)`. They are listed in order in
  `server/src/migrations/index.ts`.
- **At startup** (`server/src/db/migrate.ts`), before the HTTP listener starts:
  1. **Newer database:** if `user_version` is above what this build knows, the server refuses to
     start (`DB_TOO_NEW`). This protects a database from an accidental downgrade.
  2. **Already applied migrations:** their sha256 must match the hashes recorded in the database and
     in `migrations.lock.json` (`HASH_MISMATCH`).
  3. **Free space and backup:** the migrator checks free disk space, then writes a **verified
     backup** with `VACUUM INTO` to `DATA_DIR/backups/pre-vX-to-vY-<time>.db`. "Verified" means the
     copy is reopened read-only, passes `integrity_check`, and has the expected `user_version`. A
     verified backup less than 1 h old is reused, so a crash loop does not fill the disk.
  4. **Apply:** all pending migrations run in **one** `BEGIN IMMEDIATE` transaction with foreign
     keys switched off. Before commit, `foreign_key_check` must be empty and `integrity_check` must
     be `ok`.
  5. **On failure:** any error rolls everything back, the process exits non-zero, and the database is
     left exactly as it was.
- **Pruning backups:** the newest `BACKUP_KEEP` pre-migration backups are kept, plus every backup
  younger than 30 days.

Inspect the state without starting the server:

```bash
docker compose run --rm app node dist/cli.js migrate --status
```

Rehearse an upgrade on a temporary copy of the live database:

```bash
docker compose run --rm app node dist/cli.js migrate --dry-run
```

## Rules (never break these)

1. **Never edit, rename, reorder or delete a released migration.** Its hash is pinned in
   `migrations.lock.json`. CI rejects any change that is not an addition (`A`) to migration or
   fixture files.
2. **Migrations are self-contained.** They may only import from `server/src/migrations/` (and
   `node:crypto`, which is pure computation). Helpers are frozen copies under `migrations/lib/vN/`; to
   change a helper, add `lib/vN+1/`. `pnpm lint` checks this. The encryption formats live in
   `lib/v1/crypto.ts`; the app re-exports that module, so data written by a migration and by the
   server are interchangeable.
3. **No `VACUUM`, no `journal_mode` changes, no file or network I/O** inside migrations.
4. **Rebuilding a table** (changing constraints, dropping a column, ...) must use
   `lib/v1/rebuildTable.ts`. It follows SQLite's 12-step procedure and asserts that foreign keys are
   off. With them on, `DROP TABLE` would cascade-delete child rows.
5. **`ADD COLUMN`** needs a constant default (or `NULL`).
6. **JSON columns** (`published_snapshot`, `stats`, `raw_result`) carry `{"v":N}`. To change a
   shape, rewrite all rows eagerly inside the migration and validate them with a frozen schema.
7. **Data-derived columns:** a change to `normalizeName` requires a migration that recomputes
   `name_norm` and resolves collisions.
8. **Removing a column takes two releases:** first stop using it (release N), then drop it
   (release N+1). An older build can then still run against the database during a rollback window.
9. **Allocation staleness:** `instanceHashMaterial` and `seededShuffle` in
   `packages/shared/src/matwa.ts` are frozen. Changing either one marks every stored allocation as
   "outdated". Changing the instance text encoding is safe, because the hash covers the data, not
   the text.

## Adding a migration (checklist)

1. Create `server/src/migrations/000N_short_name.ts` with `export const id = N`,
   `export const name = '...'` and `export function up(db: MigrationDb) { ... }`.
2. Append it to the array in `server/src/migrations/index.ts`.
3. If it transforms data, add `server/test/migrations/000N.test.ts` with before/after assertions.
4. Run `pnpm --filter ./server run migrations:lock`. This adds the new hash and the hash of the
   resulting schema. It never rewrites existing entries and fails if one changed.
5. Generate the fixture for the new head with `pnpm db:fixture`. This writes
   `server/test/fixtures/db/vN.sql` and `vN.expect.json` by driving the real API. Older fixtures stay
   untouched and keep proving that every past version upgrades cleanly.
6. Run `pnpm --filter ./server run migrations:lock` again to pin the new fixture.
7. Run `pnpm test`. The upgrade test migrates **every** fixture to head and checks:
   - integrity, foreign keys, row counts and domain invariants;
   - that the schema equals a fresh install;
   - that API responses are unchanged.
8. If the projection in `server/test/migrations/projection.ts` must change (e.g. a new field),
   change it so that old fixtures still compare equal. Never edit an old `vN.expect.json`.

## Restoring a backup (rollback)

There are no down migrations. To return to the previous version:

On the VPS, as root (`data/` belongs to the container user, uid 1000):

```bash
cd /opt/matwa && docker compose down
```

```bash
cp data/app.db data/app.db.broken && cp data/backups/pre-vX-to-vY-<time>.db data/app.db && rm -f data/app.db-wal data/app.db-shm && chown 1000:1000 data/app.db
```

Then deploy the previous version with **Actions → Release → Run workflow** (version e.g. `1.0.0` or `1.0.0-main.57.abc1234`; see the `v…` tags), or
directly on the VPS:

```bash
/opt/matwa/deploy.sh deploy 1.0.0
```

`cat /opt/matwa/.previous-version` shows the version that ran before the last deploy.

Uploaded files (`data/files/`) are never changed by migrations themselves.

**Exception: rolling back across migration 2 (`encrypt_at_rest`).** On its first start, the
version with this migration encrypts every uploaded file in place. The pre-migration database backup
still works with the old version, but the old version cannot read the encrypted files, and there is no
decryption command (that would defeat the purpose). To be able to roll back across this upgrade, copy
`data/files/` aside before deploying it. After a successful upgrade, delete that copy, because it holds
plaintext. Migration 2 also removes plaintext columns in the same release, an intentional exception
to rule 8: keeping them for a rollback window would keep the plaintext.
