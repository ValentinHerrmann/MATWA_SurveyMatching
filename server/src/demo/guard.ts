import type { MiddlewareHandler } from 'hono';
import type { AppDeps } from '../deps';
import { ApiError } from '../http';
import { isDemoSlug } from './registry';

/**
 * Write requests that are allowed on a demo survey: they change no survey data. Signing in and out (admin and access
 * codes) only creates or ends a session; building the MATWA instance only reads.
 */
const ALLOWED: { method: string; re: RegExp }[] = [
  { method: 'POST', re: /^\/api\/admin\/[^/]+\/session$/ },
  { method: 'DELETE', re: /^\/api\/admin\/[^/]+\/session$/ },
  { method: 'POST', re: /^\/api\/admin\/[^/]+\/instance$/ },
  { method: 'POST', re: /^\/api\/[sr]\/[^/]+\/unlock$/ },
];

/** Every other write to a survey's admin, student or results API names the survey's slug here. */
const SURVEY_PATH = /^\/api\/(?:admin|s|r)\/([^/]+)(?:\/|$)/;

/** Refuses every change to a demo survey with 403 DEMO_READONLY. */
export function demoGuard(deps: AppDeps): MiddlewareHandler {
  return async (c, next) => {
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const path = c.req.path;
      const slug = SURVEY_PATH.exec(path)?.[1];
      if (slug && !ALLOWED.some((a) => a.method === method && a.re.test(path)) && isDemoSlug(deps.db, slug)) {
        throw new ApiError(403, 'DEMO_READONLY', 'This is a read-only demo survey');
      }
    }
    await next();
  };
}
