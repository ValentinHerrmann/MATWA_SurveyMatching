import type { Context, Hono } from 'hono';
import {
  adminLoginSchema,
  adminSubmissionBulkSchema,
  adminSubmissionCreateSchema,
  adminSubmissionPatchSchema,
  cleanDisplayName,
  createAllocationSchema,
  deleteSurveySchema,
  formatInZone,
  instanceRequestSchema,
  InstanceError,
  linkRotateSchema,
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
  type BulkSubmissionResultDto,
  type InstanceDto,
  type PublishedSnapshot,
} from '@matwa/shared';
import { hashPin, randomPin, randomToken, verifyPin } from '../auth';
import { nameTag, seal } from '../crypto';
import { immediate } from '../db/open';
import { isDemoSlug } from '../demo/registry';
import type { AppDeps } from '../deps';
import { ApiError, notFound, parseId, rateLimited, readJson } from '../http';
import {
  AdminView,
  adminSurveyDto,
  buildSurveyInstance,
  decryptProject,
  effectiveState,
  getProjectMeta,
  getSurveyBySlug,
  isProjectReferenced,
  listAllocations,
  listProjectMeta,
  rankingsBySubmission,
  sealAllocationLabel,
  sealProject,
  sealRawResult,
  sealSubmission,
  visibleOnResults,
} from '../repo';
import { clientIp, LIMITS } from '../security';
import { dropSessions, endAdminSession, requireAdmin, startAdminSession } from '../sessions';
import { rekeySurvey } from '../rekey';
import { deleteSurvey } from '../storage';
import {
  adminKekForToken,
  randomLinkKey,
  sealContent,
  sealResultsInfo,
  sealResultsWrap,
  sealSecrets,
  sealSnapshot,
  sealStudentInfo,
  sealStudentWrap,
  unwrapAdminKey,
  type Secrets,
} from '../vault';
import { validateDates } from './create';

/** Validate that every ranked project is an active project of the survey. */
export function validateRankingProjects(deps: AppDeps, surveyId: number, ranking: number[]): void {
  const active = new Set(listProjectMeta(deps.db, surveyId, true).map((p) => p.id));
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

export function buildSnapshot(view: AdminView, allocationId: number, now: number): PublishedSnapshot {
  const db = view.db;
  const assignments = db
    .prepare('SELECT submission_id AS sid, project_id AS pid FROM allocation_assignments WHERE allocation_id = ?')
    .all(allocationId) as { sid: number; pid: number | null }[];
  const names = new Map(view.submissions().map((s) => [s.id, s.name]));
  const projects = view.projects();
  const content = view.content();
  const assignedProjectIds = new Set(assignments.map((a) => a.pid).filter((p): p is number => p !== null));
  const files = view.files().filter((f) => visibleOnResults(f.row.visibility));
  const fileSnap = (f: (typeof files)[number]) => ({ uuid: f.row.uuid, filename: f.filename, mime: f.mime, size: f.row.size });
  const collator = new Intl.Collator('de', { sensitivity: 'base' });
  const snapshot: PublishedSnapshot = {
    v: 1,
    title: content.title,
    descriptionMd: content.descriptionMd,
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
        files: files.filter((f) => f.row.project_id === p.id).map(fileSnap),
      })),
    unmatched: assignments
      .filter((a) => a.pid === null)
      .map((a) => names.get(a.sid) ?? '?')
      .sort(collator.compare),
    files: files.filter((f) => f.row.project_id === null).map(fileSnap),
  };
  return publishedSnapshotV1.parse(snapshot);
}

export function registerAdminRoutes(app: Hono, deps: AppDeps): void {
  const db = deps.db;
  // Write routes read the request body BEFORE loading the survey and its keys: after that, no await may come before the
  // write, so a concurrent change (code change, link rotation, re-encryption) cannot slip in between.
  const adminView = (c: Context): AdminView => {
    const { survey, keys } = requireAdmin(c, deps);
    return new AdminView(db, survey, keys);
  };
  const dto = (view: AdminView) => adminSurveyDto(view.refresh(), deps.now());

  // ------------------------------------------------------------------ session
  app.post('/api/admin/:slug/session', async (c) => {
    const ip = clientIp(c, deps.config);
    // The demo's credentials are public, so guessing is pointless there; a whole class behind one school network may
    // open it at once. It gets its own, wider limit.
    const demo = isDemoSlug(db, c.req.param('slug'));
    const lim = demo ? LIMITS.demoLoginIp : LIMITS.adminLoginIp;
    const retry = deps.limiter.consume(`${demo ? 'demologin' : 'adminlogin'}:${ip}`, lim.limit, lim.windowMs);
    if (retry) throw rateLimited(retry);
    const body = await readJson(c, adminLoginSchema);
    const now = deps.now();
    const survey = getSurveyBySlug(db, c.req.param('slug'), now);
    const unauthorized = new ApiError(401, 'UNAUTHORIZED', 'Invalid admin link or PIN');
    if (!survey) throw unauthorized;
    // The admin token is verified by unwrapping the admin key with it; the database holds no token hash.
    const ka = unwrapAdminKey(survey, body.token);
    if (!ka) throw unauthorized;
    // From here on the caller holds the secret admin token; only then do PIN failures count towards the lock.
    if (survey.pin_locked_until !== null && survey.pin_locked_until > now) {
      const ra = Math.ceil((survey.pin_locked_until - now) / 1000);
      throw new ApiError(429, 'LOCKED', 'Too many wrong PINs', { retryAfter: ra }, { 'Retry-After': String(ra) });
    }
    const { ok, needsRehash } = verifyPin(body.pin, survey.pin_hash);
    // The demo's PIN is public; counting failures would only let anyone lock visitors out.
    if (!ok && isDemoSlug(db, survey.slug)) throw unauthorized;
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
    startAdminSession(c, deps, survey, ka);
    return c.body(null, 204);
  });

  app.delete('/api/admin/:slug/session', (c) => {
    const { survey } = requireAdmin(c, deps);
    endAdminSession(c, deps, survey);
    return c.body(null, 204);
  });

  app.post('/api/admin/:slug/credentials/rotate', (c) => {
    const { survey, keys } = requireAdmin(c, deps);
    const token = randomToken();
    const pin = randomPin();
    const epoch = immediate(db, () => {
      db.prepare(
        `UPDATE surveys SET admin_wrap = ?, pin_hash = ?, admin_epoch = admin_epoch + 1, pin_fail_count = 0,
           pin_locked_until = NULL, updated_at = ? WHERE id = ?`,
      ).run(seal(adminKekForToken(survey, token), keys.ka, 'admin-key'), hashPin(pin), deps.now(), survey.id);
      dropSessions(db, survey.id, 'admin');
      return survey.admin_epoch + 1;
    });
    startAdminSession(c, deps, { ...survey, admin_epoch: epoch }, keys.ka);
    return c.json({ adminToken: token, pin });
  });

  /**
   * Re-encrypt the survey under new keys (see rekey.ts). Issues a new admin link + PIN and new survey and results links;
   * every old link and session stops working.
   */
  app.post('/api/admin/:slug/rekey', async (c) => {
    const view = adminView(c);
    const { adminToken, pin, keys, epoch } = await rekeySurvey(deps, view);
    startAdminSession(c, deps, { ...view.survey, admin_epoch: epoch }, keys.ka);
    return c.json({ adminToken, pin });
  });

  /**
   * New student or results link key. Old links (including legacy links without a key) stop working and existing
   * sessions of that kind end.
   */
  app.post('/api/admin/:slug/links/rotate', async (c) => {
    const { target } = await readJson(c, linkRotateSchema);
    const view = adminView(c);
    const { survey, keys } = view;
    const secrets = view.secrets();
    const title = view.content().title;
    const next: Secrets = { ...secrets };
    if (target === 'student') next.studentLinkKey = randomLinkKey();
    else next.resultsLinkKey = randomLinkKey();
    immediate(db, () => {
      let changes: number;
      if (target === 'student') {
        changes = db.prepare(
          `UPDATE surveys SET secrets_enc = ?, student_wrap = ?, student_wrap_legacy = NULL, student_info_enc = ?,
             access_epoch = access_epoch + 1, rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ?`,
        ).run(
          sealSecrets(keys.ka, next),
          sealStudentWrap(survey, keys.ks, next.studentLinkKey, next.accessCode),
          sealStudentInfo(survey, next.studentLinkKey, title, next.resultsLinkKey),
          deps.now(),
          survey.id,
          survey.rev,
        ).changes;
      } else {
        changes = db.prepare(
          `UPDATE surveys SET secrets_enc = ?, results_wrap = ?, results_wrap_legacy = NULL, results_info_enc = ?,
             student_info_enc = ?, results_epoch = results_epoch + 1, rev = rev + 1, updated_at = ? WHERE id = ? AND rev = ?`,
        ).run(
          sealSecrets(keys.ka, next),
          sealResultsWrap(survey, keys.kr, survey.results_mode, next.resultsLinkKey, next.resultsCode),
          sealResultsInfo(survey, next.resultsLinkKey, title),
          sealStudentInfo(survey, next.studentLinkKey, title, next.resultsLinkKey),
          deps.now(),
          survey.id,
          survey.rev,
        ).changes;
      }
      if (changes !== 1) throw new ApiError(409, 'STALE_REVISION', 'The survey was changed meanwhile; reload');
      dropSessions(db, survey.id, target);
    });
    return c.json(dto(view));
  });

  // ------------------------------------------------------------------ survey
  app.get('/api/admin/:slug', (c) => c.json(adminSurveyDto(adminView(c), deps.now())));

  app.patch('/api/admin/:slug', async (c) => {
    const body = await readJson(c, patchSurveySchema);
    const view = adminView(c);
    const { survey, keys } = view;
    const now = deps.now();
    if (body.rev !== survey.rev) throw new ApiError(409, 'STALE_REVISION', 'The survey was changed meanwhile; reload');
    const content = view.content();
    const secrets = view.secrets();
    const next = {
      title: body.title ?? content.title,
      description_md: body.descriptionMd ?? content.descriptionMd,
      min_rank: body.minRank ?? survey.min_rank,
      max_rank: body.maxRank ?? survey.max_rank,
      comment_enabled: body.commentEnabled === undefined ? survey.comment_enabled : body.commentEnabled ? 1 : 0,
      closes_at: body.closesAt === undefined ? survey.closes_at : body.closesAt,
      expires_at: body.expiresAt ?? survey.expires_at,
      timezone: body.timezone ?? survey.timezone,
      access_code: body.accessCode ?? secrets.accessCode,
      results_mode: body.resultsMode ?? survey.results_mode,
      results_code: body.resultsCode === undefined ? secrets.resultsCode : body.resultsCode,
    };
    if (next.min_rank > next.max_rank) throw new ApiError(422, 'VALIDATION', 'minRank > maxRank', [{ path: ['minRank'] }]);
    if (next.results_mode === 'code' && !next.results_code) {
      throw new ApiError(422, 'VALIDATION', 'Results code required', [{ path: ['resultsCode'] }]);
    }
    if (body.expiresAt !== undefined || body.closesAt !== undefined) {
      validateDates(now, next.closes_at, next.expires_at, { allowPastClose: true });
    }
    const accessChanged = next.access_code !== secrets.accessCode;
    const resultsChanged = next.results_code !== secrets.resultsCode || next.results_mode !== survey.results_mode;
    const nextSecrets: Secrets = { ...secrets, accessCode: next.access_code, resultsCode: next.results_code };
    // A changed code re-wraps the key for the new code and ends the legacy (keyless) link.
    const studentWrap = accessChanged ? sealStudentWrap(survey, keys.ks, secrets.studentLinkKey, next.access_code) : survey.student_wrap;
    const studentLegacy = accessChanged ? null : survey.student_wrap_legacy;
    const resultsWrap = resultsChanged
      ? sealResultsWrap(survey, keys.kr, next.results_mode, secrets.resultsLinkKey, next.results_code)
      : survey.results_wrap;
    const resultsLegacy = resultsChanged ? null : survey.results_wrap_legacy;
    const res = db
      .prepare(
        `UPDATE surveys SET content_enc = ?, student_info_enc = ?, results_info_enc = ?, secrets_enc = ?, min_rank = ?,
           max_rank = ?, comment_enabled = ?, closes_at = ?, expires_at = ?, timezone = ?, results_mode = ?,
           student_wrap = ?, student_wrap_legacy = ?, results_wrap = ?, results_wrap_legacy = ?,
           access_epoch = access_epoch + ?, results_epoch = results_epoch + ?, rev = rev + 1, updated_at = ?
         WHERE id = ? AND rev = ?`,
      )
      .run(
        sealContent(keys.ks, { title: next.title, descriptionMd: next.description_md }),
        sealStudentInfo(survey, secrets.studentLinkKey, next.title, secrets.resultsLinkKey),
        sealResultsInfo(survey, secrets.resultsLinkKey, next.title),
        sealSecrets(keys.ka, nextSecrets),
        next.min_rank,
        next.max_rank,
        next.comment_enabled,
        next.closes_at,
        next.expires_at,
        next.timezone,
        next.results_mode,
        studentWrap,
        studentLegacy,
        resultsWrap,
        resultsLegacy,
        accessChanged ? 1 : 0,
        resultsChanged ? 1 : 0,
        now,
        survey.id,
        survey.rev,
      );
    if (res.changes !== 1) throw new ApiError(409, 'STALE_REVISION', 'The survey was changed meanwhile; reload');
    return c.json(dto(view));
  });

  app.post('/api/admin/:slug/transition', async (c) => {
    const { to } = await readJson(c, transitionSchema);
    const view = adminView(c);
    const { survey } = view;
    const now = deps.now();
    const invalid = (reason: string) => new ApiError(409, 'INVALID_TRANSITION', reason, { reason });
    if (to === 'open') {
      if (survey.status !== 'draft' && survey.status !== 'closed') throw invalid('not_draft_or_closed');
      if (listProjectMeta(db, survey.id, true).length === 0) throw invalid('no_projects');
      if (survey.closes_at !== null && survey.closes_at <= now) throw invalid('deadline_passed');
    } else {
      // A survey that never ran can be closed too (e.g. answers collected on paper and imported).
      if (survey.status !== 'open' && survey.status !== 'draft') throw invalid('not_open');
    }
    db.prepare('UPDATE surveys SET status = ?, rev = rev + 1, updated_at = ? WHERE id = ?').run(to, now, survey.id);
    return c.json(dto(view));
  });

  app.delete('/api/admin/:slug', async (c) => {
    const { confirmSlug } = await readJson(c, deleteSurveySchema);
    const { survey } = requireAdmin(c, deps);
    if (confirmSlug !== survey.slug) throw new ApiError(422, 'VALIDATION', 'Confirmation does not match');
    deleteSurvey(deps, survey.id);
    deps.log.info('survey.deleted', { slug: survey.slug });
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ projects
  app.post('/api/admin/:slug/projects', async (c) => {
    const body = await readJson(c, projectInputSchema);
    const { survey, keys } = requireAdmin(c, deps);
    const now = deps.now();
    const enc = sealProject(keys.ks, cleanDisplayName(body.title), body.descriptionMd);
    const id = immediate(db, () => {
      const count = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS maxpos FROM projects WHERE survey_id = ?').get(
        survey.id,
      ) as { n: number; maxpos: number };
      if (count.n >= MAX_PROJECTS) throw new ApiError(429, 'QUOTA_EXCEEDED', 'Too many projects');
      const info = db
        .prepare(`INSERT INTO projects (survey_id, position, capacity, created_at, updated_at, content_enc) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(survey.id, count.maxpos + 1, body.capacity, now, now, enc);
      return Number(info.lastInsertRowid);
    });
    return c.json({ id }, 201);
  });

  app.patch('/api/admin/:slug/projects/:id', async (c) => {
    const body = await readJson(c, patchProjectSchema);
    const { survey, keys } = requireAdmin(c, deps);
    const meta = getProjectMeta(db, survey.id, parseId(c.req.param('id')));
    if (!meta) throw notFound();
    const project = decryptProject(meta, keys.ks);
    const now = deps.now();
    db.prepare(`UPDATE projects SET content_enc = ?, capacity = ?, withdrawn_at = ?, updated_at = ? WHERE id = ?`).run(
      sealProject(
        keys.ks,
        body.title === undefined ? project.title : cleanDisplayName(body.title),
        body.descriptionMd ?? project.description_md,
      ),
      body.capacity ?? project.capacity,
      body.withdrawn === undefined ? project.withdrawn_at : body.withdrawn ? (project.withdrawn_at ?? now) : null,
      now,
      project.id,
    );
    return c.body(null, 204);
  });

  app.put('/api/admin/:slug/projects/order', async (c) => {
    const { ids } = await readJson(c, projectOrderSchema);
    const { survey } = requireAdmin(c, deps);
    const existing = listProjectMeta(db, survey.id).map((p) => p.id);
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
    const view = adminView(c);
    const project = getProjectMeta(db, view.survey.id, parseId(c.req.param('id')));
    if (!project) throw notFound();
    immediate(db, () => {
      if (isProjectReferenced(db, project.id, view.refresh().submissions())) {
        throw new ApiError(409, 'PROJECT_REFERENCED', 'Project is ranked or assigned; withdraw it instead');
      }
      db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
    });
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ submissions
  app.get('/api/admin/:slug/submissions', (c) => c.json(adminView(c).submissions()));

  app.post('/api/admin/:slug/submissions', async (c) => {
    const body = await readJson(c, adminSubmissionCreateSchema);
    const view = adminView(c);
    const { survey, keys } = view;
    validateRankingProjects(deps, survey.id, body.ranking);
    const now = deps.now();
    const name = cleanDisplayName(body.name);
    const tag = nameTag(keys.ks, normalizeName(name));
    const dataEnc = sealSubmission(survey.sub_public_key, { name, comment: body.comment ?? null, ranking: body.ranking });
    try {
      const id = immediate(db, () => {
        const n = (db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE survey_id = ?').get(survey.id) as { n: number }).n;
        if (n >= deps.config.maxSubmissions) throw new ApiError(429, 'QUOTA_EXCEEDED', 'Too many submissions');
        const info = db
          .prepare(
            `INSERT INTO submissions (survey_id, name_tag, data_enc, locked, source, created_at, updated_at)
             VALUES (?, ?, ?, 1, 'admin', ?, ?)`,
          )
          .run(survey.id, tag, dataEnc, now, now);
        return Number(info.lastInsertRowid);
      });
      return c.json(view.refresh().submissions().find((s) => s.id === id), 201);
    } catch (e) {
      if (isUniqueViolation(e)) throw nameTaken();
      throw e;
    }
  });

  app.post('/api/admin/:slug/submissions/bulk', async (c) => {
    const body = await readJson(c, adminSubmissionBulkSchema);
    const view = adminView(c);
    const { survey, keys } = view;
    const active = new Set(listProjectMeta(db, survey.id, true).map((p) => p.id));
    body.items.forEach((item, index) => {
      for (const pid of item.ranking) {
        if (!active.has(pid)) {
          throw new ApiError(422, 'VALIDATION', `Unknown or withdrawn project ${pid}`, [{ path: ['items', index, 'ranking'] }]);
        }
      }
    });
    const now = deps.now();
    const prepared = body.items.map((item) => {
      const name = cleanDisplayName(item.name);
      return {
        tag: nameTag(keys.ks, normalizeName(name)),
        dataEnc: sealSubmission(survey.sub_public_key, { name, comment: item.comment ?? null, ranking: item.ranking }),
      };
    });
    const result: BulkSubmissionResultDto = immediate(db, () => {
      const out: BulkSubmissionResultDto = { created: 0, updated: 0, skipped: [] };
      const existing = new Map(
        (db.prepare('SELECT id, name_tag FROM submissions WHERE survey_id = ?').all(survey.id) as { id: number; name_tag: string }[]).map(
          (r) => [r.name_tag, r.id],
        ),
      );
      const seen = new Set<string>();
      const toInsert: number[] = [];
      const toUpdate: { index: number; id: number }[] = [];
      prepared.forEach((p, index) => {
        if (seen.has(p.tag)) return out.skipped.push({ index, code: 'DUPLICATE' });
        seen.add(p.tag);
        const id = existing.get(p.tag);
        if (id === undefined) toInsert.push(index);
        else if (body.onConflict === 'overwrite') toUpdate.push({ index, id });
        else out.skipped.push({ index, code: 'NAME_TAKEN' });
      });
      if (existing.size + toInsert.length > deps.config.maxSubmissions) {
        throw new ApiError(429, 'QUOTA_EXCEEDED', 'Too many submissions');
      }
      const ins = db.prepare(
        `INSERT INTO submissions (survey_id, name_tag, data_enc, locked, source, created_at, updated_at)
         VALUES (?, ?, ?, 1, 'admin', ?, ?)`,
      );
      for (const index of toInsert) ins.run(survey.id, prepared[index]!.tag, prepared[index]!.dataEnc, now, now);
      // An imported answer replaces the old one completely: locked and marked as entered by the admin, as on create.
      const upd = db.prepare(`UPDATE submissions SET data_enc = ?, locked = 1, source = 'admin', updated_at = ? WHERE id = ? AND survey_id = ?`);
      for (const { index, id } of toUpdate) upd.run(prepared[index]!.dataEnc, now, id, survey.id);
      out.created = toInsert.length;
      out.updated = toUpdate.length;
      return out;
    });
    return c.json(result);
  });

  app.patch('/api/admin/:slug/submissions/:id', async (c) => {
    const body = await readJson(c, adminSubmissionPatchSchema);
    const view = adminView(c);
    const { survey, keys } = view;
    const id = parseId(c.req.param('id'));
    const sub = view.submissions().find((s) => s.id === id);
    if (!sub) throw notFound();
    if (body.ranking) validateRankingProjects(deps, survey.id, body.ranking);
    const now = deps.now();
    const name = body.name !== undefined ? cleanDisplayName(body.name) : sub.name;
    const data = {
      name,
      comment: body.comment === undefined ? sub.comment : body.comment,
      ranking: body.ranking ?? sub.ranking,
    };
    try {
      db.prepare('UPDATE submissions SET name_tag = ?, data_enc = ?, locked = ?, updated_at = ? WHERE id = ?').run(
        nameTag(keys.ks, normalizeName(name)),
        sealSubmission(survey.sub_public_key, data),
        body.locked === undefined ? (sub.locked ? 1 : 0) : body.locked ? 1 : 0,
        now,
        sub.id,
      );
    } catch (e) {
      if (isUniqueViolation(e)) throw nameTaken();
      throw e;
    }
    return c.json(view.refresh().submissions().find((s) => s.id === sub.id));
  });

  app.delete('/api/admin/:slug/submissions/:id', (c) => {
    const { survey } = requireAdmin(c, deps);
    const id = parseId(c.req.param('id'));
    const row = db.prepare('SELECT id FROM submissions WHERE id = ? AND survey_id = ?').get(id, survey.id);
    if (!row) throw notFound();
    db.prepare('DELETE FROM submissions WHERE id = ?').run(id);
    return c.body(null, 204);
  });

  app.get('/api/admin/:slug/export.csv', (c) => {
    const view = adminView(c);
    const { survey } = view;
    const projects = new Map(view.projects().map((p) => [p.id, p.title]));
    const subs = view.submissions();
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
    const body = await readJson(c, instanceRequestSchema);
    const view = adminView(c);
    const seed = body.seed ?? randomToken(9);
    try {
      const { built, hash } = buildSurveyInstance(db, view.survey.id, seed, view.submissions());
      const dtoOut: InstanceDto = {
        text: built.text,
        instanceHash: hash,
        seed: built.seed,
        studentMap: built.studentMap,
        projectMap: built.projectMap,
        excluded: built.excluded,
        warnings: built.warnings,
        totalCapacity: built.totalCapacity,
      };
      return c.json(dtoOut);
    } catch (e) {
      if (e instanceof InstanceError) throw new ApiError(409, 'INSTANCE_ERROR', e.message, { reason: e.code });
      throw e;
    }
  });

  app.get('/api/admin/:slug/allocations', (c) => c.json(listAllocations(adminView(c))));

  app.post('/api/admin/:slug/allocations', async (c) => {
    const body = await readJson(c, createAllocationSchema);
    const view = adminView(c);
    const { survey, keys } = view;
    let raw: string | null = null;
    if (body.rawResult !== undefined) {
      raw = JSON.stringify({ v: 1, data: body.rawResult });
      if (raw.length > 2 * 1024 * 1024) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Raw result too large');
    }
    const now = deps.now();
    const id = immediate(db, () => {
      const subs = view.refresh().submissions();
      let built;
      try {
        built = buildSurveyInstance(db, survey.id, body.seed, subs);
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
      const active = new Map(listProjectMeta(db, survey.id, true).map((p) => [p.id, p.capacity]));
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
      const profile = rankProfile(all, rankingsBySubmission(subs));
      const stats: AllocationStats = { v: 1, ...profile, matwa: body.matwaStats ?? {} };
      const info = db
        .prepare(
          `INSERT INTO allocations (survey_id, parent_id, algorithm, source, instance_hash, seed, stats, created_at, label_enc, raw_result_enc)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          survey.id,
          body.parentId ?? null,
          body.algorithm,
          body.source,
          body.instanceHash,
          body.seed,
          JSON.stringify(stats),
          now,
          sealAllocationLabel(keys.ka, body.label),
          sealRawResult(keys.ka, raw),
        );
      const aid = Number(info.lastInsertRowid);
      const ins = db.prepare('INSERT INTO allocation_assignments (allocation_id, submission_id, project_id) VALUES (?, ?, ?)');
      for (const a of all) ins.run(aid, a.submissionId, a.projectId);
      return aid;
    });
    const out = listAllocations(view.refresh()).find((a) => a.id === id);
    return c.json(out, 201);
  });

  app.delete('/api/admin/:slug/allocations/:id', (c) => {
    const { survey } = requireAdmin(c, deps);
    const id = parseId(c.req.param('id'));
    const row = db.prepare('SELECT id FROM allocations WHERE id = ? AND survey_id = ?').get(id, survey.id);
    if (!row) throw notFound();
    if (survey.published_allocation_id === id) throw new ApiError(409, 'ALLOCATION_PUBLISHED', 'Unpublish first');
    db.prepare('DELETE FROM allocations WHERE id = ?').run(id);
    return c.body(null, 204);
  });

  app.post('/api/admin/:slug/publish', async (c) => {
    const { allocationId } = await readJson(c, publishSchema);
    const view = adminView(c);
    const { survey, keys } = view;
    const now = deps.now();
    const state = effectiveState(survey, now);
    if (!['closed', 'deadline_passed', 'published'].includes(state)) {
      throw new ApiError(409, 'INVALID_TRANSITION', 'Close the survey before publishing', { reason: 'not_closed' });
    }
    immediate(db, () => {
      const alloc = listAllocations(view.refresh()).find((a) => a.id === allocationId);
      if (!alloc) throw notFound();
      if (alloc.stale) throw new ApiError(409, 'STALE_INSTANCE', 'Survey data changed after this allocation was computed');
      const snapshot = buildSnapshot(view, allocationId, now);
      db.prepare(
        `UPDATE surveys SET status = 'published', published_allocation_id = ?, published_snapshot_enc = ?, published_at = ?,
           rev = rev + 1, updated_at = ? WHERE id = ?`,
      ).run(allocationId, sealSnapshot(keys.kr, snapshot), now, now, survey.id);
    });
    return c.json(dto(view));
  });

  app.post('/api/admin/:slug/unpublish', (c) => {
    const view = adminView(c);
    const { survey } = view;
    if (survey.status !== 'published') throw new ApiError(409, 'INVALID_TRANSITION', 'Not published', { reason: 'not_published' });
    const now = deps.now();
    db.prepare(
      `UPDATE surveys SET status = 'closed', published_allocation_id = NULL, published_snapshot_enc = NULL, published_at = NULL,
         rev = rev + 1, updated_at = ? WHERE id = ?`,
    ).run(now, survey.id);
    return c.json(dto(view));
  });
}
