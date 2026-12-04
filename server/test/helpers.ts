import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { createApp } from '../src/app';
import { initData } from '../src/bootstrap';
import { loadConfig, type Config } from '../src/config';
import type { AppDeps } from '../src/deps';
import { silentLogger } from '../src/log';
import { RateLimiter, type TurnstileVerifier } from '../src/security';

export const ORIGIN = 'https://survey.test';
export const CREATION_KEY = 'test-creation-key-123';

export interface TestCtx {
  app: Hono;
  deps: AppDeps;
  dir: string;
  clock: { t: number };
  close: () => void;
}

export function createTestContext(opts: { env?: Record<string, string>; turnstile?: TurnstileVerifier | null; dir?: string } = {}): TestCtx {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'matwa-test-'));
  const config: Config = loadConfig({
    DATA_DIR: dir,
    PUBLIC_ORIGIN: ORIGIN,
    CREATION_KEY,
    COOKIE_SECURE: 'false',
    DAILY_BACKUP: 'false',
    ...opts.env,
  });
  const clock = { t: Date.UTC(2026, 5, 1, 10, 0, 0) };
  const data = initData(config, silentLogger);
  const deps: AppDeps = {
    db: data.db,
    config,
    now: () => clock.t,
    secret: data.secret,
    turnstile: opts.turnstile ?? null,
    limiter: new RateLimiter(() => clock.t),
    log: silentLogger,
    filesDir: data.paths.filesDir,
  };
  const app = createApp(deps);
  return {
    app,
    deps,
    dir,
    clock,
    close: () => {
      data.db.close();
      if (!opts.dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Minimal cookie-jar client around app.request(). */
export class Client {
  cookies = new Map<string, string>();
  constructor(
    private readonly ctx: TestCtx,
    private readonly ip = '203.0.113.1',
    /** Sent as X-Link-Key (the secret part of a student or results link). */
    public linkKey?: string,
  ) {}

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const h: Record<string, string> = { origin: ORIGIN, 'x-client-ip': this.ip, ...(this.linkKey ? { 'x-link-key': this.linkKey } : {}), ...headers };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let payload: RequestInit["body"] | undefined;
    if (body instanceof Uint8Array || typeof body === 'string') {
      payload = body as RequestInit["body"];
      if (!('content-length' in h)) h['content-length'] = String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength);
    }
    else if (body !== undefined) {
      payload = JSON.stringify(body);
      h['content-type'] = 'application/json';
    }
    const res = await this.ctx.app.request(path, { method, headers: h, body: payload });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const idx = pair!.indexOf('=');
      const k = pair!.slice(0, idx);
      const v = pair!.slice(idx + 1);
      if (v === '' || /max-age=0/i.test(sc)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    return res;
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
  patch = (p: string, b: unknown) => this.req('PATCH', p, b);
  put = (p: string, b: unknown) => this.req('PUT', p, b);
  del = (p: string, b?: unknown) => this.req('DELETE', p, b);
}

export function surveyBody(ctx: TestCtx, overrides: Record<string, unknown> = {}) {
  return {
    creationKey: CREATION_KEY,
    title: 'Projektseminar WS26',
    descriptionMd: '# Hallo\nBitte wählen.',
    minRank: 2,
    maxRank: 3,
    commentEnabled: true,
    closesAt: ctx.clock.t + 7 * 86_400_000,
    expiresAt: ctx.clock.t + 90 * 86_400_000,
    timezone: 'Europe/Berlin',
    accessCode: 'STUDENT1',
    resultsMode: 'code',
    resultsCode: 'RESULTS1',
    projects: [
      { title: 'Alpha', descriptionMd: 'A', capacity: 2 },
      { title: 'Beta', descriptionMd: 'B', capacity: 1 },
      { title: 'Gamma', descriptionMd: 'C', capacity: 1 },
    ],
    ...overrides,
  };
}

export async function json<T = any>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Create a survey and return admin client + slug + credentials. */
export async function createSurvey(ctx: TestCtx, overrides: Record<string, unknown> = {}) {
  const admin = new Client(ctx, '198.51.100.7');
  const res = await admin.post('/api/surveys', surveyBody(ctx, overrides));
  if (res.status !== 201) throw new Error(`create failed ${res.status} ${await res.text()}`);
  const { slug, adminToken, pin, studentLinkKey, resultsLinkKey } = await json(res);
  studentKeys.set(slug, studentLinkKey);
  resultsKeys.set(slug, resultsLinkKey);
  return {
    admin,
    slug: slug as string,
    adminToken: adminToken as string,
    pin: pin as string,
    studentLinkKey: studentLinkKey as string,
    resultsLinkKey: resultsLinkKey as string,
  };
}

export async function openSurvey(admin: Client, slug: string) {
  const res = await admin.post(`/api/admin/${slug}/transition`, { to: 'open' });
  if (res.status !== 200) throw new Error(`open failed ${res.status} ${await res.text()}`);
  return json(res);
}

/** Link key of each survey created through createSurvey, so helpers can build valid student links. */
export const studentKeys = new Map<string, string>();
export const resultsKeys = new Map<string, string>();

export function studentClient(ctx: TestCtx, slug: string, ip = '203.0.113.50'): Client {
  return new Client(ctx, ip, studentKeys.get(slug));
}
export function resultsClient(ctx: TestCtx, slug: string, ip = '203.0.113.60'): Client {
  return new Client(ctx, ip, resultsKeys.get(slug));
}

export async function studentSubmit(ctx: TestCtx, slug: string, name: string, ranking: number[], ip = '203.0.113.50') {
  const s = studentClient(ctx, slug, ip);
  const u = await s.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' });
  if (u.status !== 204) throw new Error(`unlock failed ${u.status}`);
  return s.post(`/api/s/${slug}/submissions`, { name, ranking, comment: 'hi' });
}
