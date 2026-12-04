import type { Context, Hono } from 'hono';
import {
  cleanDisplayName,
  codeSchema,
  normalizeName,
  resultsUnlockSchema,
  studentSubmissionSchema,
  type LinkStatus,
  type ResultsInfoDto,
  type StudentSurveyDto,
  type StudentSurveyInfoDto,
  type SubmissionReceiptDto,
} from '@matwa/shared';
import { nameTag } from '../crypto';
import { immediate } from '../db/open';
import { demoAccessCode } from '../demo/registry';
import type { AppDeps } from '../deps';
import { ApiError, notFound, rateLimited, readJson } from '../http';
import {
  acceptsSubmissions,
  effectiveState,
  fileDto,
  getSurveyBySlug,
  listFiles,
  listProjectMeta,
  listProjects,
  sealSubmission,
  type FileAccess,
  type SurveyRow,
} from '../repo';
import { clientIp, LIMITS } from '../security';
import { accessKey, adminAuth, resultsKey, startAccessSession } from '../sessions';
import { parseLinkKey, readContent, readResultsInfo, readSnapshot, readStudentInfo, unlockResults, unlockStudent } from '../vault';

export const LINK_KEY_HEADER = 'x-link-key';

function loadSurvey(deps: AppDeps, slug: string): SurveyRow {
  const s = getSurveyBySlug(deps.db, slug, deps.now());
  if (!s) throw notFound();
  return s;
}

function linkKeyOf(c: Context): string | null {
  return parseLinkKey(c.req.header(LINK_KEY_HEADER));
}

/**
 * Shared brute-force protection for access and results codes: only failures count. `attempt` returns the unlocked key
 * or null; a wrong link key and a wrong code are indistinguishable to the caller.
 *
 * The survey-wide limit guards a guessable code against attackers spread over many IPs. Without a code (public
 * results) there is nothing guessable, only the 256-bit link key, so failures count per IP only: otherwise anyone who
 * knows the slug could lock every viewer out of public results.
 */
function checkCode(
  deps: AppDeps,
  ip: string,
  survey: SurveyRow,
  kind: 'access' | 'results',
  attempt: () => Buffer | null,
  surveyWide = true,
): Buffer {
  const kIp = `codefail:${kind}:${survey.id}:${ip}`;
  const kSurvey = `codefail:${kind}:${survey.id}`;
  const r1 = deps.limiter.check(kIp, LIMITS.codeFailIpSurvey.limit);
  const r2 = surveyWide ? deps.limiter.check(kSurvey, LIMITS.codeFailSurvey.limit) : 0;
  if (r1 || r2) throw rateLimited(Math.max(r1, r2));
  const key = attempt();
  if (!key) {
    deps.limiter.hit(kIp, LIMITS.codeFailIpSurvey.windowMs);
    if (surveyWide) deps.limiter.hit(kSurvey, LIMITS.codeFailSurvey.windowMs);
    throw new ApiError(401, 'UNAUTHORIZED', 'Wrong code');
  }
  return key;
}

export function registerStudentRoutes(app: Hono, deps: AppDeps): void {
  const db = deps.db;

  /** KS for this request: admin session, or student session. */
  const studentKeys = (c: Context, survey: SurveyRow): { ks: Buffer; admin: boolean } | null => {
    const admin = adminAuth(c, deps, survey);
    if (admin) return { ks: admin.ks, admin: true };
    const ks = accessKey(c, deps, survey, 'student');
    return ks ? { ks, admin: false } : null;
  };

  app.get('/api/s/:slug', (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    const linkKey = linkKeyOf(c);
    const info = linkKey ? readStudentInfo(survey, linkKey) : null;
    const keys = studentKeys(c, survey);
    const linkStatus: LinkStatus = info ? 'ok' : !linkKey && survey.student_wrap_legacy ? 'legacy' : 'invalid';
    const resultsAvailable = survey.status === 'published' && survey.results_mode !== 'private';
    const body: StudentSurveyInfoDto & { unlocked: boolean } = {
      title: info?.title ?? (keys ? readContent(survey, keys.ks).title : null),
      linkStatus,
      effectiveState: effectiveState(survey, deps.now()),
      closesAt: survey.closes_at,
      timezone: survey.timezone,
      resultsAvailable,
      // Only for students who unlocked the survey: the student link alone must not open the results.
      resultsLinkKey: resultsAvailable && info && keys ? info.resultsLinkKey : null,
      unlocked: keys !== null,
      demo: (() => {
        const accessCode = demoAccessCode(db, survey.slug);
        return accessCode ? { accessCode } : null;
      })(),
    };
    return c.json(body);
  });

  app.post('/api/s/:slug/unlock', async (c) => {
    const { code } = await readJson(c, codeSchema);
    const survey = loadSurvey(deps, c.req.param('slug'));
    const linkKey = linkKeyOf(c);
    // The demo's access code is public: no survey-wide lock that anyone could trigger.
    const ks = checkCode(deps, clientIp(c, deps.config), survey, 'access', () => unlockStudent(survey, linkKey, code.trim()), demoAccessCode(db, survey.slug) === null);
    startAccessSession(c, deps, survey, 'student', ks);
    return c.body(null, 204);
  });

  app.get('/api/s/:slug/survey', (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    const keys = studentKeys(c, survey);
    if (!keys) throw new ApiError(401, 'UNAUTHORIZED', 'Access code required');
    const { ks, admin } = keys;
    const state = effectiveState(survey, deps.now());
    const access: FileAccess = { tier: 'student', ks };
    const files = listFiles(db, survey.id, access);
    const projects = listProjects(db, survey.id, ks, true);
    const activeCount = projects.length;
    const content = readContent(survey, ks);
    const body: StudentSurveyDto = {
      title: content.title,
      descriptionMd: content.descriptionMd,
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
              files: files.filter((f) => f.row.project_id === p.id).map(fileDto),
            })),
      files: files.filter((f) => f.row.project_id === null).map(fileDto),
      demo: demoAccessCode(db, survey.slug) !== null,
    };
    return c.json(body);
  });

  app.post('/api/s/:slug/submissions', async (c) => {
    const body = await readJson(c, studentSubmissionSchema);
    const survey = loadSurvey(deps, c.req.param('slug'));
    const ks = accessKey(c, deps, survey, 'student');
    if (!ks) throw new ApiError(401, 'UNAUTHORIZED', 'Access code required');
    const ip = clientIp(c, deps.config);
    const retry = deps.limiter.consume(`submit:${ip}`, LIMITS.submitIp.limit, LIMITS.submitIp.windowMs);
    if (retry) throw rateLimited(retry);
    const now = deps.now();
    if (!acceptsSubmissions(survey, now)) throw new ApiError(403, 'CLOSED', 'This survey does not accept submissions');

    const active = new Set(listProjectMeta(db, survey.id, true).map((p) => p.id));
    for (const pid of body.ranking) {
      if (!active.has(pid)) throw new ApiError(422, 'VALIDATION', 'Unknown project in ranking', [{ path: ['ranking'] }]);
    }
    const minRank = Math.min(survey.min_rank, active.size);
    const maxRank = Math.min(survey.max_rank, active.size);
    if (body.ranking.length < minRank || body.ranking.length > maxRank) {
      throw new ApiError(422, 'VALIDATION', `Rank between ${minRank} and ${maxRank} projects`, [
        { path: ['ranking'], minRank, maxRank },
      ]);
    }
    const comment = survey.comment_enabled === 1 ? (body.comment?.trim() || null) : null;
    const name = cleanDisplayName(body.name);
    const tag = nameTag(ks, normalizeName(name));
    const dataEnc = sealSubmission(survey.sub_public_key, { name, comment, ranking: body.ranking });

    try {
      immediate(db, () => {
        const existing = db
          .prepare('SELECT id, locked FROM submissions WHERE survey_id = ? AND name_tag = ?')
          .get(survey.id, tag) as { id: number; locked: number } | undefined;
        if (existing && existing.locked === 1) throw new ApiError(409, 'NAME_TAKEN', 'This name has already submitted');
        if (existing) {
          db.prepare(`UPDATE submissions SET data_enc = ?, locked = 1, source = 'student', updated_at = ? WHERE id = ?`).run(
            dataEnc,
            now,
            existing.id,
          );
        } else {
          const n = (db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE survey_id = ?').get(survey.id) as { n: number }).n;
          if (n >= deps.config.maxSubmissions) throw new ApiError(429, 'QUOTA_EXCEEDED', 'Submission limit reached');
          db.prepare(
            `INSERT INTO submissions (survey_id, name_tag, data_enc, locked, source, created_at, updated_at)
             VALUES (?, ?, ?, 1, 'student', ?, ?)`,
          ).run(survey.id, tag, dataEnc, now, now);
        }
      });
    } catch (e) {
      if (typeof e === 'object' && e && 'code' in e && String((e as { code: unknown }).code).startsWith('SQLITE_CONSTRAINT_UNIQUE')) {
        throw new ApiError(409, 'NAME_TAKEN', 'This name has already submitted');
      }
      throw e;
    }
    const titles = new Map(listProjects(db, survey.id, ks, true).map((p) => [p.id, p.title]));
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
    const linkKey = linkKeyOf(c);
    const info = linkKey ? readResultsInfo(survey, linkKey) : null;
    const admin = adminAuth(c, deps, survey);
    const kr = resultsKey(c, deps, survey);
    const published = survey.status === 'published';
    const linkStatus: LinkStatus = info ? 'ok' : !linkKey && survey.results_wrap_legacy ? 'legacy' : 'invalid';
    const body: ResultsInfoDto = {
      title: info?.title ?? (admin ? readContent(survey, admin.ks).title : null),
      linkStatus,
      published: published && (survey.results_mode !== 'private' || admin !== null),
      needsCode: published && survey.results_mode === 'code' && !kr,
      unlocked: kr !== null,
    };
    return c.json(body);
  });

  app.post('/api/r/:slug/unlock', async (c) => {
    const { code } = await readJson(c, resultsUnlockSchema);
    const survey = loadSurvey(deps, c.req.param('slug'));
    if (survey.results_mode === 'private' || survey.status !== 'published') throw notFound();
    const linkKey = linkKeyOf(c);
    const kr = checkCode(
      deps,
      clientIp(c, deps.config),
      survey,
      'results',
      () => unlockResults(survey, linkKey, (code ?? '').trim()),
      survey.results_mode === 'code',
    );
    startAccessSession(c, deps, survey, 'results', kr);
    return c.body(null, 204);
  });

  app.get('/api/r/:slug/results', (c) => {
    const survey = loadSurvey(deps, c.req.param('slug'));
    if (survey.status !== 'published' || !survey.published_snapshot_enc) throw notFound();
    const kr = resultsKey(c, deps, survey);
    if (!kr) {
      if (survey.results_mode !== 'private') throw new ApiError(401, 'UNAUTHORIZED', 'Results link or code required');
      throw notFound();
    }
    const snap = readSnapshot(survey, kr)!;
    // Attach file kinds for rendering; files no longer visible on the results page count as missing.
    const kinds = new Map(listFiles(db, survey.id, { tier: 'results', kr }).map((f) => [f.row.uuid, fileDto(f).kind]));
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
