import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { ApiErrorBody } from '@matwa/shared';
import type { AppDeps } from './deps';
import { ApiError } from './http';
import { demoGuard } from './demo/guard';
import { registerAdminRoutes } from './routes/admin';
import { registerCreateRoutes } from './routes/create';
import { registerFileRoutes } from './routes/files';
import { registerStudentRoutes } from './routes/student';
import { appCsp, baseSecurityHeaders } from './security';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** sha256 hashes of inline <script> blocks in the SPA shell, for the CSP header. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1]!.trim() === '') continue;
    hashes.push(`sha256-${createHash('sha256').update(m[1]!, 'utf8').digest('base64')}`);
  }
  return hashes;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const { config } = deps;

  let shell: string | null = null;
  let scriptHashes: string[] = [];
  const staticRoot = config.staticDir ? resolve(config.staticDir) : '';
  if (staticRoot && existsSync(join(staticRoot, 'index.html'))) {
    shell = readFileSync(join(staticRoot, 'index.html'), 'utf8');
    scriptHashes = inlineScriptHashes(shell);
  }
  const csp = appCsp(config, scriptHashes);
  const baseHeaders = baseSecurityHeaders();

  // Security headers for everything; routes may override CSP (files).
  app.use('*', async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(baseHeaders)) if (!c.res.headers.has(k)) c.res.headers.set(k, v);
    if (!c.res.headers.has('Content-Security-Policy')) c.res.headers.set('Content-Security-Policy', csp);
    if (!c.res.headers.has('X-Frame-Options')) c.res.headers.set('X-Frame-Options', 'DENY');
  });

  // CSRF: every state-changing API request must come from our own origin.
  app.use('/api/*', async (c, next) => {
    const m = c.req.method;
    if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
      const origin = c.req.header('origin');
      if (origin !== config.publicOrigin) throw new ApiError(403, 'BAD_ORIGIN', 'Cross-origin request rejected');
    }
    c.header('Cache-Control', 'no-store');
    await next();
  });

  // JSON body limit (uploads have their own streaming limit).
  const jsonLimit = bodyLimit({
    maxSize: 3 * 1024 * 1024,
    onError: () => {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    },
  });
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'PUT' && /^\/api\/admin\/[^/]+\/files$/.test(c.req.path)) return next();
    return jsonLimit(c, next);
  });

  // The demo surveys are read-only.
  app.use('/api/*', demoGuard(deps));

  registerCreateRoutes(app, deps);
  registerAdminRoutes(app, deps);
  registerFileRoutes(app, deps);
  registerStudentRoutes(app, deps);

  app.all('/api/*', () => {
    throw new ApiError(404, 'NOT_FOUND', 'Not found');
  });

  // Static SPA
  app.get('*', (c) => {
    if (!staticRoot || !shell) return c.text('Frontend not built', 404);
    let rel: string;
    try {
      rel = decodeURIComponent(c.req.path);
    } catch {
      return c.text('Bad request', 400);
    }
    const target = normalize(join(staticRoot, rel));
    if ((target === staticRoot || target.startsWith(staticRoot + sep)) && existsSync(target) && statSync(target).isFile()) {
      const ext = extname(target).toLowerCase();
      const immutable = rel.startsWith('/_app/immutable/');
      return c.body(readFileSync(target), 200, {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
    }
    return c.html(shell, 200, { 'Cache-Control': 'no-cache' });
  });

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      const body: ApiErrorBody = { error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } };
      return c.json(body, err.status as 400, err.headers);
    }
    deps.log.error('request.error', { path: c.req.path, method: c.req.method, error: (err as Error).message, stack: (err as Error).stack });
    const body: ApiErrorBody = { error: { code: 'INTERNAL', message: 'Internal server error' } };
    return c.json(body, 500);
  });

  return app;
}
