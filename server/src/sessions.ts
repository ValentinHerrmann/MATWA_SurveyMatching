import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { randomToken, sha256Hex } from './auth';
import type { AppDeps } from './deps';
import { ApiError } from './http';
import { getSurveyBySlug, type SurveyRow } from './repo';

export const ADMIN_TTL_MS = 7 * 86_400_000;
const ADMIN_SLIDE_MS = 6 * 86_400_000;
export const STUDENT_TTL_MS = 7 * 86_400_000;
export const RESULTS_TTL_MS = 30 * 86_400_000;

export type CookieKind = 'adm' | 'stu' | 'res';

export function cookieName(deps: AppDeps, kind: CookieKind, slug: string): string {
  return `${deps.config.cookieSecure ? '__Host-' : ''}${kind}-${slug}`;
}

function writeCookie(c: Context, deps: AppDeps, kind: CookieKind, slug: string, token: string, maxAgeMs: number): void {
  setCookie(c, cookieName(deps, kind, slug), token, {
    path: '/',
    httpOnly: true,
    secure: deps.config.cookieSecure,
    sameSite: 'Strict',
    maxAge: Math.floor(maxAgeMs / 1000),
  });
}

export function clearCookie(c: Context, deps: AppDeps, kind: CookieKind, slug: string): void {
  deleteCookie(c, cookieName(deps, kind, slug), { path: '/', secure: deps.config.cookieSecure });
}

// --- Admin ------------------------------------------------------------------------------------

export function startAdminSession(c: Context, deps: AppDeps, survey: Pick<SurveyRow, 'id' | 'slug' | 'admin_epoch'>): void {
  const token = randomToken();
  deps.db
    .prepare('INSERT INTO admin_sessions (token_hash, survey_id, epoch, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256Hex(token), survey.id, survey.admin_epoch, deps.now() + ADMIN_TTL_MS);
  writeCookie(c, deps, 'adm', survey.slug, token, ADMIN_TTL_MS);
}

function adminSessionFor(c: Context, deps: AppDeps, survey: SurveyRow): boolean {
  const token = getCookie(c, cookieName(deps, 'adm', survey.slug));
  if (!token) return false;
  const hash = sha256Hex(token);
  const row = deps.db
    .prepare('SELECT epoch, expires_at FROM admin_sessions WHERE token_hash = ? AND survey_id = ?')
    .get(hash, survey.id) as { epoch: number; expires_at: number } | undefined;
  const now = deps.now();
  if (!row || row.expires_at <= now || row.epoch !== survey.admin_epoch) return false;
  if (row.expires_at - now < ADMIN_SLIDE_MS) {
    deps.db.prepare('UPDATE admin_sessions SET expires_at = ? WHERE token_hash = ?').run(now + ADMIN_TTL_MS, hash);
    writeCookie(c, deps, 'adm', survey.slug, token, ADMIN_TTL_MS);
  }
  return true;
}

export function isAdmin(c: Context, deps: AppDeps, survey: SurveyRow): boolean {
  return adminSessionFor(c, deps, survey);
}

/** Load survey by slug and require a valid admin session. Unknown slug and missing auth both yield 401/404. */
export function requireAdmin(c: Context, deps: AppDeps): SurveyRow {
  const slug = c.req.param('slug') ?? '';
  const survey = getSurveyBySlug(deps.db, slug, deps.now());
  if (!survey) throw new ApiError(404, 'NOT_FOUND', 'Survey not found');
  if (!adminSessionFor(c, deps, survey)) throw new ApiError(401, 'UNAUTHORIZED', 'Admin login required');
  return survey;
}

export function endAdminSession(c: Context, deps: AppDeps, survey: SurveyRow): void {
  const token = getCookie(c, cookieName(deps, 'adm', survey.slug));
  if (token) deps.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256Hex(token));
  clearCookie(c, deps, 'adm', survey.slug);
}

// --- Student / results ------------------------------------------------------------------------

export function startAccessSession(c: Context, deps: AppDeps, survey: SurveyRow, kind: 'student' | 'results'): void {
  const token = randomToken();
  const ttl = kind === 'student' ? STUDENT_TTL_MS : RESULTS_TTL_MS;
  const epoch = kind === 'student' ? survey.access_epoch : survey.results_epoch;
  deps.db
    .prepare('INSERT INTO access_sessions (token_hash, survey_id, kind, epoch, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256Hex(token), survey.id, kind, epoch, deps.now() + ttl);
  writeCookie(c, deps, kind === 'student' ? 'stu' : 'res', survey.slug, token, ttl);
}

export function hasAccessSession(c: Context, deps: AppDeps, survey: SurveyRow, kind: 'student' | 'results'): boolean {
  const token = getCookie(c, cookieName(deps, kind === 'student' ? 'stu' : 'res', survey.slug));
  if (!token) return false;
  const row = deps.db
    .prepare('SELECT epoch, expires_at FROM access_sessions WHERE token_hash = ? AND survey_id = ? AND kind = ?')
    .get(sha256Hex(token), survey.id, kind) as { epoch: number; expires_at: number } | undefined;
  const epoch = kind === 'student' ? survey.access_epoch : survey.results_epoch;
  return Boolean(row && row.expires_at > deps.now() && row.epoch === epoch);
}

/** Can the requester see published results of this survey? */
export function canSeeResults(c: Context, deps: AppDeps, survey: SurveyRow): boolean {
  if (survey.status !== 'published') return isAdmin(c, deps, survey);
  if (survey.results_mode === 'public') return true;
  if (survey.results_mode === 'code' && hasAccessSession(c, deps, survey, 'results')) return true;
  return isAdmin(c, deps, survey);
}
