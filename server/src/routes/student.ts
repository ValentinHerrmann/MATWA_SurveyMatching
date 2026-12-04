import type { Hono } from 'hono';
import {
  cleanDisplayName,
  codeSchema,
  normalizeName,
  publishedSnapshotV1,
  studentSubmissionSchema,
  type StudentSurveyDto,
  type StudentSurveyInfoDto,
  type SubmissionReceiptDto,
} from '@matwa/shared';
import { safeEqual } from '../auth';
import { immediate } from '../db/open';
import type { AppDeps } from '../deps';
import { ApiError, notFound, rateLimited, readJson } from '../http';
import {
  acceptsSubmissions,
  effectiveState,
  fileDto,
  getSurveyBySlug,
  listFiles,
  listProjects,
  visibleOnSurveyPage,
  writeRanking,
  type SurveyRow,
} from '../repo';
import { clientIp, LIMITS } from '../security';
import { canSeeResults, hasAccessSession, isAdmin, startAccessSession } from '../sessions';

function loadSurvey(deps: AppDeps, slug: string): SurveyRow {
  const s = getSurveyBySlug(deps.db, slug, deps.now());
  if (!s) throw notFound();
  return s;
}

/** Shared brute-force protection for access and results codes: only failures count. */
function checkCode(deps: AppDeps, ip: string, survey: SurveyRow, kind: 'access' | 'results', given: string, expected: string | null): void {
  const kIp = `codefail:${kind}:${survey.id}:${ip}`;
  const kSurvey = `codefail:${kind}:${survey.id}`;
  const r1 = deps.limiter.check(kIp, LIMITS.codeFailIpSurvey.limit);
  const r2 = deps.limiter.check(kSurvey, LIMITS.codeFailSurvey.limit);
  if (r1 || r2) throw rateLimited(Math.max(r1, r2));
  if (!expected || !safeEqual(given.trim(), expected)) {
    deps.limiter.hit(kIp, LIMITS.codeFailIpSurvey.windowMs);
    deps.limiter.hit(kSurvey, LIMITS.codeFailSurvey.windowMs);
    throw new ApiError(401, 'UNAUTHORIZED', 'Wrong code');
  }
}

export function registerStudentRoutes(app: Hono, deps: AppDeps): void {
  const db = deps.db;

  app.get('/api/s/:slug', (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    const body: StudentSurveyInfoDto & { unlocked: boolean } = {
      title: survey.title,
      effectiveState: effectiveState(survey, deps.now()),
      closesAt: survey.closes_at,
      timezone: survey.timezone,
      resultsAvailable: survey.status === 'published' && survey.results_mode !== 'private',
      unlocked: hasAccessSession(c, deps, survey, 'student') || isAdmin(c, deps, survey),
    };
    return c.json(body);
  });

  app.post('/api/s/:slug/unlock', async (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    const { code } = await readJson(c, codeSchema);
    checkCode(deps, clientIp(c, deps.config), survey, 'access', code, survey.access_code);
    startAccessSession(c, deps, survey, 'student');
    return c.body(null, 204);
  });

  app.get('/api/s/:slug/survey', (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    const admin = isAdmin(c, deps, survey);
    if (!admin && !hasAccessSession(c, deps, survey, 'student')) throw new ApiError(401, 'UNAUTHORIZED', 'Access code required');
    const state = effectiveState(survey, deps.now());
    const files = listFiles(db, survey.id).filter((f) => visibleOnSurveyPage(f.visibility));
    const projects = listProjects(db, survey.id, true);
    const activeCount = projects.length;
    const body: StudentSurveyDto = {
      title: survey.title,
      descriptionMd: survey.description_md,
      effectiveState: state,
      closesAt: survey.closes_at,
      timezone: survey.timezone,
      minRank: Math.min(survey.min_rank, Math.max(activeCount, 1)),
      maxRank: Math.min(survey.max_rank, Math.max(activeCount, 1)),
      commentEnabled: survey.comment_enabled === 1,
      projects:
        state === 'draft' && !admin
          ? []
          : projects.map((p) => ({
              id: p.id,
              title: p.title,
              descriptionMd: p.description_md,
              capacity: p.capacity,
              files: files.filter((f) => f.project_id === p.id).map(fileDto),
            })),
      files: files.filter((f) => f.project_id === null).map(fileDto),
    };
    return c.json(body);
  });

  app.post('/api/s/:slug/submissions', async (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    if (!hasAccessSession(c, deps, survey, 'student')) throw new ApiError(401, 'UNAUTHORIZED', 'Access code required');
    const ip = clientIp(c, deps.config);
    const retry = deps.limiter.consume(`submit:${ip}`, LIMITS.submitIp.limit, LIMITS.submitIp.windowMs);
    if (retry) throw rateLimited(retry);
    const body = await readJson(c, studentSubmissionSchema);
    const now = deps.now();
    if (!acceptsSubmissions(survey, now)) throw new ApiError(403, 'CLOSED', 'This survey does not accept submissions');

    const projects = listProjects(db, survey.id, true);
    const titles = new Map(projects.map((p) => [p.id, p.title]));
    for (const pid of body.ranking) {
      if (!titles.has(pid)) throw new ApiError(422, 'VALIDATION', 'Unknown project in ranking', [{ path: ['ranking'] }]);
    }
    const minRank = Math.min(survey.min_rank, projects.length);
    const maxRank = Math.min(survey.max_rank, projects.length);
    if (body.ranking.length < minRank || body.ranking.length > maxRank) {
      throw new ApiError(422, 'VALIDATION', `Rank between ${minRank} and ${maxRank} projects`, [
        { path: ['ranking'], minRank, maxRank },
      ]);
    }
    const comment = survey.comment_enabled === 1 ? (body.comment?.trim() || null) : null;
    const name = cleanDisplayName(body.name);
    const norm = normalizeName(name);

    try {
      immediate(db, () => {
        const existing = db
          .prepare('SELECT id, locked FROM submissions WHERE survey_id = ? AND name_norm = ?')
          .get(survey.id, norm) as { id: number; locked: number } | undefined;
        if (existing && existing.locked === 1) throw new ApiError(409, 'NAME_TAKEN', 'This name has already submitted');
        let sid: number;
        if (existing) {
          db.prepare(
            `UPDATE submissions SET name = ?, comment = ?, locked = 1, source = 'student', updated_at = ? WHERE id = ?`,
          ).run(name, comment, now, existing.id);
          sid = existing.id;
        } else {
          const n = (db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE survey_id = ?').get(survey.id) as { n: number }).n;
          if (n >= deps.config.maxSubmissions) throw new ApiError(429, 'QUOTA_EXCEEDED', 'Submission limit reached');
          const info = db
            .prepare(
              `INSERT INTO submissions (survey_id, name, name_norm, comment, locked, source, created_at, updated_at)
               VALUES (?, ?, ?, ?, 1, 'student', ?, ?)`,
            )
            .run(survey.id, name, norm, comment, now, now);
          sid = Number(info.lastInsertRowid);
        }
        writeRanking(db, sid, body.ranking);
      });
    } catch (e) {
      if (typeof e === 'object' && e && 'code' in e && String((e as { code: unknown }).code).startsWith('SQLITE_CONSTRAINT_UNIQUE')) {
        throw new ApiError(409, 'NAME_TAKEN', 'This name has already submitted');
      }
      throw e;
    }
    const receipt: SubmissionReceiptDto = {
      name,
      ranking: body.ranking.map((id) => ({ id, title: titles.get(id) ?? '' })),
      comment,
      submittedAt: now,
    };
    return c.json(receipt, 201);
  });

  // ------------------------------------------------------------------ results
  app.get('/api/r/:slug', (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    const published = survey.status === 'published';
    return c.json({
      title: survey.title,
      published: published && (survey.results_mode !== 'private' || isAdmin(c, deps, survey)),
      needsCode: published && survey.results_mode === 'code' && !canSeeResults(c, deps, survey),
    });
  });

  app.post('/api/r/:slug/unlock', async (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    if (survey.results_mode !== 'code') throw notFound();
    const { code } = await readJson(c, codeSchema);
    checkCode(deps, clientIp(c, deps.config), survey, 'results', code, survey.results_code);
    startAccessSession(c, deps, survey, 'results');
    return c.body(null, 204);
  });

  app.get('/api/r/:slug/results', (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    if (survey.status !== 'published' || !survey.published_snapshot) throw notFound();
    if (!canSeeResults(c, deps, survey)) {
      if (survey.results_mode === 'code') throw new ApiError(401, 'UNAUTHORIZED', 'Results code required');
      throw notFound();
    }
    const snap = publishedSnapshotV1.parse(JSON.parse(survey.published_snapshot));
    // Attach file kinds for rendering.
    const kinds = new Map(listFiles(db, survey.id).map((f) => [f.uuid, fileDto(f).kind]));
    const withKind = <T extends { uuid: string; filename: string; mime: string }>(f: T) => ({
      ...f,
      kind: kinds.get(f.uuid) ?? 'other',
      missing: !kinds.has(f.uuid),
    });
    return c.json({
      ...snap,
      files: snap.files.map(withKind),
      projects: snap.projects.map((p) => ({ ...p, files: p.files.map(withKind) })),
    });
  });
}
