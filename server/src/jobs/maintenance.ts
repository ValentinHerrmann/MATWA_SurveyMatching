import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AppDeps } from '../deps';
import { pruneBackups, vacuumInto } from '../db/migrate';
import type { DB } from '../db/open';
import { ensureDemo } from '../demo/seed';
import { deleteSurvey, isUuid, shredSync, unlinkQuiet } from '../storage';

const HOUR = 3_600_000;

/** Delete surveys past their expiry (with files) and expired sessions. */
export function cleanupExpired(deps: AppDeps): number {
  const now = deps.now();
  const ids = deps.db.prepare('SELECT id FROM surveys WHERE expires_at <= ?').all(now) as { id: number }[];
  for (const { id } of ids) deleteSurvey(deps, id);
  deps.db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ?').run(now);
  deps.db.prepare('DELETE FROM access_sessions WHERE expires_at <= ?').run(now);
  if (ids.length) deps.log.info('cleanup.expired', { surveys: ids.length });
  return ids.length;
}

/** Remove files without DB rows, stale temp files and stuck uploads (older than 1 hour). */
export function sweepOrphans(deps: AppDeps): { files: number; tmp: number; rows: number } {
  const now = deps.now();
  const cutoff = now - HOUR;
  const rows = deps.db.prepare(`DELETE FROM files WHERE status = 'uploading' AND created_at < ?`).run(cutoff).changes;
  let files = 0;
  let tmp = 0;
  if (existsSync(deps.filesDir)) {
    const known = new Set((deps.db.prepare('SELECT uuid FROM files').all() as { uuid: string }[]).map((r) => r.uuid));
    for (const name of readdirSync(deps.filesDir)) {
      if (!isUuid(name)) continue;
      const p = join(deps.filesDir, name);
      if (!known.has(name) && statSync(p).mtimeMs < cutoff) {
        unlinkQuiet(p);
        files++;
      }
    }
    const tmpDir = join(deps.filesDir, '.tmp');
    if (existsSync(tmpDir)) {
      for (const name of readdirSync(tmpDir)) {
        const p = join(tmpDir, name);
        if (statSync(p).mtimeMs < cutoff) {
          unlinkQuiet(p);
          tmp++;
        }
      }
    }
  }
  if (files || tmp || rows) deps.log.info('cleanup.orphans', { files, tmp, rows });
  return { files, tmp, rows };
}

export function dailyBackup(deps: AppDeps, backupDir: string): string | null {
  const day = new Date(deps.now()).toISOString().slice(0, 10);
  const target = join(backupDir, `daily-${day}.db`);
  if (existsSync(target)) return null;
  vacuumInto(deps.db, target);
  pruneBackups(backupDir, 'daily-', deps.config.dailyBackupKeep, 0, deps.now());
  deps.log.info('backup.daily', { target });
  return target;
}

/**
 * Delete the database backups written before the switch to encryption at rest (they hold plaintext); their names were
 * recorded during the upgrade. Runs once the grace period has passed (graceMs = 0 purges now). Returns deleted names.
 */
export function purgePlaintextBackups(db: DB, backupDir: string, now: number, graceMs: number): string[] {
  const get = (k: string) => (db.prepare('SELECT value FROM meta WHERE key = ?').get(k) as { value: string } | undefined)?.value;
  const encryptedAt = Number(get('encrypted_at'));
  const names = JSON.parse(get('plaintext_backups') ?? '[]') as string[];
  if (!names.length || !Number.isFinite(encryptedAt) || now < encryptedAt + graceMs) return [];
  const removed: string[] = [];
  for (const f of names) {
    if (!/^[\w.-]+\.db$/.test(f)) continue;
    const p = join(backupDir, f);
    if (existsSync(p)) {
      shredSync(p);
      removed.push(f);
    }
  }
  db.prepare(`UPDATE meta SET value = '[]' WHERE key = 'plaintext_backups'`).run();
  return removed;
}

export function startJobs(deps: AppDeps, backupDir: string): () => void {
  const run = () => {
    try {
      cleanupExpired(deps);
      sweepOrphans(deps);
      if (deps.config.dailyBackup) dailyBackup(deps, backupDir);
      const purged = purgePlaintextBackups(deps.db, backupDir, deps.now(), deps.config.plaintextBackupGraceDays * 86_400_000);
      if (purged.length) deps.log.info('backup.plaintext_purged', { files: purged });
    } catch (e) {
      deps.log.error('jobs.failed', { error: (e as Error).message });
    }
    // Creates the read-only demo surveys at startup and renews them before their deadline (logs its own errors).
    ensureDemo(deps).catch((e: Error) => deps.log.error('demo.failed', { error: e.message }));
  };
  run();
  const t1 = setInterval(run, HOUR);
  const t2 = setInterval(() => deps.limiter.sweep(), 10 * 60_000);
  t1.unref();
  t2.unref();
  return () => {
    clearInterval(t1);
    clearInterval(t2);
  };
}
