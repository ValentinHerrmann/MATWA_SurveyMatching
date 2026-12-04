import type { Hono } from 'hono';
import {
  adminLoginSchema,
  adminSubmissionCreateSchema,
  adminSubmissionPatchSchema,
  cleanDisplayName,
  createAllocationSchema,
  deleteSurveySchema,
  formatInZone,
  instanceRequestSchema,
  InstanceError,
  normalizeName,
  patchProjectSchema,
  patchSurveySchema,
  projectInputSchema,
  projectOrderSchema,
  publishSchema,
  publishedSnapshotV1,
  rankProfile,
  transitionSchema,
  MAX_PROJECTS,
  type AllocationStats,
  type InstanceDto,
  type PublishedSnapshot,
} from '@matwa/shared';
import { hashPin, randomPin, randomToken, safeEqual, sha256Hex, verifyPin } from '../auth';
import { immediate } from '../db/open';
import type { AppDeps } from '../deps';
import { ApiError, notFound, parseId, rateLimited, readJson } from '../http';
import {
  adminSurveyDto,
  buildSurveyInstance,
  effectiveState,
  getProject,
  getSubmission,
  getSurveyById,
  getSurveyBySlug,
  isProjectReferenced,
  listAllocations,
  listFiles,
  listProjects,
  listSubmissions,
  rankingsBySubmission,
  visibleOnResults,
  writeRanking,
  type SurveyRow,
} from '../repo';
import { clientIp, LIMITS } from '../security';
import { endAdminSession, requireAdmin, startAdminSession } from '../sessions';
import { deleteSurvey } from '../storage';
import { validateDates } from './create';

/** Validate that every ranked project is an active project of the survey. */
export function validateRankingProjects(deps: AppDeps, surveyId: number, ranking: number[]): void {
  const active = new Set(listProjects(deps.db, surveyId, true).map((p) => p.id));
  for (const pid of ranking) {
    if (!active.has(pid)) throw new ApiError(422, 'VALIDATION', `Unknown or withdrawn project ${pid}`, [{ path: ['ranking'] }]);
  }
}

function nameTaken(): ApiError {
  return new ApiError(409, 'NAME_TAKEN', 'A submission with this name already exists');
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && 'code' in e && String((e as { code: unknown }).code).startsWith('SQLITE_CONSTRAINT_UNIQUE');
}

function csvCell(v: string): string {
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildSnapshot(deps: AppDeps, survey: SurveyRow, allocationId: number, now: number): PublishedSnapshot {
  const db = deps.db;
  const assignments = db
    .prepare('SELECT submission_id AS sid, project_id AS pid FROM allocation_assignments WHERE allocation_id = ?')
    .all(allocationId) as { sid: number; pid: number | null }[];
  const names = new Map(
    (db.prepare('SELECT id, name FROM submissions WHERE survey_id = ?').all(survey.id) as { id: number; name: string }[]).map(
      (r) => [r.id, r.name],
    ),
  );
  const projects = listProjects(db, survey.id);
  const assignedProjectIds = new Set(assignments.map((a) => a.pid).filter((p): p is number => p !== null));
  const files = listFiles(db, survey.id).filter((f) => visibleOnResults(f.visibility));
  const fileSnap = (f: (typeof files)[number]) => ({ uuid: f.uuid, filename: f.filename, mime: f.mime, size: f.size });
  const collator = new Intl.Collator('de', { sensitivity: 'base' });
  const snapshot: PublishedSnapshot = {
    v: 1,
    title: survey.title,
    descriptionMd: survey.description_md,
    publishedAt: now,
    allocationId,
    projects: projects
      .filter((p) => p.withdrawn_at === null || assignedProjectIds.has(p.id))
      .map((p) => ({
        projectId: p.id,
        title: p.title,
        descriptionMd: p.description_md,
        capacity: p.capacity,
        students: assignments
          .filter((a) => a.pid === p.id)
          .map((a) => names.get(a.sid) ?? '?')
          .sort(collator.compare),
        files: files.filter((f) => f.project_id === p.id).map(fileSnap),
      })),
    unmatched: assignments
      .filter((a) => a.pid === null)
      .map((a) => names.get(a.sid) ?? '?')
      .sort(collator.compare),
    files: files.filter((f) => f.project_id === null).map(fileSnap),
  };
  return publishedSnapshotV1.parse(snapshot);
}

export function registerAdminRoutes(app: Hono, deps: AppDeps): void {
  const db = deps.db;

  // ------------------------------------------------------------------ session
  app.post('/api/admin/:slug/session', async (c) => {
    const ip = clientIp(c, deps.config);
    const retry = deps.limiter.consume(`adminlogin:${ip}`, LIMITS.adminLoginIp.limit, LIMITS.adminLoginIp.windowMs);
    if (retry) throw rateLimited(retry);
    const body = await readJson(c, adminLoginSchema);
    const now = deps.now();
    const survey = getSurveyBySlug(db, c.req.param('slug'), now);
    const unauthorized = new ApiError(401, 'UNAUTHORIZED', 'Invalid admin link or PIN');
    if (!survey) throw unauthorized;
    if (!safeEqual(sha256Hex(body.token), survey.admin_token_hash)) throw unauthorized;
    // From here on the caller holds the secret admin token; only then do PIN failures count towards the lock.
    if (survey.pin_locked_until !== null && survey.pin_locked_until > now) {
      const ra = Math.ceil((survey.pin_locked_until - now) / 1000);
      throw new ApiError(429, 'LOCKED', 'Too many wrong PINs', { retryAfter: ra }, { 'Retry-After': String(ra) });
    }
    const { ok, needsRehash } = verifyPin(body.pin, survey.pin_hash);
    if (!ok) {
      const fails = survey.pin_fail_count + 1;
      if (fails >= LIMITS.pinMaxFails) {
        db.prepare('UPDATE surveys SET pin_fail_count = 0, pin_locked_until = ? WHERE id = ?').run(now + LIMITS.pinLockMs, survey.id);
      } else {
        db.prepare('UPDATE surveys SET pin_fail_count = ? WHERE id = ?').run(fails, survey.id);
      }
      throw new ApiError(401, 'UNAUTHORIZED', 'Invalid admin link or PIN', { attemptsLeft: Math.max(0, LIMITS.pinMaxFails - fails) });
    }
    db.prepare('UPDATE surveys SET pin_fail_count = 0, pin_locked_until = NULL WHERE id = ?').run(survey.id);
    if (needsRehash) db.prepare('UPDATE surveys SET pin_hash = ? WHERE id = ?').run(hashPin(body.pin), survey.id);
    startAdminSession(c, deps, survey);
    return c.body(null, 204);
  });

  app.delete('/api/admin/:slug/session', (c) => {
    const survey = requireAdmin(c, deps);
    endAdminSession(c, deps, survey);
    return c.body(null, 204);
  });

  app.post('/api/admin/:slug/credentials/rotate', (c) => {
    const survey = requireAdmin(c, deps);
    const token = randomToken();
    const pin = randomPin();
    const updated = immediate(db, () => {
      db.prepare(
        `UPDATE surveys SET admin_token_hash = ?, pin_hash = ?, admin_epoch = admin_epoch + 1, pin_fail_count = 0,
           pin_locked_until = NULL, updated_at = ? WHERE id = ?`,
      ).run(sha256Hex(token), hashPin(pin), deps.now(), survey.id);
      db.prepare('DELETE FROM admin_sessions WHERE survey_id = ?').run(survey.id);
      return getSurveyById(db, survey.id)!;
    });
    startAdminSession(c, deps, updated);
    return c.json({ adminToken: token, pin });
  });

  // ------------------------------------------------------------------ survey
  app.get('/api/admin/:slug', (c) => {
    const survey = requireAdmin(c, deps);
    return c.json(adminSurveyDto(db, survey, deps.now()));
  });

  app.patch('/api/admin/:slug', async (c) => {
    const survey = requireAdmin(c, deps);
    const body = await readJson(c, patchSurveySchema);
    const now = deps.now();
    if (body.rev !== survey.rev) throw new ApiError(409, 'STALE_REVISION', 'The survey was changed meanwhile; reload');
    const next = {
      title: body.title ?? survey.title,
      description_md: body.descriptionMd ?? survey.description_md,
      min_rank: body.minRank ?? survey.min_rank,
      max_rank: body.maxRank ?? survey.max_rank,
      comment_enabled: body.commentEnabled === undefined ? survey.comment_enabled : body.commentEnabled ? 1 : 0,
      closes_at: body.closesAt === undefined ? survey.closes_at : body.closesAt,
      expires_at: body.expiresAt ?? survey.expires_at,
      timezone: body.timezone ?? survey.timezone,
      access_code: body.accessCode ?? survey.access_code,
      results_mode: body.resultsMode ?? survey.results_mode,
      results_code: body.resultsCode === undefined ? survey.results_code : body.resultsCode,
    };
    if (next.min_rank > next.max_rank) throw new ApiError(422, 'VALIDATION', 'minRank > maxRank', [{ path: ['minRank'] }]);
    if (next.results_mode === 'code' && !next.results_code) {
      throw new ApiError(422, 'VALIDATION', 'Results code required', [{ path: ['resultsCode'] }]);
    }
    if (body.expiresAt !== undefined || body.closesAt !== undefined) {
      validateDates(now, next.closes_at, next.expires_at, { allowPastClose: true });
    }
    const accessChanged = next.access_code !== survey.access_code;
    const resultsChanged = next.results_code !== survey.results_code || next.results_mode !== survey.results_mode;
    db.prepare(
      `UPDATE surveys SET title = ?, description_md = ?, min_rank = ?, max_rank = ?, comment_enabled = ?, closes_at = ?,
         expires_at = ?, timezone = ?, access_code = ?, results_mode = ?, results_code = ?,
         access_epoch = access_epoch + ?, results_epoch = results_epoch + ?, rev = rev + 1, updated_at = ?
       WHERE id = ? AND rev = ?`,
    ).run(
      next.title,
      next.description_md,
      next.min_rank,
      next.max_rank,
      next.comment_enabled,
      next.closes_at,
      next.expires_at,
      next.timezone,
      next.access_code,
      next.results_mode,
      next.results_code,
      accessChanged ? 1 : 0,
      resultsChanged ? 1 : 0,
      now,
      survey.id,
      survey.rev,
    );
    return c.json(adminSurveyDto(db, getSurveyById(db, survey.id)!, now));
  });

  app.post('/api/admin/:slug/transition', async (c) => {
    const survey = requireAdmin(c, deps);
    const { to } = await readJson(c, transitionSchema);
    const now = deps.now();
    const invalid = (reason: string) => new ApiError(409, 'INVALID_TRANSITION', reason, { reason });
    if (to === 'open') {
      if (survey.status !== 'draft' && survey.status !== 'closed') throw invalid('not_draft_or_closed');
      if (listProjects(db, survey.id, true).length === 0) throw invalid('no_projects');
      if (survey.closes_at !== null && survey.closes_at <= now) throw invalid('deadline_passed');
    } else {
      if (survey.status !== 'open') throw invalid('not_open');
    }
    db.prepare('UPDATE surveys SET status = ?, rev = rev + 1, updated_at = ? WHERE id = ?').run(to, now, survey.id);
    return c.json(adminSurveyDto(db, getSurveyById(db, survey.id)!, now));
  });

  app.delete('/api/admin/:slug', async (c) => {
    const survey = requireAdmin(c, deps);
    const { confirmSlug } = await readJson(c, deleteSurveySchema);
    if (confirmSlug !== survey.slug) throw new ApiError(422, 'VALIDATION', 'Confirmation does not match');
    deleteSurvey(deps, survey.id);
    deps.log.info('survey.deleted', { slug: survey.slug });
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ projects
  app.post('/api/admin/:slug/projects', async (c) => {
    const survey = requireAdmin(c, deps);
    const body = await readJson(c, projectInputSchema);
    const now = deps.now();
    const id = immediate(db, () => {
      const count = (db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS maxpos FROM projects WHERE survey_id = ?').get(
        survey.id,
      ) as { n: number; maxpos: number });
      if (count.n >= MAX_PROJECTS) throw new ApiError(429, 'QUOTA_EXCEEDED', 'Too many projects');
      const info = db
        .prepare(
          `INSERT INTO projects (survey_id, position, title, description_md, capacity, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(survey.id, count.maxpos + 1, cleanDisplayName(body.title), body.descriptionMd, body.capacity, now, now);
      return Number(info.lastInsertRowid);
    });
    return c.json({ id }, 201);
  });

  app.patch('/api/admin/:slug/projects/:id', async (c) => {
    const survey = requireAdmin(c, deps);
    const project = getProject(db, survey.id, parseId(c.req.param('id')));
    if (!project) throw notFound();
    const body = await readJson(c, patchProjectSchema);
    const now = deps.now();
    db.prepare(
      `UPDATE projects SET title = ?, description_md = ?, capacity = ?, withdrawn_at = ?, updated_at = ? WHERE id = ?`,
    ).run(
      body.title === undefined ? project.title : cleanDisplayName(body.title),
      body.descriptionMd ?? project.description_md,
      body.capacity ?? project.capacity,
      body.withdrawn === undefined ? project.withdrawn_at : body.withdrawn ? (project.withdrawn_at ?? now) : null,
      now,
      project.id,
    );
    return c.body(null, 204);
  });

  app.put('/api/admin/:slug/projects/order', async (c) => {
    const survey = requireAdmin(c, deps);
    const { ids } = await readJson(c, projectOrderSchema);
    const existing = listProjects(db, survey.id).map((p) => p.id);
    if (ids.length !== existing.length || new Set(ids).size !== ids.length || !ids.every((i) => existing.includes(i))) {
      throw new ApiError(422, 'VALIDATION', 'Order must contain every project exactly once');
    }
    immediate(db, () => {
      const upd = db.prepare('UPDATE projects SET position = ? WHERE id = ?');
      ids.forEach((pid, idx) => upd.run(idx + 1, pid));
    });
    return c.body(null, 204);
  });

  app.delete('/api/admin/:slug/projects/:id', (c) => {
    const survey = requireAdmin(c, deps);
    const project = getProject(db, survey.id, parseId(c.req.param('id')));
    if (!project) throw notFound();
    immediate(db, () => {
      if (isProjectReferenced(db, project.id)) {
        throw new ApiError(409, 'PROJECT_REFERENCED', 'Project is ranked or assigned; withdraw it instead');
      }
      db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
    });
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ submissions
  app.get('/api/admin/:slug/submissions', (c) => {
    const survey = requireAdmin(c, deps);
    return c.json(listSubmissions(db, survey.id));
  });

  app.post('/api/admin/:slug/submissions', async (c) => {
    const survey = requireAdmin(c, deps);
    const body = await readJson(c, adminSubmissionCreateSchema);
    validateRankingProjects(deps, survey.id, body.ranking);
    const now = deps.now();
    const name = cleanDisplayName(body.name);
    try {
      const id = immediate(db, () => {
        const n = (db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE survey_id = ?').get(survey.id) as { n: number }).n;
        if (n >= deps.config.maxSubmissions) throw new ApiError(429, 'QUOTA_EXCEEDED', 'Too many submissions');
        const info = db
          .prepare(
            `INSERT INTO submissions (survey_id, name, name_norm, comment, locked, source, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, 'admin', ?, ?)`,
          )
          .run(survey.id, name, normalizeName(name), body.comment ?? null, now, now);
        const sid = Number(info.lastInsertRowid);
        writeRanking(db, sid, body.ranking);
        return sid;
      });
      return c.json(getSubmission(db, survey.id, id), 201);
    } catch (e) {
      if (isUniqueViolation(e)) throw nameTaken();
      throw e;
    }
  });

  app.patch('/api/admin/:slug/submissions/:id', async (c) => {
    const survey = requireAdmin(c, deps);
    const sub = getSubmission(db, survey.id, parseId(c.req.param('id')));
    if (!sub) throw notFound();
    const body = await readJson(c, adminSubmissionPatchSchema);
    if (body.ranking) validateRankingProjects(deps, survey.id, body.ranking);
    const now = deps.now();
    try {
      immediate(db, () => {
        const name = body.name !== undefined ? cleanDisplayName(body.name) : sub.name;
        db.prepare('UPDATE submissions SET name = ?, name_norm = ?, comment = ?, locked = ?, updated_at = ? WHERE id = ?').run(
          name,
          normalizeName(name),
          body.comment === undefined ? sub.comment : body.comment,
          body.locked === undefined ? (sub.locked ? 1 : 0) : body.locked ? 1 : 0,
          now,
          sub.id,
        );
        if (body.ranking) writeRanking(db, sub.id, body.ranking);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw nameTaken();
      throw e;
    }
    return c.json(getSubmission(db, survey.id, sub.id));
  });

  app.delete('/api/admin/:slug/submissions/:id', (c) => {
    const survey = requireAdmin(c, deps);
    const sub = getSubmission(db, survey.id, parseId(c.req.param('id')));
    if (!sub) throw notFound();
    db.prepare('DELETE FROM submissions WHERE id = ?').run(sub.id);
    return c.body(null, 204);
  });

  app.get('/api/admin/:slug/export.csv', (c) => {
    const survey = requireAdmin(c, deps);
    const projects = new Map(listProjects(db, survey.id).map((p) => [p.id, p.title]));
    const subs = listSubmissions(db, survey.id);
    const maxLen = subs.reduce((m, s) => Math.max(m, s.ranking.length), 0);
    const lang = (c.req.query('lang') ?? 'de') === 'en' ? 'en' : 'de';
    const header = [lang === 'de' ? 'Name' : 'Name', lang === 'de' ? 'Kommentar' : 'Comment'];
    for (let i = 1; i <= maxLen; i++) header.push(lang === 'de' ? `Wunsch ${i}` : `Choice ${i}`);
    header.push(lang === 'de' ? 'Abgegeben' : 'Submitted');
    const lines = [header.map(csvCell).join(';')];
    for (const s of subs) {
      const row = [s.name, s.comment ?? ''];
      for (let i = 0; i < maxLen; i++) row.push(s.ranking[i] !== undefined ? (projects.get(s.ranking[i]!) ?? '') : '');
      row.push(formatInZone(s.updatedAt, survey.timezone, lang === 'de' ? 'de-DE' : 'en-GB'));
      lines.push(row.map(csvCell).join(';'));
    }
    const csv = '﻿' + lines.join('\r\n') + '\r\n';
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="submissions-${survey.slug}.csv"`,
      'Cache-Control': 'no-store',
    });
  });

  // ------------------------------------------------------------------ matching
  app.post('/api/admin/:slug/instance', async (c) => {
    const survey = requireAdmin(c, deps);
    const body = await readJson(c, instanceRequestSchema);
    const seed = body.seed ?? randomToken(9);
    try {
      const { built, hash } = buildSurveyInstance(db, survey.id, seed);
      const dto: InstanceDto = {
        text: built.text,
        instanceHash: hash,
        seed: built.seed,
        studentMap: built.studentMap,
        projectMap: built.projectMap,
        excluded: built.excluded,
        warnings: built.warnings,
        totalCapacity: built.totalCapacity,
      };
      return c.json(dto);
    } catch (e) {
      if (e instanceof InstanceError) throw new ApiError(409, 'INSTANCE_ERROR', e.message, { reason: e.code });
      throw e;
    }
  });

  app.get('/api/admin/:slug/allocations', (c) => {
    const survey = requireAdmin(c, deps);
    return c.json(listAllocations(db, survey));
  });

  app.post('/api/admin/:slug/allocations', async (c) => {
    const survey = requireAdmin(c, deps);
    const body = await readJson(c, createAllocationSchema);
    let raw: string | null = null;
    if (body.rawResult !== undefined) {
      raw = JSON.stringify({ v: 1, data: body.rawResult });
      if (raw.length > 2 * 1024 * 1024) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Raw result too large');
    }
    const now = deps.now();
    const id = immediate(db, () => {
      let built;
      try {
        built = buildSurveyInstance(db, survey.id, body.seed);
      } catch (e) {
        if (e instanceof InstanceError) throw new ApiError(409, 'STALE_INSTANCE', 'Survey data changed; rebuild the instance');
        throw e;
      }
      if (built.hash !== body.instanceHash) {
        throw new ApiError(409, 'STALE_INSTANCE', 'Survey data changed since the instance was built; run the matching again');
      }
      const included = new Set(Object.values(built.built.studentMap));
      const seen = new Set<number>();
      for (const a of body.assignments) {
        if (!included.has(a.submissionId) || seen.has(a.submissionId)) {
          throw new ApiError(422, 'VALIDATION', `Invalid or duplicate submission ${a.submissionId}`);
        }
        seen.add(a.submissionId);
      }
      if (seen.size !== included.size) throw new ApiError(422, 'VALIDATION', 'Every student of the instance needs an entry');
      const active = new Map(listProjects(db, survey.id, true).map((p) => [p.id, p.capacity]));
      const load = new Map<number, number>();
      for (const a of body.assignments) {
        if (a.projectId === null) continue;
        if (!active.has(a.projectId)) throw new ApiError(422, 'VALIDATION', `Unknown or withdrawn project ${a.projectId}`);
        load.set(a.projectId, (load.get(a.projectId) ?? 0) + 1);
      }
      for (const [pid, n] of load) {
        if (n > (active.get(pid) ?? 0)) {
          throw new ApiError(422, 'CAPACITY_EXCEEDED', `Project ${pid} over capacity`, { projectId: pid, assigned: n });
        }
      }
      if (body.parentId) {
        const parent = db.prepare('SELECT 1 FROM allocations WHERE id = ? AND survey_id = ?').get(body.parentId, survey.id);
        if (!parent) throw new ApiError(422, 'VALIDATION', 'Unknown parent allocation');
      }
      const all = [
        ...body.assignments,
        ...built.built.excluded.map((e) => ({ submissionId: e.submissionId, projectId: null as number | null })),
      ];
      const profile = rankProfile(all, rankingsBySubmission(db, survey.id));
      const stats: AllocationStats = { v: 1, ...profile, matwa: body.matwaStats ?? {} };
      const info = db
        .prepare(
          `INSERT INTO allocations (survey_id, parent_id, algorithm, source, instance_hash, seed, raw_result, stats, label, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(survey.id, body.parentId ?? null, body.algorithm, body.source, body.instanceHash, body.seed, raw, JSON.stringify(stats), body.label ?? null, now);
      const aid = Number(info.lastInsertRowid);
      const ins = db.prepare('INSERT INTO allocation_assignments (allocation_id, submission_id, project_id) VALUES (?, ?, ?)');
      for (const a of all) ins.run(aid, a.submissionId, a.projectId);
      return aid;
    });
    const dto = listAllocations(db, getSurveyById(db, survey.id)!).find((a) => a.id === id);
    return c.json(dto, 201);
  });

  app.delete('/api/admin/:slug/allocations/:id', (c) => {
    const survey = requireAdmin(c, deps);
    const id = parseId(c.req.param('id'));
    const row = db.prepare('SELECT id FROM allocations WHERE id = ? AND survey_id = ?').get(id, survey.id);
    if (!row) throw notFound();
    if (survey.published_allocation_id === id) throw new ApiError(409, 'ALLOCATION_PUBLISHED', 'Unpublish first');
    db.prepare('DELETE FROM allocations WHERE id = ?').run(id);
    return c.body(null, 204);
  });

  app.post('/api/admin/:slug/publish', async (c) => {
    const survey = requireAdmin(c, deps);
    const { allocationId } = await readJson(c, publishSchema);
    const now = deps.now();
    const state = effectiveState(survey, now);
    if (!['closed', 'deadline_passed', 'published'].includes(state)) {
      throw new ApiError(409, 'INVALID_TRANSITION', 'Close the survey before publishing', { reason: 'not_closed' });
    }
    immediate(db, () => {
      const alloc = listAllocations(db, survey).find((a) => a.id === allocationId);
      if (!alloc) throw notFound();
      if (alloc.stale) throw new ApiError(409, 'STALE_INSTANCE', 'Survey data changed after this allocation was computed');
      const snapshot = buildSnapshot(deps, survey, allocationId, now);
      db.prepare(
        `UPDATE surveys SET status = 'published', published_allocation_id = ?, published_snapshot = ?, published_at = ?,
           rev = rev + 1, updated_at = ? WHERE id = ?`,
      ).run(allocationId, JSON.stringify(snapshot), now, now, survey.id);
    });
    return c.json(adminSurveyDto(db, getSurveyById(db, survey.id)!, now));
  });

  app.post('/api/admin/:slug/unpublish', (c) => {
    const survey = requireAdmin(c, deps);
    if (survey.status !== 'published') throw new ApiError(409, 'INVALID_TRANSITION', 'Not published', { reason: 'not_published' });
    const now = deps.now();
    db.prepare(
      `UPDATE surveys SET status = 'closed', published_allocation_id = NULL, published_snapshot = NULL, published_at = NULL,
         rev = rev + 1, updated_at = ? WHERE id = ?`,
    ).run(now, survey.id);
    return c.json(adminSurveyDto(db, getSurveyById(db, survey.id)!, now));
  });
}
