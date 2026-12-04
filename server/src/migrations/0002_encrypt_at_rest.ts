// IMMUTABLE once released. Never edit this file; add a new migration instead.
//
// Encrypts all survey data at rest. Afterwards the database holds no titles, descriptions, names, comments, rankings,
// codes or file names in plaintext, and no key that decrypts them: every key is wrapped with a secret that only users
// hold (admin token, access code + student link key, results link key [+ results code], session cookies).
//
// Surveys created before this migration keep working with the links already handed out ("legacy" wraps, keyed by the
// access/results code alone). Those wraps are dropped when the admin rotates the link or changes the code.
// File contents are encrypted after the migration by the server (bootstrap) using file_encryption_queue, because
// migrations must not do file I/O.
import type { MigrationDb } from './types';
import { rebuildTable } from './lib/v1/rebuildTable';
import {
  generateSealKeyPair,
  nameTag,
  passwordKek,
  randomKey,
  randomLinkKey,
  seal,
  sealJson,
  sealTo,
  secretKek,
  sha256HexOf,
  tokenKek,
  b64u,
} from './lib/v1/crypto';
import { randomBytes } from 'node:crypto';

export const id = 2;
export const name = 'encrypt_at_rest';

interface OldSurvey {
  id: number;
  title: string;
  description_md: string;
  admin_token_hash: string;
  access_code: string;
  results_mode: 'private' | 'public' | 'code';
  results_code: string | null;
  published_snapshot: string | null;
}

function resultsWrap(kr: Buffer, mode: OldSurvey['results_mode'], linkKey: string, code: string | null, salt: Buffer): string | null {
  if (mode === 'private') return null;
  const kek = mode === 'public' ? secretKek('results-public', linkKey, salt) : passwordKek('results', linkKey, code ?? '', salt);
  return seal(kek, kr, 'results-wrap');
}

export function up(db: MigrationDb): void {
  db.exec(`
    ALTER TABLE surveys ADD COLUMN kdf_salt TEXT;
    ALTER TABLE surveys ADD COLUMN admin_wrap TEXT;
    ALTER TABLE surveys ADD COLUMN ks_wrap_admin TEXT;
    ALTER TABLE surveys ADD COLUMN kr_wrap_admin TEXT;
    ALTER TABLE surveys ADD COLUMN secrets_enc TEXT;
    ALTER TABLE surveys ADD COLUMN sub_public_key TEXT;
    ALTER TABLE surveys ADD COLUMN sub_private_key_enc TEXT;
    ALTER TABLE surveys ADD COLUMN content_enc TEXT;
    ALTER TABLE surveys ADD COLUMN student_info_enc TEXT;
    ALTER TABLE surveys ADD COLUMN results_info_enc TEXT;
    ALTER TABLE surveys ADD COLUMN student_wrap TEXT;
    ALTER TABLE surveys ADD COLUMN student_wrap_legacy TEXT;
    ALTER TABLE surveys ADD COLUMN results_wrap TEXT;
    ALTER TABLE surveys ADD COLUMN results_wrap_legacy TEXT;
    ALTER TABLE surveys ADD COLUMN published_snapshot_enc TEXT;
    ALTER TABLE projects ADD COLUMN content_enc TEXT;
    ALTER TABLE submissions ADD COLUMN name_tag TEXT;
    ALTER TABLE submissions ADD COLUMN data_enc TEXT;
    ALTER TABLE allocations ADD COLUMN label_enc TEXT;
    ALTER TABLE allocations ADD COLUMN raw_result_enc TEXT;
    ALTER TABLE files ADD COLUMN meta_enc TEXT;
    ALTER TABLE files ADD COLUMN key_admin TEXT;
    ALTER TABLE files ADD COLUMN key_survey TEXT;
    ALTER TABLE files ADD COLUMN key_results TEXT;
    ALTER TABLE admin_sessions ADD COLUMN key_wrap TEXT;
    ALTER TABLE access_sessions ADD COLUMN key_wrap TEXT;

    CREATE TABLE file_encryption_queue (
      uuid     TEXT PRIMARY KEY,
      file_key TEXT NOT NULL
    ) STRICT;
  `);

  const surveys = db
    .prepare(
      `SELECT id, title, description_md, admin_token_hash, access_code, results_mode, results_code, published_snapshot
       FROM surveys ORDER BY id`,
    )
    .all() as OldSurvey[];

  const updSurvey = db.prepare(
    `UPDATE surveys SET kdf_salt = ?, admin_wrap = ?, ks_wrap_admin = ?, kr_wrap_admin = ?, secrets_enc = ?,
       sub_public_key = ?, sub_private_key_enc = ?, content_enc = ?, student_info_enc = ?, results_info_enc = ?,
       student_wrap = ?, student_wrap_legacy = ?, results_wrap = ?, results_wrap_legacy = ?, published_snapshot_enc = ?
     WHERE id = ?`,
  );
  const selProjects = db.prepare('SELECT id, title, description_md FROM projects WHERE survey_id = ?');
  const updProject = db.prepare('UPDATE projects SET content_enc = ? WHERE id = ?');
  const selSubs = db.prepare('SELECT id, name, name_norm, comment FROM submissions WHERE survey_id = ?');
  const selRanks = db.prepare('SELECT project_id FROM submission_ranks WHERE submission_id = ? ORDER BY rank');
  const updSub = db.prepare('UPDATE submissions SET name_tag = ?, data_enc = ? WHERE id = ?');
  const selAllocs = db.prepare('SELECT id, label, raw_result FROM allocations WHERE survey_id = ?');
  const updAlloc = db.prepare('UPDATE allocations SET label_enc = ?, raw_result_enc = ? WHERE id = ?');
  const selFiles = db.prepare('SELECT id, uuid, visibility, filename, mime, status FROM files WHERE survey_id = ?');
  const updFile = db.prepare('UPDATE files SET meta_enc = ?, key_admin = ?, key_survey = ?, key_results = ? WHERE id = ?');
  const queueFile = db.prepare('INSERT INTO file_encryption_queue (uuid, file_key) VALUES (?, ?)');
  const selAdminSessions = db.prepare('SELECT token_hash FROM admin_sessions WHERE survey_id = ?');
  const updAdminSession = db.prepare('UPDATE admin_sessions SET token_hash = ?, key_wrap = ? WHERE token_hash = ?');
  const selAccessSessions = db.prepare('SELECT token_hash, kind FROM access_sessions WHERE survey_id = ?');
  const updAccessSession = db.prepare('UPDATE access_sessions SET token_hash = ?, key_wrap = ? WHERE token_hash = ?');
  const noSalt = Buffer.alloc(0);

  for (const s of surveys) {
    const salt = randomBytes(16);
    const ka = randomKey();
    const ks = randomKey();
    const kr = randomKey();
    const studentLinkKey = randomLinkKey();
    const resultsLinkKey = randomLinkKey();
    const kp = generateSealKeyPair();
    updSurvey.run(
      b64u(salt),
      seal(tokenKek(s.admin_token_hash, salt, 'admin'), ka, 'admin-key'),
      seal(ka, ks, 'survey-key'),
      seal(ka, kr, 'results-key'),
      sealJson(ka, { v: 1, accessCode: s.access_code, resultsCode: s.results_code, studentLinkKey, resultsLinkKey }, 'secrets'),
      kp.publicKey,
      seal(ka, kp.privateKey, 'sub-private-key'),
      sealJson(ks, { v: 1, title: s.title, descriptionMd: s.description_md }, 'survey-content'),
      sealJson(secretKek('student-info', studentLinkKey, salt), { v: 1, title: s.title, resultsLinkKey }, 'student-info'),
      sealJson(secretKek('results-info', resultsLinkKey, salt), { v: 1, title: s.title }, 'results-info'),
      seal(passwordKek('student', studentLinkKey, s.access_code, salt), ks, 'student-wrap'),
      seal(passwordKek('student', '', s.access_code, salt), ks, 'student-wrap'),
      resultsWrap(kr, s.results_mode, resultsLinkKey, s.results_code, salt),
      resultsWrap(kr, s.results_mode, '', s.results_code, salt),
      s.published_snapshot === null ? null : seal(kr, s.published_snapshot, 'snapshot'),
      s.id,
    );

    for (const p of selProjects.all(s.id) as { id: number; title: string; description_md: string }[]) {
      updProject.run(sealJson(ks, { v: 1, title: p.title, descriptionMd: p.description_md }, 'project-content'), p.id);
    }

    for (const sub of selSubs.all(s.id) as { id: number; name: string; name_norm: string; comment: string | null }[]) {
      const ranking = (selRanks.all(sub.id) as { project_id: number }[]).map((r) => r.project_id);
      updSub.run(
        nameTag(ks, sub.name_norm),
        sealTo(kp.publicKey, JSON.stringify({ v: 1, name: sub.name, comment: sub.comment, ranking }), 'submission'),
        sub.id,
      );
    }

    for (const a of selAllocs.all(s.id) as { id: number; label: string | null; raw_result: string | null }[]) {
      updAlloc.run(
        a.label === null ? null : seal(ka, a.label, 'allocation-label'),
        a.raw_result === null ? null : seal(ka, a.raw_result, 'allocation-raw'),
        a.id,
      );
    }

    for (const f of selFiles.all(s.id) as { id: number; uuid: string; visibility: string; filename: string; mime: string; status: string }[]) {
      const fk = randomKey();
      updFile.run(
        sealJson(fk, { v: 1, filename: f.filename, mime: f.mime }, 'file-meta'),
        seal(ka, fk, 'file-key'),
        f.visibility === 'survey_page' || f.visibility === 'both' ? seal(ks, fk, 'file-key') : null,
        f.visibility === 'results' || f.visibility === 'both' ? seal(kr, fk, 'file-key') : null,
        f.id,
      );
      if (f.status === 'ready') queueFile.run(f.uuid, b64u(fk));
    }

    // Sessions: the stored hash becomes the session's key-encryption secret; the lookup key becomes a hash of it.
    for (const row of selAdminSessions.all(s.id) as { token_hash: string }[]) {
      updAdminSession.run(sha256HexOf(row.token_hash), seal(tokenKek(row.token_hash, noSalt, 'session'), ka, 'session-key'), row.token_hash);
    }
    for (const row of selAccessSessions.all(s.id) as { token_hash: string; kind: string }[]) {
      const key = row.kind === 'student' ? ks : kr;
      updAccessSession.run(sha256HexOf(row.token_hash), seal(tokenKek(row.token_hash, noSalt, 'session'), key, 'session-key'), row.token_hash);
    }
  }

  // --- Drop every plaintext column -------------------------------------------------------------
  db.exec('DROP TABLE submission_ranks');

  rebuildTable(db, {
    table: 'surveys',
    createSql: `
      CREATE TABLE new_surveys (
        id                      INTEGER PRIMARY KEY AUTOINCREMENT,
        slug                    TEXT NOT NULL UNIQUE,
        status                  TEXT NOT NULL DEFAULT 'draft'
                                  CHECK (status IN ('draft', 'open', 'closed', 'published')),
        rev                     INTEGER NOT NULL DEFAULT 0,
        pin_hash                TEXT NOT NULL,
        admin_epoch             INTEGER NOT NULL DEFAULT 0,
        pin_fail_count          INTEGER NOT NULL DEFAULT 0,
        pin_locked_until        INTEGER,
        access_epoch            INTEGER NOT NULL DEFAULT 0,
        results_mode            TEXT NOT NULL DEFAULT 'private'
                                  CHECK (results_mode IN ('private', 'public', 'code')),
        results_epoch           INTEGER NOT NULL DEFAULT 0,
        min_rank                INTEGER NOT NULL CHECK (min_rank >= 1),
        max_rank                INTEGER NOT NULL CHECK (max_rank >= min_rank),
        comment_enabled         INTEGER NOT NULL DEFAULT 0 CHECK (comment_enabled IN (0, 1)),
        closes_at               INTEGER,
        expires_at              INTEGER NOT NULL,
        timezone                TEXT NOT NULL,
        published_allocation_id INTEGER REFERENCES allocations (id) ON DELETE NO ACTION,
        published_at            INTEGER,
        created_ip_hmac         TEXT NOT NULL,
        created_at              INTEGER NOT NULL,
        updated_at              INTEGER NOT NULL,
        kdf_salt                TEXT NOT NULL,
        admin_wrap              TEXT NOT NULL,
        ks_wrap_admin           TEXT NOT NULL,
        kr_wrap_admin           TEXT NOT NULL,
        secrets_enc             TEXT NOT NULL,
        sub_public_key          TEXT NOT NULL,
        sub_private_key_enc     TEXT NOT NULL,
        content_enc             TEXT NOT NULL,
        student_info_enc        TEXT NOT NULL,
        results_info_enc        TEXT NOT NULL,
        student_wrap            TEXT NOT NULL,
        student_wrap_legacy     TEXT,
        results_wrap            TEXT,
        results_wrap_legacy     TEXT,
        published_snapshot_enc  TEXT,
        CHECK ((published_allocation_id IS NULL) = (published_snapshot_enc IS NULL)),
        CHECK ((status = 'published') = (published_snapshot_enc IS NOT NULL)),
        CHECK ((results_mode = 'private') = (results_wrap IS NULL))
      ) STRICT`,
    columns: `id, slug, status, rev, pin_hash, admin_epoch, pin_fail_count, pin_locked_until, access_epoch, results_mode,
      results_epoch, min_rank, max_rank, comment_enabled, closes_at, expires_at, timezone, published_allocation_id,
      published_at, created_ip_hmac, created_at, updated_at, kdf_salt, admin_wrap, ks_wrap_admin, kr_wrap_admin,
      secrets_enc, sub_public_key, sub_private_key_enc, content_enc, student_info_enc, results_info_enc, student_wrap,
      student_wrap_legacy, results_wrap, results_wrap_legacy, published_snapshot_enc`,
    select: `id, slug, status, rev, pin_hash, admin_epoch, pin_fail_count, pin_locked_until, access_epoch, results_mode,
      results_epoch, min_rank, max_rank, comment_enabled, closes_at, expires_at, timezone, published_allocation_id,
      published_at, created_ip_hmac, created_at, updated_at, kdf_salt, admin_wrap, ks_wrap_admin, kr_wrap_admin,
      secrets_enc, sub_public_key, sub_private_key_enc, content_enc, student_info_enc, results_info_enc, student_wrap,
      student_wrap_legacy, results_wrap, results_wrap_legacy, published_snapshot_enc`,
    after: [
      'CREATE INDEX surveys_expires_at ON surveys (expires_at)',
      'CREATE INDEX surveys_created_ip ON surveys (created_ip_hmac)',
      'CREATE INDEX surveys_published_allocation ON surveys (published_allocation_id)',
    ],
  });

  rebuildTable(db, {
    table: 'projects',
    createSql: `
      CREATE TABLE new_projects (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        survey_id    INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
        position     INTEGER NOT NULL,
        capacity     INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 1000),
        withdrawn_at INTEGER,
        created_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        content_enc  TEXT NOT NULL
      ) STRICT`,
    columns: 'id, survey_id, position, capacity, withdrawn_at, created_at, updated_at, content_enc',
    select: 'id, survey_id, position, capacity, withdrawn_at, created_at, updated_at, content_enc',
    after: ['CREATE INDEX projects_survey ON projects (survey_id, position)'],
  });

  rebuildTable(db, {
    table: 'submissions',
    createSql: `
      CREATE TABLE new_submissions (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        survey_id  INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
        locked     INTEGER NOT NULL DEFAULT 1 CHECK (locked IN (0, 1)),
        source     TEXT NOT NULL CHECK (source IN ('student', 'admin')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        name_tag   TEXT NOT NULL,
        data_enc   TEXT NOT NULL,
        UNIQUE (survey_id, name_tag)
      ) STRICT`,
    columns: 'id, survey_id, locked, source, created_at, updated_at, name_tag, data_enc',
    select: 'id, survey_id, locked, source, created_at, updated_at, name_tag, data_enc',
  });

  rebuildTable(db, {
    table: 'allocations',
    createSql: `
      CREATE TABLE new_allocations (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        survey_id      INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
        parent_id      INTEGER REFERENCES allocations (id) ON DELETE SET NULL,
        algorithm      TEXT NOT NULL,
        source         TEXT NOT NULL CHECK (source IN ('matws', 'paste', 'manual')),
        instance_hash  TEXT NOT NULL,
        seed           TEXT NOT NULL,
        stats          TEXT NOT NULL,
        created_at     INTEGER NOT NULL,
        label_enc      TEXT,
        raw_result_enc TEXT
      ) STRICT`,
    columns: 'id, survey_id, parent_id, algorithm, source, instance_hash, seed, stats, created_at, label_enc, raw_result_enc',
    select: 'id, survey_id, parent_id, algorithm, source, instance_hash, seed, stats, created_at, label_enc, raw_result_enc',
    after: ['CREATE INDEX allocations_survey ON allocations (survey_id)', 'CREATE INDEX allocations_parent ON allocations (parent_id)'],
  });

  rebuildTable(db, {
    table: 'files',
    createSql: `
      CREATE TABLE new_files (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid        TEXT NOT NULL UNIQUE,
        survey_id   INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
        project_id  INTEGER REFERENCES projects (id) ON DELETE SET NULL,
        visibility  TEXT NOT NULL CHECK (visibility IN ('survey_page', 'results', 'both')),
        size        INTEGER NOT NULL CHECK (size >= 0),
        status      TEXT NOT NULL CHECK (status IN ('uploading', 'ready')),
        created_at  INTEGER NOT NULL,
        meta_enc    TEXT NOT NULL,
        key_admin   TEXT NOT NULL,
        key_survey  TEXT,
        key_results TEXT,
        CHECK ((visibility IN ('survey_page', 'both')) = (key_survey IS NOT NULL)),
        CHECK ((visibility IN ('results', 'both')) = (key_results IS NOT NULL))
      ) STRICT`,
    columns: 'id, uuid, survey_id, project_id, visibility, size, status, created_at, meta_enc, key_admin, key_survey, key_results',
    select: 'id, uuid, survey_id, project_id, visibility, size, status, created_at, meta_enc, key_admin, key_survey, key_results',
    after: ['CREATE INDEX files_survey ON files (survey_id)', 'CREATE INDEX files_project ON files (project_id)'],
  });

  rebuildTable(db, {
    table: 'admin_sessions',
    createSql: `
      CREATE TABLE new_admin_sessions (
        token_hash TEXT PRIMARY KEY,
        survey_id  INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
        epoch      INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        key_wrap   TEXT NOT NULL
      ) STRICT`,
    columns: 'token_hash, survey_id, epoch, expires_at, key_wrap',
    select: 'token_hash, survey_id, epoch, expires_at, key_wrap',
    after: ['CREATE INDEX admin_sessions_survey ON admin_sessions (survey_id)'],
  });

  rebuildTable(db, {
    table: 'access_sessions',
    createSql: `
      CREATE TABLE new_access_sessions (
        token_hash TEXT PRIMARY KEY,
        survey_id  INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
        kind       TEXT NOT NULL CHECK (kind IN ('student', 'results')),
        epoch      INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        key_wrap   TEXT NOT NULL
      ) STRICT`,
    columns: 'token_hash, survey_id, kind, epoch, expires_at, key_wrap',
    select: 'token_hash, survey_id, kind, epoch, expires_at, key_wrap',
    after: ['CREATE INDEX access_sessions_survey ON access_sessions (survey_id)'],
  });

  db.exec(`UPDATE meta SET value = '2' WHERE key = 'files_layout'`);
}
