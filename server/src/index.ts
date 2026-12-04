import { serve } from '@hono/node-server';
import { createApp } from './app';
import { initData } from './bootstrap';
import { APP_VERSION, loadConfig } from './config';
import type { AppDeps } from './deps';
import { startJobs } from './jobs/maintenance';
import { createLogger } from './log';
import { createTurnstileVerifier, RateLimiter } from './security';

function main(): void {
  let log = createLogger('info');
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    log.error('config.invalid', { error: (e as Error).message });
    process.exit(1);
  }
  log = createLogger(config.logLevel);
  log.info('starting', { version: APP_VERSION, dataDir: config.dataDir });

  let data;
  try {
    data = initData(config, log);
  } catch (e) {
    log.error('startup.failed', { error: (e as Error).message, code: (e as { code?: string }).code });
    process.exit(1);
  }
  log.info('database.ready', { from: data.migration.from, to: data.migration.to, backup: data.migration.backup });

  const deps: AppDeps = {
    db: data.db,
    config,
    now: Date.now,
    secret: data.secret,
    turnstile: createTurnstileVerifier(config),
    limiter: new RateLimiter(Date.now),
    log,
    filesDir: data.paths.filesDir,
  };
  const app = createApp(deps);
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    log.info('listening', { port: info.port });
  });
  // Large uploads over slow links: allow up to 1 hour per request.
  const httpServer = server as unknown as { requestTimeout: number; headersTimeout: number; closeIdleConnections?: () => void };
  httpServer.requestTimeout = 3_600_000;
  httpServer.headersTimeout = 60_000;

  const stopJobs = startJobs(deps, data.paths.backupDir);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutdown.start', { signal });
    stopJobs();
    const finish = () => {
      try {
        data.db.pragma('wal_checkpoint(TRUNCATE)');
        data.db.close();
      } catch (e) {
        log.error('shutdown.db', { error: (e as Error).message });
      }
      log.info('shutdown.done');
      process.exit(0);
    };
    const force = setTimeout(() => {
      log.warn('shutdown.timeout');
      finish();
    }, 25_000);
    force.unref();
    server.close(() => {
      clearTimeout(force);
      finish();
    });
    httpServer.closeIdleConnections?.();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
