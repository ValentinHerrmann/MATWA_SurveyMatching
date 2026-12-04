import type { Hono } from 'hono';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, statSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FILE_VISIBILITIES, patchFileSchema, type FileVisibility } from '@matwa/shared';
import { immediate } from '../db/open';
import type { AppDeps } from '../deps';
import { ApiError, notFound, readJson } from '../http';
import {
  FILE_COLUMNS,
  fileDto,
  getProject,
  getSurveyById,
  visibleOnResults,
  visibleOnSurveyPage,
  type FileRow,
} from '../repo';
import { canSeeResults, hasAccessSession, isAdmin, requireAdmin } from '../sessions';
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

function detectMime(filename: string, head: Buffer, declared: string | undefined): string {
  const lower = filename.toLowerCase();
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  const d = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  // PDF must be proven by magic bytes; never trust a declared application/pdf.
  if (/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(d) && d !== 'application/pdf') return d;
  return 'application/octet-stream';
}

function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function registerFileRoutes(app: Hono, deps: AppDeps): void {
  const db = deps.db;

  app.put('/api/admin/:slug/files', async (c) => {
    const survey = requireAdmin(c, deps);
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
      if (!Number.isInteger(projectId) || !getProject(db, survey.id, projectId)) throw new ApiError(422, 'VALIDATION', 'Unknown project');
    }

    const uuid = randomUUID();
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
        `INSERT INTO files (uuid, survey_id, project_id, visibility, filename, mime, size, sha256, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'application/octet-stream', ?, NULL, 'uploading', ?)`,
      ).run(uuid, survey.id, projectId, visibility, filename, len, now);
    });

    const tmp = tmpPath(deps.filesDir, uuid);
    try {
      const body = c.req.raw.body;
      const hash = createHash('sha256');
      let count = 0;
      let head = Buffer.alloc(0);
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          count += chunk.length;
          if (count > len) {
            cb(new ApiError(400, 'BAD_REQUEST', 'Body longer than Content-Length'));
            return;
          }
          if (head.length < 8) head = Buffer.concat([head, chunk.subarray(0, 8 - head.length)]);
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      const source = body ? Readable.fromWeb(body as import('node:stream/web').ReadableStream) : Readable.from([]);
      await pipeline(source, counter, createWriteStream(tmp, { flags: 'wx', mode: 0o640 }));
      if (count !== len) throw new ApiError(400, 'BAD_REQUEST', 'Upload incomplete');
      const mime = detectMime(filename, head, c.req.header('content-type'));
      renameSync(tmp, filePath(deps.filesDir, uuid));
      db.prepare(`UPDATE files SET status = 'ready', sha256 = ?, mime = ? WHERE uuid = ?`).run(hash.digest('hex'), mime, uuid);
    } catch (e) {
      db.prepare('DELETE FROM files WHERE uuid = ?').run(uuid);
      unlinkQuiet(tmp);
      unlinkQuiet(filePath(deps.filesDir, uuid));
      if (e instanceof ApiError) throw e;
      deps.log.warn('upload.failed', { error: (e as Error).message });
      throw new ApiError(400, 'BAD_REQUEST', 'Upload failed');
    }
    const row = db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE uuid = ?`).get(uuid) as FileRow;
    return c.json(fileDto(row), 201);
  });

  const loadOwnFile = (surveyId: number, uuid: string): FileRow => {
    if (!isUuid(uuid)) throw notFound();
    const row = db
      .prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE uuid = ? AND survey_id = ? AND status = 'ready'`)
      .get(uuid, surveyId) as FileRow | undefined;
    if (!row) throw notFound();
    return row;
  };

  app.patch('/api/admin/:slug/files/:uuid', async (c) => {
    const survey = requireAdmin(c, deps);
    const f = loadOwnFile(survey.id, c.req.param('uuid'));
    const body = await readJson(c, patchFileSchema);
    if (body.projectId !== undefined && body.projectId !== null && !getProject(db, survey.id, body.projectId)) {
      throw new ApiError(422, 'VALIDATION', 'Unknown project');
    }
    db.prepare('UPDATE files SET filename = ?, visibility = ?, project_id = ? WHERE id = ?').run(
      body.filename !== undefined ? sanitizeFilename(body.filename) : f.filename,
      body.visibility ?? f.visibility,
      body.projectId === undefined ? f.project_id : body.projectId,
      f.id,
    );
    const row = db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ?`).get(f.id) as FileRow;
    return c.json(fileDto(row));
  });

  app.delete('/api/admin/:slug/files/:uuid', (c) => {
    const survey = requireAdmin(c, deps);
    const f = loadOwnFile(survey.id, c.req.param('uuid'));
    db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
    unlinkQuiet(filePath(deps.filesDir, f.uuid));
    return c.body(null, 204);
  });

  app.get('/api/files/:uuid', (c) => {
    const uuid = c.req.param('uuid');
    if (!isUuid(uuid)) throw notFound();
    const f = db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE uuid = ? AND status = 'ready'`).get(uuid) as FileRow | undefined;
    if (!f) throw notFound();
    const survey = getSurveyById(db, f.survey_id);
    if (!survey || survey.expires_at <= deps.now()) throw notFound();
    const allowed =
      isAdmin(c, deps, survey) ||
      (visibleOnSurveyPage(f.visibility) && hasAccessSession(c, deps, survey, 'student')) ||
      (visibleOnResults(f.visibility) && survey.status === 'published' && canSeeResults(c, deps, survey));
    if (!allowed) throw notFound();
    const path = filePath(deps.filesDir, f.uuid);
    if (!existsSync(path)) throw new ApiError(410, 'GONE', 'File is missing on the server');

    const isPdf = f.mime === 'application/pdf';
    const inline = isPdf && c.req.query('download') !== '1';
    const headers: Record<string, string> = {
      'Content-Length': String(statSync(path).size),
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', f.filename),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-cache',
    };
    if (isPdf) {
      headers['Content-Type'] = 'application/pdf';
      headers['Content-Security-Policy'] = "frame-ancestors 'self'";
      headers['X-Frame-Options'] = 'SAMEORIGIN';
    } else if (f.mime === 'text/markdown') {
      headers['Content-Type'] = 'text/plain; charset=utf-8';
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
    } else {
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
    }
    const stream = Readable.toWeb(createReadStream(path)) as unknown as ReadableStream;
    return c.body(stream, 200, headers);
  });
}
