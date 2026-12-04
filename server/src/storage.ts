import { closeSync, fstatSync, fsyncSync, mkdirSync, openSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { AppDeps } from './deps';
import type { DB } from './db/open';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(s: string): boolean {
  return UUID_RE.test(s);
}

/** Absolute path of a stored file. Throws on anything that is not a UUID (no path traversal possible). */
export function filePath(filesDir: string, uuid: string): string {
  if (!isUuid(uuid)) throw new Error('Invalid storage key');
  return join(filesDir, uuid);
}

export function tmpPath(filesDir: string, uuid: string): string {
  if (!isUuid(uuid)) throw new Error('Invalid storage key');
  return join(filesDir, '.tmp', uuid);
}

export function ensureStorageDirs(filesDir: string): void {
  mkdirSync(join(filesDir, '.tmp'), { recursive: true });
}

export function unlinkQuiet(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    /* orphan sweeper will retry */
  }
}

/** Delete a survey and everything belonging to it. DB first (one transaction), then files. */
/**
 * Overwrite a file's contents with zeros, then delete it. Used for plaintext left over from before encryption at rest,
 * so it does not linger in free disk blocks. Best effort: SSD wear levelling, copy-on-write filesystems and snapshots
 * can still keep old copies (see README, "Encryption at rest").
 */
export function shredSync(path: string): void {
  let fd: number;
  try {
    fd = openSync(path, 'r+');
  } catch {
    return;
  }
  try {
    const size = fstatSync(fd).size;
    const zeros = Buffer.alloc(Math.min(size, 1024 * 1024));
    for (let pos = 0; pos < size; pos += zeros.length) writeSync(fd, zeros, 0, Math.min(zeros.length, size - pos), pos);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  rmSync(path, { force: true });
}

export function deleteSurvey(deps: Pick<AppDeps, 'db' | 'filesDir'>, surveyId: number): void {
  const db: DB = deps.db;
  const uuids = db
    .transaction(() => {
      const files = db.prepare('SELECT uuid FROM files WHERE survey_id = ?').all(surveyId) as { uuid: string }[];
      // Break the surveys -> allocations reference before cascading.
      db.prepare(
        `UPDATE surveys SET published_allocation_id = NULL, published_snapshot_enc = NULL, published_at = NULL,
           status = CASE WHEN status = 'published' THEN 'closed' ELSE status END WHERE id = ?`,
      ).run(surveyId);
      db.prepare('DELETE FROM surveys WHERE id = ?').run(surveyId);
      return files.map((f) => f.uuid);
    })
    .immediate();
  for (const u of uuids) {
    unlinkQuiet(filePath(deps.filesDir, u));
    unlinkQuiet(tmpPath(deps.filesDir, u));
  }
}
