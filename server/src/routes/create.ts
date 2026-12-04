import type { Hono } from 'hono';
import { createSurveySchema, DAY_MS, MAX_EXPIRY_DAYS, MAX_PROJECTS, cleanDisplayName, type PublicConfigDto } from '@matwa/shared';
import { hashPin, hmacHex, randomPin, randomSlug, randomToken, safeEqual, sha256Hex } from '../auth';
import { APP_VERSION } from '../config';
import { immediate } from '../db/open';
import type { AppDeps } from '../deps';
import { ApiError, rateLimited, readJson } from '../http';
import { clientIp, LIMITS } from '../security';
import { startAdminSession } from '../sessions';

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
    };
    return c.json(body);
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

    const created = immediate(deps.db, () => {
      const active = deps.db.prepare('SELECT COUNT(*) AS n FROM surveys WHERE expires_at > ?').get(now) as { n: number };
      if (active.n >= deps.config.maxActiveSurveys) {
        throw new ApiError(429, 'QUOTA_EXCEEDED', 'This server has reached its survey limit');
      }
      const perIp = deps.db
        .prepare('SELECT COUNT(*) AS n FROM surveys WHERE expires_at > ? AND created_ip_hmac = ?')
        .get(now, ipHmac) as { n: number };
      if (perIp.n >= deps.config.maxSurveysPerIp) {
        throw new ApiError(429, 'QUOTA_EXCEEDED', 'Too many active surveys from your network');
      }
      let slug = randomSlug();
      while (deps.db.prepare('SELECT 1 FROM surveys WHERE slug = ?').get(slug)) slug = randomSlug();
      const info = deps.db
        .prepare(
          `INSERT INTO surveys (slug, title, description_md, status, rev, admin_token_hash, pin_hash, access_code,
             results_mode, results_code, min_rank, max_rank, comment_enabled, closes_at, expires_at, timezone,
             created_ip_hmac, created_at, updated_at)
           VALUES (?, ?, ?, 'draft', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          slug,
          body.title,
          body.descriptionMd,
          sha256Hex(token),
          pinHash,
          body.accessCode,
          body.resultsMode,
          body.resultsMode === 'code' ? body.resultsCode : (body.resultsCode ?? null),
          body.minRank,
          body.maxRank,
          body.commentEnabled ? 1 : 0,
          body.closesAt,
          body.expiresAt,
          body.timezone,
          ipHmac,
          now,
          now,
        );
      const surveyId = Number(info.lastInsertRowid);
      const insP = deps.db.prepare(
        `INSERT INTO projects (survey_id, position, title, description_md, capacity, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      body.projects.forEach((p, idx) =>
        insP.run(surveyId, idx + 1, cleanDisplayName(p.title), p.descriptionMd, p.capacity, now, now),
      );
      return { id: surveyId, slug, admin_epoch: 0 };
    });

    startAdminSession(c, deps, created);
    deps.log.info('survey.created', { slug: created.slug });
    return c.json({ slug: created.slug, adminToken: token, pin }, 201);
  });
}
