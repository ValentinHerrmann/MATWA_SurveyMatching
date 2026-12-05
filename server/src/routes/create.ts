import type { Hono } from 'hono';
import { createSurveySchema, DAY_MS, MAX_EXPIRY_DAYS, MAX_PROJECTS, cleanDisplayName, type PublicConfigDto } from '@matwa/shared';
import { hashPin, hmacHex, randomPin, randomSlug, randomToken, safeEqual } from '../auth';
import { APP_VERSION } from '../config';
import { immediate } from '../db/open';
import { demoFor, demoSlugs } from '../demo/registry';
import type { AppDeps } from '../deps';
import { ApiError, rateLimited, readJson } from '../http';
import { clientIp, LIMITS } from '../security';
import { sealProject } from '../repo';
import { startAdminSession } from '../sessions';
import { newSurveyCrypto } from '../vault';

export function validateDates(
  now: number,
  closesAt: number | null,
  expiresAt: number,
  opts: { allowPastClose: boolean },
): void {
  if (expiresAt <= now) throw new ApiError(422, 'VALIDATION', 'Expiry must be in the future', [{ path: ['expiresAt'] }]);
  if (expiresAt > now + MAX_EXPIRY_DAYS * DAY_MS + 3_600_000) {
    throw new ApiError(422, 'VALIDATION', `Expiry must be at most ${MAX_EXPIRY_DAYS} days ahead`, [{ path: ['expiresAt'] }]);
  }
  if (closesAt !== null) {
    if (!opts.allowPastClose && closesAt <= now) {
      throw new ApiError(422, 'VALIDATION', 'Deadline must be in the future', [{ path: ['closesAt'] }]);
    }
    if (closesAt > expiresAt) throw new ApiError(422, 'VALIDATION', 'Deadline must be before expiry', [{ path: ['closesAt'] }]);
  }
}

export function registerCreateRoutes(app: Hono, deps: AppDeps): void {
  app.get('/api/health', (c) => {
    deps.db.prepare('SELECT 1').get();
    return c.json({ ok: true, version: APP_VERSION, schema: deps.db.pragma('user_version', { simple: true }) });
  });

  app.get('/api/config', (c) => {
    const cfg = deps.config;
    const body: PublicConfigDto = {
      turnstileSiteKey: cfg.turnstileSiteKey || null,
      creationKeyRequired: Boolean(cfg.creationKey),
      matwsUrl: cfg.matwsUrl,
      limits: {
        fileWarnBytes: cfg.fileWarnBytes,
        fileMaxBytes: cfg.fileMaxBytes,
        surveyWarnBytes: cfg.surveyWarnBytes,
        surveyMaxBytes: cfg.surveyMaxBytes,
        maxExpiryDays: MAX_EXPIRY_DAYS,
        maxProjects: MAX_PROJECTS,
        maxFilesPerSurvey: cfg.maxFilesPerSurvey,
      },
      version: APP_VERSION,
      demo: cfg.demoSurvey && demoFor(deps.db, undefined) !== null,
    };
    return c.json(body);
  });

  /** Credentials of the read-only demo survey in the asked language (see demo/). */
  app.get('/api/demo', (c) => {
    const demo = deps.config.demoSurvey ? demoFor(deps.db, c.req.query('lang')) : null;
    if (!demo) throw new ApiError(404, 'NOT_FOUND', 'No demo survey available');
    return c.json(demo);
  });

  app.post('/api/surveys', async (c) => {
    const ip = clientIp(c, deps.config);
    const retry = deps.limiter.consume(`create:${ip}`, LIMITS.create.limit, LIMITS.create.windowMs);
    if (retry) throw rateLimited(retry);

    const body = await readJson(c, createSurveySchema);
    if (deps.config.creationKey && !safeEqual(body.creationKey, deps.config.creationKey)) {
      throw new ApiError(403, 'CREATION_KEY_INVALID', 'Invalid creation key');
    }
    if (deps.turnstile && !(await deps.turnstile(body.turnstileToken, ip))) {
      throw new ApiError(403, 'TURNSTILE_FAILED', 'Bot check failed, please retry');
    }
    const now = deps.now();
    validateDates(now, body.closesAt, body.expiresAt, { allowPastClose: false });

    const ipHmac = hmacHex(deps.secret, ip);
    const token = randomToken();
    const pin = randomPin();
    const pinHash = hashPin(pin);

    const resultsCode = body.resultsMode === 'code' ? body.resultsCode : (body.resultsCode ?? null);
    const crypto = newSurveyCrypto(
      { title: body.title, descriptionMd: body.descriptionMd, accessCode: body.accessCode, resultsMode: body.resultsMode, resultsCode },
      token,
    );
    const k = crypto.columns;

    const created = immediate(deps.db, () => {
      // The read-only demo surveys do not use up the quota.
      const demo = JSON.stringify([...demoSlugs(deps.db)]);
      const active = deps.db
        .prepare('SELECT COUNT(*) AS n FROM surveys WHERE expires_at > ? AND slug NOT IN (SELECT value FROM json_each(?))')
        .get(now, demo) as { n: number };
      if (active.n >= deps.config.maxActiveSurveys) {
        throw new ApiError(429, 'QUOTA_EXCEEDED', 'This server has reached its survey limit');
      }
      const perIp = deps.db
        .prepare('SELECT COUNT(*) AS n FROM surveys WHERE expires_at > ? AND created_ip_hmac = ? AND slug NOT IN (SELECT value FROM json_each(?))')
        .get(now, ipHmac, demo) as { n: number };
      if (perIp.n >= deps.config.maxSurveysPerIp) {
        throw new ApiError(429, 'QUOTA_EXCEEDED', 'Too many active surveys from your network');
      }
      let slug = randomSlug();
      while (deps.db.prepare('SELECT 1 FROM surveys WHERE slug = ?').get(slug)) slug = randomSlug();
      const info = deps.db
        .prepare(
          `INSERT INTO surveys (slug, status, rev, pin_hash, results_mode, min_rank, max_rank, comment_enabled, closes_at,
             expires_at, timezone, created_ip_hmac, created_at, updated_at, kdf_salt, admin_wrap, ks_wrap_admin,
             kr_wrap_admin, secrets_enc, sub_public_key, sub_private_key_enc, content_enc, student_info_enc,
             results_info_enc, student_wrap, results_wrap)
           VALUES (?, 'draft', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          slug,
          pinHash,
          body.resultsMode,
          body.minRank,
          body.maxRank,
          body.commentEnabled ? 1 : 0,
          body.closesAt,
          body.expiresAt,
          body.timezone,
          ipHmac,
          now,
          now,
          k.kdf_salt,
          k.admin_wrap,
          k.ks_wrap_admin,
          k.kr_wrap_admin,
          k.secrets_enc,
          k.sub_public_key,
          k.sub_private_key_enc,
          k.content_enc,
          k.student_info_enc,
          k.results_info_enc,
          k.student_wrap,
          k.results_wrap,
        );
      const surveyId = Number(info.lastInsertRowid);
      const insP = deps.db.prepare(
        `INSERT INTO projects (survey_id, position, capacity, created_at, updated_at, content_enc) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      body.projects.forEach((p, idx) =>
        insP.run(surveyId, idx + 1, p.capacity, now, now, sealProject(crypto.keys.ks, cleanDisplayName(p.title), p.descriptionMd)),
      );
      return { id: surveyId, slug, admin_epoch: 0 };
    });

    startAdminSession(c, deps, created, crypto.keys.ka);
    deps.log.info('survey.created', { slug: created.slug });
    return c.json(
      {
        slug: created.slug,
        adminToken: token,
        pin,
        studentLinkKey: crypto.secrets.studentLinkKey,
        resultsLinkKey: crypto.secrets.resultsLinkKey,
      },
      201,
    );
  });
}
