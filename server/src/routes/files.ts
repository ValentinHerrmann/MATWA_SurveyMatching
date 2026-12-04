import type { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync } from 'node:fs';
import { pipeline as streamPipeline, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FILE_VISIBILITIES, patchFileSchema, type FileVisibility } from '@matwa/shared';
import { decryptStream, encryptStream, randomKey } from '../crypto';
import { immediate } from '../db/open';
import type { AppDeps } from '../deps';
import { ApiError, notFound, readJson } from '../http';
import {
  effectiveState,
  FILE_COLUMNS,
  fileDto,
  getProjectMeta,
  getSurveyById,
  openFileRow,
  sealFileMeta,
  visibleOnResults,
  visibleOnSurveyPage,
  wrapFileKey,
  type FileAccess,
  type FileRow,
  type OpenFile,
} from '../repo';
import { accessKey, adminAuth, requireAdmin, resultsKey } from '../sessions';
import { filePath, isUuid, tmpPath, unlinkQuiet } from '../storage';

export function sanitizeFilename(raw: string): string {
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    /* keep raw */
  }
  name = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\]/g, '_')
    .normalize('NFC')
    .trim();
  if (name === '' || name === '.' || name === '..') name = 'file';
  if (name.length > 255) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = name.slice(0, 255 - ext.length) + ext;
  }
  return name;
}

/** Raster images that are served inline (e.g. embedded in Markdown). Never SVG: it can carry script. */
export const INLINE_IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Bytes needed by `detectImage`. */
const HEAD_BYTES = 12;

function detectImage(head: Buffer): string | null {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  const ascii = head.toString('latin1');
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return 'image/gif';
  if (head.length >= 12 && ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Only images proven by their bytes at upload are served inline; older files may carry a merely declared image type. */
export function servesAsImage(f: { mime: string; sniffed: boolean }): boolean {
  return f.sniffed && INLINE_IMAGE_MIMES.includes(f.mime);
}

export function detectMime(filename: string, head: Buffer, declared: string | undefined): string {
  const lower = filename.toLowerCase();
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  const image = detectImage(head);
  if (image) return image;
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  const d = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  // PDF and inline images must be proven by magic bytes; never trust a declared type for them.
  if (/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(d) && d !== 'application/pdf' && !INLINE_IMAGE_MIMES.includes(d)) return d;
  return 'application/octet-stream';
}

function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function registerFileRoutes(app: Hono, deps: AppDeps): void {
  const db = deps.db;

  app.put('/api/admin/:slug/files', async (c) => {
    const { survey, keys } = requireAdmin(c, deps);
    const lenHeader = c.req.header('content-length');
    const len = Number(lenHeader);
    if (!lenHeader || !Number.isInteger(len) || len < 0) throw new ApiError(411, 'LENGTH_REQUIRED', 'Content-Length required');
    if (len > deps.config.fileMaxBytes) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'File too large', { maxBytes: deps.config.fileMaxBytes });
    }
    const rawName = c.req.header('x-filename');
    if (!rawName) throw new ApiError(400, 'BAD_REQUEST', 'X-Filename header required');
    const filename = sanitizeFilename(rawName);
    const visibility = (c.req.header('x-visibility') ?? 'both') as FileVisibility;
    if (!FILE_VISIBILITIES.includes(visibility)) throw new ApiError(422, 'VALIDATION', 'Invalid visibility');
    const projectHeader = c.req.header('x-project-id');
    let projectId: number | null = null;
    if (projectHeader) {
      projectId = Number(projectHeader);
      if (!Number.isInteger(projectId) || !getProjectMeta(db, survey.id, projectId)) throw new ApiError(422, 'VALIDATION', 'Unknown project');
    }

    const uuid = randomUUID();
    const fk = randomKey();
    const wrapped = wrapFileKey(fk, keys, visibility);
    const now = deps.now();
    immediate(db, () => {
      const agg = db
        .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files WHERE survey_id = ?')
        .get(survey.id) as { n: number; bytes: number };
      if (agg.n >= deps.config.maxFilesPerSurvey) throw new ApiError(413, 'QUOTA_EXCEEDED', 'Too many files in this survey');
      if (agg.bytes + len > deps.config.surveyMaxBytes) {
        throw new ApiError(413, 'QUOTA_EXCEEDED', 'Survey storage quota exceeded', { maxBytes: deps.config.surveyMaxBytes });
      }
      db.prepare(
        `INSERT INTO files (uuid, survey_id, project_id, visibility, size, status, created_at, meta_enc, key_admin, key_survey, key_results)
         VALUES (?, ?, ?, ?, ?, 'uploading', ?, ?, ?, ?, ?)`,
      ).run(
        uuid,
        survey.id,
        projectId,
        visibility,
        len,
        now,
        sealFileMeta(fk, filename, 'application/octet-stream'),
        wrapped.key_admin,
        wrapped.key_survey,
        wrapped.key_results,
      );
    });

    const tmp = tmpPath(deps.filesDir, uuid);
    try {
      const body = c.req.raw.body;
      let count = 0;
      let head = Buffer.alloc(0);
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          count += chunk.length;
          if (count > len) {
            cb(new ApiError(400, 'BAD_REQUEST', 'Body longer than Content-Length'));
            return;
          }
          if (head.length < HEAD_BYTES) head = Buffer.concat([head, chunk.subarray(0, HEAD_BYTES - head.length)]);
          cb(null, chunk);
        },
      });
      const source = body ? Readable.fromWeb(body as import('node:stream/web').ReadableStream) : Readable.from([]);
      // Encrypted before it touches the disk; the temp file never holds plaintext.
      await pipeline(source, counter, encryptStream(fk), createWriteStream(tmp, { flags: 'wx', mode: 0o640 }));
      if (count !== len) throw new ApiError(400, 'BAD_REQUEST', 'Upload incomplete');
      const mime = detectMime(filename, head, c.req.header('content-type'));
      renameSync(tmp, filePath(deps.filesDir, uuid));
      db.prepare(`UPDATE files SET status = 'ready', meta_enc = ? WHERE uuid = ?`).run(sealFileMeta(fk, filename, mime, INLINE_IMAGE_MIMES.includes(mime)), uuid);
    } catch (e) {
      db.prepare('DELETE FROM files WHERE uuid = ?').run(uuid);
      unlinkQuiet(tmp);
      unlinkQuiet(filePath(deps.filesDir, uuid));
      if (e instanceof ApiError) throw e;
      deps.log.warn('upload.failed', { error: (e as Error).message });
      throw new ApiError(400, 'BAD_REQUEST', 'Upload failed');
    }
    const row = db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE uuid = ?`).get(uuid) as FileRow;
    return c.json(fileDto(openFileRow(row, { tier: 'admin', ka: keys.ka })!), 201);
  });

  const loadOwnFile = (surveyId: number, uuid: string, access: FileAccess): OpenFile => {
    if (!isUuid(uuid)) throw notFound();
    const row = db
      .prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE uuid = ? AND survey_id = ? AND status = 'ready'`)
      .get(uuid, surveyId) as FileRow | undefined;
    const f = row ? openFileRow(row, access) : null;
    if (!f) throw notFound();
    return f;
  };

  app.patch('/api/admin/:slug/files/:uuid', async (c) => {
    const body = await readJson(c, patchFileSchema);
    const { survey, keys } = requireAdmin(c, deps);
    const access: FileAccess = { tier: 'admin', ka: keys.ka };
    const f = loadOwnFile(survey.id, c.req.param('uuid'), access);
    if (body.projectId !== undefined && body.projectId !== null && !getProjectMeta(db, survey.id, body.projectId)) {
      throw new ApiError(422, 'VALIDATION', 'Unknown project');
    }
    const visibility = body.visibility ?? f.row.visibility;
    const wrapped = wrapFileKey(f.key, keys, visibility);
    db.prepare(
      'UPDATE files SET meta_enc = ?, visibility = ?, project_id = ?, key_admin = ?, key_survey = ?, key_results = ? WHERE id = ?',
    ).run(
      sealFileMeta(f.key, body.filename !== undefined ? sanitizeFilename(body.filename) : f.filename, f.mime, f.sniffed),
      visibility,
      body.projectId === undefined ? f.row.project_id : body.projectId,
      wrapped.key_admin,
      wrapped.key_survey,
      wrapped.key_results,
      f.row.id,
    );
    const row = db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ?`).get(f.row.id) as FileRow;
    return c.json(fileDto(openFileRow(row, access)!));
  });

  app.delete('/api/admin/:slug/files/:uuid', (c) => {
    const { survey, keys } = requireAdmin(c, deps);
    const f = loadOwnFile(survey.id, c.req.param('uuid'), { tier: 'admin', ka: keys.ka });
    db.prepare('DELETE FROM files WHERE id = ?').run(f.row.id);
    unlinkQuiet(filePath(deps.filesDir, f.row.uuid));
    return c.body(null, 204);
  });

  /**
   * Download. Access is enforced twice: by the rules below, and cryptographically, because the file key can only be
   * unwrapped with the key of a tier that is allowed to read the file.
   */
  app.get('/api/files/:uuid', async (c) => {
    const uuid = c.req.param('uuid');
    if (!isUuid(uuid)) throw notFound();
    const row = db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE uuid = ? AND status = 'ready'`).get(uuid) as FileRow | undefined;
    if (!row) throw notFound();
    const survey = getSurveyById(db, row.survey_id);
    const now = deps.now();
    if (!survey || survey.expires_at <= now) throw notFound();

    let f: OpenFile | null = null;
    const admin = adminAuth(c, deps, survey);
    if (admin) f = openFileRow(row, { tier: 'admin', ka: admin.ka });
    if (!f && visibleOnSurveyPage(row.visibility)) {
      const ks = accessKey(c, deps, survey, 'student');
      // Students see what the survey page shows: no project files while in draft, none of withdrawn projects.
      let shown = ks !== null;
      if (shown && row.project_id !== null) {
        const p = db.prepare('SELECT withdrawn_at FROM projects WHERE id = ?').get(row.project_id) as { withdrawn_at: number | null } | undefined;
        shown = effectiveState(survey, now) !== 'draft' && p !== undefined && p.withdrawn_at === null;
      }
      if (shown) f = openFileRow(row, { tier: 'student', ks: ks! });
    }
    if (!f && visibleOnResults(row.visibility) && survey.status === 'published') {
      const kr = resultsKey(c, deps, survey);
      if (kr) f = openFileRow(row, { tier: 'results', kr });
    }
    if (!f) throw notFound();

    const path = filePath(deps.filesDir, row.uuid);
    if (!existsSync(path)) throw new ApiError(410, 'GONE', 'File is missing on the server');

    const isPdf = f.mime === 'application/pdf';
    const isImage = servesAsImage(f);
    const inline = (isPdf || isImage) && c.req.query('download') !== '1';
    const headers: Record<string, string> = {
      'Content-Length': String(row.size),
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', f.filename),
      'X-Content-Type-Options': 'nosniff',
      // Embedded images may be cached, but are revalidated on every use, so revoked access (rotated link, withdrawn option) applies at once.
      'Cache-Control': isImage ? 'private, no-cache' : 'private, no-store',
    };
    if (isPdf) {
      headers['Content-Type'] = 'application/pdf';
      headers['Content-Security-Policy'] = "frame-ancestors 'self'";
      headers['X-Frame-Options'] = 'SAMEORIGIN';
    } else if (isImage) {
      headers['Content-Type'] = f.mime;
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
      // A uuid's content never changes: after the access check above, a cached copy may be reused.
      headers['ETag'] = `"${row.uuid}"`;
      if (etagMatches(c.req.header('If-None-Match'), headers['ETag'])) {
        const { 'Content-Length': _len, ...rest } = headers;
        return c.body(null, 304, rest);
      }
    } else if (f.mime === 'text/markdown') {
      headers['Content-Type'] = 'text/plain; charset=utf-8';
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
    } else {
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
    }
    // A decryption failure (tampered or truncated file) aborts the response instead of sending garbage.
    const plain = streamPipeline(createReadStream(path), decryptStream(f.key), (err) => {
      if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        deps.log.error('download.failed', { uuid: row.uuid, error: err.message });
      }
    });
    const stream = Readable.toWeb(plain) as unknown as ReadableStream;
    return c.body(stream, 200, headers);
  });
}

/** RFC 9110 If-None-Match: a list of (possibly weak) entity tags, or `*`. */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((t) => {
    const tag = t.trim().replace(/^W\//, '');
    return tag === '*' || tag === etag;
  });
}
