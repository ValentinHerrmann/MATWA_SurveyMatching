import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { randomToken, sha256Hex } from './auth';
import { DecryptError, open, seal, tokenKek } from './crypto';
import type { DB } from './db/open';
import type { AppDeps } from './deps';
import { ApiError } from './http';
import { getSurveyBySlug } from './repo';
import { adminKeys, type AdminKeys, type SurveyRow } from './vault';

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

// --- Session tokens ---------------------------------------------------------------------------
// The cookie holds a random token. The database stores sha256(sha256(token)) as lookup key and the tier key wrapped
// with HKDF(sha256(token)), so a database copy alone can neither find nor decrypt anything for a session.

function tokenDigest(token: string): string {
  return sha256Hex(token);
}
function lookupKey(token: string): string {
  return sha256Hex(tokenDigest(token));
}
function sessionKek(token: string): Buffer {
  return tokenKek(tokenDigest(token), Buffer.alloc(0), 'session');
}
function wrapForSession(token: string, key: Buffer): string {
  return seal(sessionKek(token), key, 'session-key');
}
function unwrapSession(token: string, wrap: string): Buffer | null {
  try {
    return open(sessionKek(token), wrap, 'session-key');
  } catch (e) {
    if (e instanceof DecryptError) return null;
    throw e;
  }
}

// --- Admin ------------------------------------------------------------------------------------

export interface AdminAuth {
  survey: SurveyRow;
  keys: AdminKeys;
}

export function startAdminSession(c: Context, deps: AppDeps, survey: Pick<SurveyRow, 'id' | 'slug' | 'admin_epoch'>, ka: Buffer): void {
  const token = randomToken();
  deps.db
    .prepare('INSERT INTO admin_sessions (token_hash, survey_id, epoch, expires_at, key_wrap) VALUES (?, ?, ?, ?, ?)')
    .run(lookupKey(token), survey.id, survey.admin_epoch, deps.now() + ADMIN_TTL_MS, wrapForSession(token, ka));
  writeCookie(c, deps, 'adm', survey.slug, token, ADMIN_TTL_MS);
}

function adminSessionFor(c: Context, deps: AppDeps, survey: SurveyRow): AdminKeys | null {
  const token = getCookie(c, cookieName(deps, 'adm', survey.slug));
  if (!token) return null;
  const hash = lookupKey(token);
  const row = deps.db
    .prepare('SELECT epoch, expires_at, key_wrap FROM admin_sessions WHERE token_hash = ? AND survey_id = ?')
    .get(hash, survey.id) as { epoch: number; expires_at: number; key_wrap: string } | undefined;
  const now = deps.now();
  if (!row || row.expires_at <= now || row.epoch !== survey.admin_epoch) return null;
  const ka = unwrapSession(token, row.key_wrap);
  if (!ka) return null;
  if (row.expires_at - now < ADMIN_SLIDE_MS) {
    deps.db.prepare('UPDATE admin_sessions SET expires_at = ? WHERE token_hash = ?').run(now + ADMIN_TTL_MS, hash);
    writeCookie(c, deps, 'adm', survey.slug, token, ADMIN_TTL_MS);
  }
  return adminKeys(survey, ka);
}

/** Admin keys if the request carries a valid admin session for this survey, otherwise null. */
export function adminAuth(c: Context, deps: AppDeps, survey: SurveyRow): AdminKeys | null {
  return adminSessionFor(c, deps, survey);
}

/** Load survey by slug and require a valid admin session. */
export function requireAdmin(c: Context, deps: AppDeps): AdminAuth {
  const slug = c.req.param('slug') ?? '';
  const survey = getSurveyBySlug(deps.db, slug, deps.now());
  if (!survey) throw new ApiError(404, 'NOT_FOUND', 'Survey not found');
  const keys = adminSessionFor(c, deps, survey);
  if (!keys) throw new ApiError(401, 'UNAUTHORIZED', 'Admin login required');
  return { survey, keys };
}

export function endAdminSession(c: Context, deps: AppDeps, survey: SurveyRow): void {
  const token = getCookie(c, cookieName(deps, 'adm', survey.slug));
  if (token) deps.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(lookupKey(token));
  clearCookie(c, deps, 'adm', survey.slug);
}

// --- Student / results ------------------------------------------------------------------------

export function startAccessSession(c: Context, deps: AppDeps, survey: SurveyRow, kind: 'student' | 'results', key: Buffer): void {
  const token = randomToken();
  const ttl = kind === 'student' ? STUDENT_TTL_MS : RESULTS_TTL_MS;
  const epoch = kind === 'student' ? survey.access_epoch : survey.results_epoch;
  deps.db
    .prepare('INSERT INTO access_sessions (token_hash, survey_id, kind, epoch, expires_at, key_wrap) VALUES (?, ?, ?, ?, ?, ?)')
    .run(lookupKey(token), survey.id, kind, epoch, deps.now() + ttl, wrapForSession(token, key));
  writeCookie(c, deps, kind === 'student' ? 'stu' : 'res', survey.slug, token, ttl);
}

/** KS (student) or KR (results) from a valid access session, otherwise null. */
export function accessKey(c: Context, deps: AppDeps, survey: SurveyRow, kind: 'student' | 'results'): Buffer | null {
  const token = getCookie(c, cookieName(deps, kind === 'student' ? 'stu' : 'res', survey.slug));
  if (!token) return null;
  const row = deps.db
    .prepare('SELECT epoch, expires_at, key_wrap FROM access_sessions WHERE token_hash = ? AND survey_id = ? AND kind = ?')
    .get(lookupKey(token), survey.id, kind) as { epoch: number; expires_at: number; key_wrap: string } | undefined;
  const epoch = kind === 'student' ? survey.access_epoch : survey.results_epoch;
  if (!row || row.expires_at <= deps.now() || row.epoch !== epoch) return null;
  return unwrapSession(token, row.key_wrap);
}

/**
 * KR if the requester may see the published results of this survey: an admin always, others only through a results
 * session (which requires the results link key, plus the results code in "code" mode), and never in "private" mode.
 */
export function resultsKey(c: Context, deps: AppDeps, survey: SurveyRow): Buffer | null {
  const admin = adminSessionFor(c, deps, survey);
  if (admin) return admin.kr;
  if (survey.status !== 'published' || survey.results_mode === 'private') return null;
  return accessKey(c, deps, survey, 'results');
}

/** Delete every session of a survey (all tiers or one kind). */
export function dropSessions(db: DB, surveyId: number, which: 'admin' | 'student' | 'results'): void {
  if (which === 'admin') db.prepare('DELETE FROM admin_sessions WHERE survey_id = ?').run(surveyId);
  else db.prepare('DELETE FROM access_sessions WHERE survey_id = ? AND kind = ?').run(surveyId, which);
}
