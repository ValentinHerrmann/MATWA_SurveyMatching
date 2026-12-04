/**
 * Re-encrypt a survey under completely new keys.
 *
 * Rotating a link or the admin credentials only re-wraps the existing keys. That is enough against a leaked link, but
 * not against someone who already holds a key, for instance from a database copy taken before encryption at rest
 * (surveys upgraded by migration 0002 had their keys derived from data that was stored in plaintext). This replaces
 * every key, re-encrypts every record and file, and issues new admin, survey and results links.
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, renameSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { normalizeName, type PublishedSnapshot } from '@matwa/shared';
import { hashPin, randomPin, randomToken } from './auth';
import { decryptStream, encryptStream, nameTag, open, randomKey } from './crypto';
import { immediate } from './db/open';
import type { AppDeps } from './deps';
import { ApiError } from './http';
import {
  AdminView,
  getSurveyById,
  listFileRows,
  listProjectMeta,
  decryptProject,
  listSubmissions,
  openFileRow,
  sealAllocationLabel,
  sealFileMeta,
  sealProject,
  sealRawResult,
  sealSubmission,
  wrapFileKey,
  type OpenFile,
} from './repo';
import { dropSessions } from './sessions';
import { filePath, tmpPath, unlinkQuiet } from './storage';
import { newSurveyCrypto, readContent, readSecrets, readSnapshot, sealSnapshot, submissionOpener, type AdminKeys } from './vault';

interface Rewritten {
  old: OpenFile;
  uuid: string;
  key: Buffer;
}

/** Points `/api/files/<uuid>` links (images embedded in Markdown) at the files' new uuids. */
export function rewriteFileLinks(md: string, renamed: ReadonlyMap<string, string>): string {
  if (!renamed.size) return md;
  return md.replace(/\/api\/files\/([0-9a-f-]{36})/gi, (m, uuid: string) => {
    const to = renamed.get(uuid.toLowerCase());
    return to ? `/api/files/${to}` : m;
  });
}

function stale(): ApiError {
  return new ApiError(409, 'STALE_REVISION', 'The survey was changed meanwhile; reload');
}

/** Re-encrypts the survey of `view`. Returns the new admin credentials and keys (to start the caller's session). */
export async function rekeySurvey(deps: AppDeps, view: AdminView): Promise<{ adminToken: string; pin: string; keys: AdminKeys; epoch: number }> {
  const db = deps.db;
  const start = view.survey;
  const old = view.keys;
  const busy = db.prepare(`SELECT 1 FROM files WHERE survey_id = ? AND status = 'uploading' LIMIT 1`);
  if (busy.get(start.id)) throw new ApiError(409, 'CONFLICT', 'A file upload is in progress; try again when it has finished');

  const content = readContent(start, old.ks);
  const secrets = readSecrets(start, old.ka);
  const adminToken = randomToken();
  const pin = randomPin();
  // 1. Files: re-encrypt each one with a new key under a new name. The old files stay valid until the database switches
  //    over; if anything fails (or the server stops) before that, the new files are orphans the hourly sweep removes.
  const files = listFileRows(db, start.id).map((r) => openFileRow(r, { tier: 'admin', ka: old.ka })!);
  const rewritten: Rewritten[] = [];
  const moved = (f: Rewritten) => f.uuid !== f.old.row.uuid;
  const cleanupNew = () => rewritten.filter(moved).forEach((f) => unlinkQuiet(filePath(deps.filesDir, f.uuid)));
  try {
    for (const f of files) {
      const next: Rewritten = { old: f, uuid: randomUUID(), key: randomKey() };
      const tmp = tmpPath(deps.filesDir, next.uuid);
      try {
        await pipeline(
          createReadStream(filePath(deps.filesDir, f.row.uuid)),
          decryptStream(f.key),
          encryptStream(next.key),
          createWriteStream(tmp, { flags: 'wx', mode: 0o640 }),
        );
        renameSync(tmp, filePath(deps.filesDir, next.uuid));
      } catch (e) {
        unlinkQuiet(tmp);
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        // Missing on disk: it stays missing (downloads answer 410), but its row still gets new keys.
        next.uuid = f.row.uuid;
      }
      rewritten.push(next);
    }
  } catch (e) {
    cleanupNew();
    deps.log.error('rekey.files_failed', { error: (e as Error).message });
    throw new ApiError(500, 'INTERNAL', 'Re-encrypting the files failed; nothing was changed');
  }

  // Embedded images (`/api/files/<uuid>` in Markdown) must follow their file to its new name.
  const renamed = new Map(rewritten.filter(moved).map((f) => [f.old.row.uuid, f.uuid] as const));
  const relink = (md: string) => rewriteFileLinks(md, renamed);
  content.descriptionMd = relink(content.descriptionMd);

  const fresh = newSurveyCrypto(
    { ...content, accessCode: secrets.accessCode, resultsMode: start.results_mode, resultsCode: secrets.resultsCode },
    adminToken,
  );
  const keys = fresh.keys;

  // 2. Everything else, in one transaction, from the current rows (submissions may have arrived meanwhile).
  let epoch: number;
  try {
    epoch = immediate(db, () => {
      const s = getSurveyById(db, start.id);
      if (!s || s.rev !== start.rev || busy.get(start.id)) throw stale();
      const ready = new Set(listFileRows(db, s.id).map((r) => r.uuid));
      if (ready.size !== files.length || files.some((f) => !ready.has(f.row.uuid))) throw stale();

      for (const p of listProjectMeta(db, s.id)) {
        const d = decryptProject(p, old.ks);
        db.prepare('UPDATE projects SET content_enc = ? WHERE id = ?').run(sealProject(keys.ks, d.title, relink(d.description_md)), p.id);
      }
      for (const sub of listSubmissions(db, s.id, submissionOpener(s, old.ka))) {
        db.prepare('UPDATE submissions SET name_tag = ?, data_enc = ? WHERE id = ?').run(
          nameTag(keys.ks, normalizeName(sub.name)),
          sealSubmission(fresh.columns.sub_public_key, { name: sub.name, comment: sub.comment, ranking: sub.ranking }),
          sub.id,
        );
      }
      const allocs = db.prepare('SELECT id, label_enc, raw_result_enc FROM allocations WHERE survey_id = ?').all(s.id) as {
        id: number;
        label_enc: string | null;
        raw_result_enc: string | null;
      }[];
      for (const a of allocs) {
        db.prepare('UPDATE allocations SET label_enc = ?, raw_result_enc = ? WHERE id = ?').run(
          a.label_enc === null ? null : sealAllocationLabel(keys.ka, open(old.ka, a.label_enc, 'allocation-label').toString('utf8')),
          a.raw_result_enc === null ? null : sealRawResult(keys.ka, open(old.ka, a.raw_result_enc, 'allocation-raw').toString('utf8')),
          a.id,
        );
      }

      for (const f of rewritten) {
        const w = wrapFileKey(f.key, keys, f.old.row.visibility);
        db.prepare('UPDATE files SET uuid = ?, meta_enc = ?, key_admin = ?, key_survey = ?, key_results = ? WHERE id = ?').run(
          f.uuid,
          sealFileMeta(f.key, f.old.filename, f.old.mime, f.old.sniffed),
          w.key_admin,
          w.key_survey,
          w.key_results,
          f.old.row.id,
        );
      }

      let snapshotEnc: string | null = null;
      const snap = readSnapshot(s, old.kr);
      if (snap) {
        const mapFile = <T extends { uuid: string }>(x: T): T => ({ ...x, uuid: renamed.get(x.uuid) ?? x.uuid });
        const next: PublishedSnapshot = {
          ...snap,
          descriptionMd: relink(snap.descriptionMd),
          files: snap.files.map(mapFile),
          projects: snap.projects.map((p) => ({ ...p, descriptionMd: relink(p.descriptionMd), files: p.files.map(mapFile) })),
        };
        snapshotEnc = sealSnapshot(keys.kr, next);
      }

      const c = fresh.columns;
      db.prepare(
        `UPDATE surveys SET kdf_salt = ?, admin_wrap = ?, ks_wrap_admin = ?, kr_wrap_admin = ?, secrets_enc = ?,
           sub_public_key = ?, sub_private_key_enc = ?, content_enc = ?, student_info_enc = ?, results_info_enc = ?,
           student_wrap = ?, student_wrap_legacy = NULL, results_wrap = ?, results_wrap_legacy = NULL,
           published_snapshot_enc = ?, pin_hash = ?, pin_fail_count = 0, pin_locked_until = NULL,
           admin_epoch = admin_epoch + 1, access_epoch = access_epoch + 1, results_epoch = results_epoch + 1,
           rev = rev + 1, updated_at = ?
         WHERE id = ?`,
      ).run(
        c.kdf_salt,
        c.admin_wrap,
        c.ks_wrap_admin,
        c.kr_wrap_admin,
        c.secrets_enc,
        c.sub_public_key,
        c.sub_private_key_enc,
        c.content_enc,
        c.student_info_enc,
        c.results_info_enc,
        c.student_wrap,
        c.results_wrap,
        snapshotEnc,
        hashPin(pin),
        deps.now(),
        s.id,
      );
      dropSessions(db, s.id, 'admin');
      dropSessions(db, s.id, 'student');
      dropSessions(db, s.id, 'results');
      return s.admin_epoch + 1;
    });
  } catch (e) {
    cleanupNew();
    throw e;
  }

  // 3. The old files are no longer referenced (and were encrypted with keys that are now gone).
  for (const f of rewritten.filter(moved)) unlinkQuiet(filePath(deps.filesDir, f.old.row.uuid));
  deps.log.info('survey.rekeyed', { surveyId: start.id, files: rewritten.length });
  return { adminToken, pin, keys, epoch };
}
