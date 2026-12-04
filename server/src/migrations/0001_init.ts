// IMMUTABLE once released. Never edit this file; add a new migration instead.
// Its sha256 is pinned in migrations.lock.json and recorded in every database it was applied to.
import type { MigrationDb } from './types';

export const id = 1;
export const name = 'init';

export function up(db: MigrationDb): void {
  db.exec(`
    CREATE TABLE meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;

    CREATE TABLE schema_migrations (
      id          INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      sha256      TEXT NOT NULL,
      applied_at  INTEGER NOT NULL,
      app_version TEXT NOT NULL
    ) STRICT;

    CREATE TABLE surveys (
      id                      INTEGER PRIMARY KEY AUTOINCREMENT,
      slug                    TEXT NOT NULL UNIQUE,
      title                   TEXT NOT NULL,
      description_md          TEXT NOT NULL DEFAULT '',
      status                  TEXT NOT NULL DEFAULT 'draft'
                                CHECK (status IN ('draft', 'open', 'closed', 'published')),
      rev                     INTEGER NOT NULL DEFAULT 0,
      admin_token_hash        TEXT NOT NULL UNIQUE,
      pin_hash                TEXT NOT NULL,
      admin_epoch             INTEGER NOT NULL DEFAULT 0,
      pin_fail_count          INTEGER NOT NULL DEFAULT 0,
      pin_locked_until        INTEGER,
      access_code             TEXT NOT NULL,
      access_epoch            INTEGER NOT NULL DEFAULT 0,
      results_mode            TEXT NOT NULL DEFAULT 'private'
                                CHECK (results_mode IN ('private', 'public', 'code')),
      results_code            TEXT,
      results_epoch           INTEGER NOT NULL DEFAULT 0,
      min_rank                INTEGER NOT NULL CHECK (min_rank >= 1),
      max_rank                INTEGER NOT NULL CHECK (max_rank >= min_rank),
      comment_enabled         INTEGER NOT NULL DEFAULT 0 CHECK (comment_enabled IN (0, 1)),
      closes_at               INTEGER,
      expires_at              INTEGER NOT NULL,
      timezone                TEXT NOT NULL,
      published_allocation_id INTEGER REFERENCES allocations (id) ON DELETE NO ACTION,
      published_snapshot      TEXT,
      published_at            INTEGER,
      created_ip_hmac         TEXT NOT NULL,
      created_at              INTEGER NOT NULL,
      updated_at              INTEGER NOT NULL,
      CHECK ((published_allocation_id IS NULL) = (published_snapshot IS NULL)),
      CHECK ((status = 'published') = (published_snapshot IS NOT NULL)),
      CHECK (results_mode <> 'code' OR results_code IS NOT NULL)
    ) STRICT;
    CREATE INDEX surveys_expires_at ON surveys (expires_at);
    CREATE INDEX surveys_created_ip ON surveys (created_ip_hmac);
    CREATE INDEX surveys_published_allocation ON surveys (published_allocation_id);

    CREATE TABLE projects (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      survey_id      INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
      position       INTEGER NOT NULL,
      title          TEXT NOT NULL,
      description_md TEXT NOT NULL DEFAULT '',
      capacity       INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 1000),
      withdrawn_at   INTEGER,
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX projects_survey ON projects (survey_id, position);

    CREATE TABLE submissions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      survey_id  INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      name_norm  TEXT NOT NULL,
      comment    TEXT,
      locked     INTEGER NOT NULL DEFAULT 1 CHECK (locked IN (0, 1)),
      source     TEXT NOT NULL CHECK (source IN ('student', 'admin')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (survey_id, name_norm)
    ) STRICT;

    CREATE TABLE submission_ranks (
      submission_id INTEGER NOT NULL REFERENCES submissions (id) ON DELETE CASCADE,
      rank          INTEGER NOT NULL CHECK (rank >= 1),
      project_id    INTEGER NOT NULL REFERENCES projects (id) ON DELETE NO ACTION,
      PRIMARY KEY (submission_id, rank),
      UNIQUE (submission_id, project_id)
    ) STRICT;
    CREATE INDEX submission_ranks_project ON submission_ranks (project_id);

    CREATE TABLE allocations (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      survey_id     INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
      parent_id     INTEGER REFERENCES allocations (id) ON DELETE SET NULL,
      algorithm     TEXT NOT NULL,
      source        TEXT NOT NULL CHECK (source IN ('matws', 'paste', 'manual')),
      instance_hash TEXT NOT NULL,
      seed          TEXT NOT NULL,
      raw_result    TEXT,
      stats         TEXT NOT NULL,
      label         TEXT,
      created_at    INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX allocations_survey ON allocations (survey_id);
    CREATE INDEX allocations_parent ON allocations (parent_id);

    CREATE TABLE allocation_assignments (
      allocation_id INTEGER NOT NULL REFERENCES allocations (id) ON DELETE CASCADE,
      submission_id INTEGER NOT NULL REFERENCES submissions (id) ON DELETE CASCADE,
      project_id    INTEGER REFERENCES projects (id) ON DELETE NO ACTION,
      PRIMARY KEY (allocation_id, submission_id)
    ) STRICT;
    CREATE INDEX allocation_assignments_submission ON allocation_assignments (submission_id);
    CREATE INDEX allocation_assignments_project ON allocation_assignments (project_id);

    CREATE TABLE files (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid       TEXT NOT NULL UNIQUE,
      survey_id  INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
      project_id INTEGER REFERENCES projects (id) ON DELETE SET NULL,
      visibility TEXT NOT NULL CHECK (visibility IN ('survey_page', 'results', 'both')),
      filename   TEXT NOT NULL,
      mime       TEXT NOT NULL,
      size       INTEGER NOT NULL CHECK (size >= 0),
      sha256     TEXT,
      status     TEXT NOT NULL CHECK (status IN ('uploading', 'ready')),
      created_at INTEGER NOT NULL,
      CHECK (status = 'uploading' OR sha256 IS NOT NULL)
    ) STRICT;
    CREATE INDEX files_survey ON files (survey_id);
    CREATE INDEX files_project ON files (project_id);

    CREATE TABLE admin_sessions (
      token_hash TEXT PRIMARY KEY,
      survey_id  INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
      epoch      INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX admin_sessions_survey ON admin_sessions (survey_id);

    CREATE TABLE access_sessions (
      token_hash TEXT PRIMARY KEY,
      survey_id  INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
      kind       TEXT NOT NULL CHECK (kind IN ('student', 'results')),
      epoch      INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX access_sessions_survey ON access_sessions (survey_id);

    INSERT INTO meta (key, value) VALUES ('files_layout', '1');
  `);
}
