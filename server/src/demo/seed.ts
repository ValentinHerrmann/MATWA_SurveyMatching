import type { Hono } from 'hono';
import {
  DAY_MS,
  epochToZonedLocal,
  parseMatching,
  zonedLocalToEpoch,
  type AdminSurveyDto,
  type AllocationDto,
  type CreatedSurveyDto,
  type DemoInfoDto,
  type InstanceDto,
  type SubmissionDto,
} from '@matwa/shared';
import { createApp } from '../app';
import type { AppDeps } from '../deps';
import { getSurveyBySlug } from '../repo';
import { RateLimiter } from '../security';
import { dropSessions } from '../sessions';
import { deleteSurvey } from '../storage';
import { makePdf, robotPng } from './assets';
import {
  DEMO_CONTENT_VERSION,
  DEMO_MANUAL_BASE,
  DEMO_OPTIONS,
  DEMO_SEED,
  DEMO_STUDENTS,
  DEMO_SURVEY,
  type DemoFile,
} from './content';
import fixtureJson from './matwa.json';
import { DEMO_LANGS, readDemoRegistry, writeDemoRegistry, type DemoLang, type DemoRegistry } from './registry';

/** Stored MATWA results for the demo (written by scripts/demo-matwa.ts). */
export interface DemoMatwaFixture {
  /** The instance the results belong to; seeding checks that the survey still produces exactly this text. */
  instanceText: string;
  results: { algorithm: string; text: string; stats: Record<string, string> }[];
  /** The teacher's adjustment of the DEMO_MANUAL_BASE result: these students move to these options. */
  manual: { name: string; option: string }[];
}
const fixture = fixtureJson as DemoMatwaFixture;

/** Re-seed this long before the demo's deadline, so the demo survey always shows an open survey. */
const RESEED_BEFORE_DEADLINE_MS = 7 * DAY_MS;

const MANUAL_LABEL: Record<DemoLang, { algorithm: string; basedOn: string }> = {
  de: { algorithm: 'Manuell', basedOn: 'basiert auf' },
  en: { algorithm: 'Manual', basedOn: 'based on' },
};

/** Minimal cookie-keeping client for requests to the in-process app. */
class SeedClient {
  private cookies = new Map<string, string>();
  constructor(
    private readonly app: Hono,
    private readonly deps: AppDeps,
    private readonly linkKey?: string,
  ) {}

  async req<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const h: Record<string, string> = { origin: this.deps.config.publicOrigin, ...headers };
    // Without a configured header the server uses the socket address; there is none for in-process requests.
    if (this.deps.config.clientIpHeader) h[this.deps.config.clientIpHeader] = 'demo-seed';
    if (this.linkKey) h['x-link-key'] = this.linkKey;
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let payload: Uint8Array | string | undefined;
    if (body instanceof Uint8Array) {
      payload = body;
      h['content-length'] = String(body.byteLength);
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      h['content-type'] = 'application/json';
    }
    const res = await this.app.request(path, { method, headers: h, body: payload as RequestInit["body"] });
    for (const sc of res.headers.getSetCookie()) {
      const pair = sc.split(';')[0]!;
      const i = pair.indexOf('=');
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    if (!res.ok) throw new Error(`demo seed: ${method} ${path} -> ${res.status} ${await res.text()}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
  get = <T>(p: string) => this.req<T>('GET', p);
  post = <T>(p: string, b: unknown = {}) => this.req<T>('POST', p, b);
  patch = <T>(p: string, b: unknown) => this.req<T>('PATCH', p, b);
}

function fileBytes(f: DemoFile, lang: DemoLang): Buffer {
  if (f.pdf) return makePdf(f.pdf.title[lang], f.pdf.lines.map((l) => l[lang]));
  if (f.md) return Buffer.from(f.md[lang], 'utf8');
  return robotPng();
}

/**
 * Creates one demo survey through the app's own API, so every validation and the encryption apply as for a real survey.
 * The clock runs from twelve days ago to an hour ago, so answers and results carry plausible dates.
 */
export async function seedDemoSurvey(deps: AppDeps, lang: DemoLang): Promise<DemoInfoDto> {
  const realNow = deps.now();
  const clock = { t: realNow - 12 * DAY_MS };
  const app = createApp({
    ...deps,
    // The demo surveys are not subject to the survey quotas (they do not count towards them either, see routes/create.ts).
    config: { ...deps.config, creationKey: '', allowOpenCreation: true, staticDir: '', maxActiveSurveys: Infinity, maxSurveysPerIp: Infinity },
    now: () => clock.t,
    turnstile: null,
    limiter: new RateLimiter(() => clock.t),
  });
  const admin = new SeedClient(app, deps);

  // 23:59 local time on the deadline day.
  const closesDay = epochToZonedLocal(realNow + DEMO_SURVEY.closesInDays * DAY_MS, DEMO_SURVEY.timezone).slice(0, 10);
  const closesAt = zonedLocalToEpoch(`${closesDay}T23:59`, DEMO_SURVEY.timezone);
  const created = await admin.post<CreatedSurveyDto>('/api/surveys', {
    title: DEMO_SURVEY.title[lang],
    descriptionMd: DEMO_SURVEY.descriptionMd[lang],
    minRank: DEMO_SURVEY.minRank,
    maxRank: DEMO_SURVEY.maxRank,
    commentEnabled: DEMO_SURVEY.commentEnabled,
    closesAt,
    expiresAt: realNow + DEMO_SURVEY.expiresInDays * DAY_MS,
    timezone: DEMO_SURVEY.timezone,
    accessCode: DEMO_SURVEY.accessCode[lang],
    resultsMode: 'code',
    resultsCode: DEMO_SURVEY.resultsCode[lang],
    projects: DEMO_OPTIONS.map((o) => ({
      title: o.title[lang],
      descriptionMd: o.descriptionMd[lang].replace(/\s*\{\{image\}\}/, ''),
      capacity: o.capacity,
    })),
  });
  const slug = created.slug;
  const base = `/api/admin/${slug}`;
  try {
    const survey = await admin.get<AdminSurveyDto>(base);
    const projectId = new Map(DEMO_OPTIONS.map((o, i) => [o.key, survey.projects.find((p) => p.position === i + 1)!.id]));

    const upload = async (f: DemoFile, pid: number | null) => {
      clock.t += 60_000;
      const headers: Record<string, string> = { 'x-filename': encodeURIComponent(f.name[lang]), 'x-visibility': f.visibility };
      if (pid !== null) headers['x-project-id'] = String(pid);
      return admin.req<{ uuid: string }>('PUT', `${base}/files`, new Uint8Array(fileBytes(f, lang)), headers);
    };
    for (const o of DEMO_OPTIONS) {
      const pid = projectId.get(o.key)!;
      for (const f of o.files ?? []) {
        const { uuid } = await upload(f, pid);
        if (f.image) {
          await admin.patch(`${base}/projects/${pid}`, {
            descriptionMd: o.descriptionMd[lang].replace('{{image}}', `![${o.title[lang]}](/api/files/${uuid})`),
          });
        }
      }
      if (o.withdrawn) await admin.patch(`${base}/projects/${pid}`, { withdrawn: true });
    }
    for (const f of DEMO_SURVEY.files) await upload(f, null);

    clock.t = realNow - 11 * DAY_MS;
    await admin.post(`${base}/transition`, { to: 'open' });

    // Answers through the survey link, spread over about nine days.
    const online = DEMO_STUDENTS.filter((s) => s.via === 'student');
    const ranking = (keys: string[]) => keys.map((k) => projectId.get(k)!);
    for (const [i, s] of online.entries()) {
      clock.t = realNow - 11 * DAY_MS + Math.round(((i + 1) * 9 * DAY_MS) / (online.length + 1)) + ((i * 7919) % 3600) * 1000;
      const student = new SeedClient(app, deps, created.studentLinkKey);
      await student.post(`/api/s/${slug}/unlock`, { code: DEMO_SURVEY.accessCode[lang] });
      await student.post(`/api/s/${slug}/submissions`, { name: s.name, ranking: ranking(s.ranking), comment: s.comment?.[lang] ?? null });
    }

    // Paper forms, entered by the teacher; two students may submit again.
    clock.t = realNow - 2 * DAY_MS;
    await admin.post(`${base}/session`, { token: created.adminToken, pin: created.pin });
    const imported = DEMO_STUDENTS.filter((s) => s.via === 'import');
    await admin.post(`${base}/submissions/bulk`, {
      items: imported.map((s) => ({ name: s.name, ranking: ranking(s.ranking), comment: s.comment?.[lang] ?? null })),
    });
    clock.t += 3_600_000;
    const subs = await admin.get<SubmissionDto[]>(`${base}/submissions`);
    const subId = new Map(subs.map((s) => [s.name, s.id]));
    for (const s of DEMO_STUDENTS.filter((x) => x.unlocked)) await admin.patch(`${base}/submissions/${subId.get(s.name)}`, { locked: false });

    // The stored MATWA results, then the teacher's adjustment of one of them.
    clock.t = realNow - DAY_MS;
    const inst = await admin.post<InstanceDto>(`${base}/instance`, { seed: DEMO_SEED });
    if (inst.text !== fixture.instanceText) throw new Error('demo seed: matwa.json does not match the demo content; run `pnpm --filter ./server run demo:matwa`');
    const ids = new Map<string, number>();
    for (const r of fixture.results) {
      clock.t += 60_000;
      const parsed = parseMatching(r.text, inst.studentMap, inst.projectMap);
      const a = await admin.post<AllocationDto>(`${base}/allocations`, {
        instanceHash: inst.instanceHash,
        seed: inst.seed,
        algorithm: r.algorithm,
        source: 'matws',
        assignments: Object.values(inst.studentMap).map((sid) => ({ submissionId: sid, projectId: parsed.assigned.get(sid) ?? null })),
        matwaStats: r.stats,
      });
      ids.set(r.algorithm, a.id);
    }
    const allocations = await admin.get<AllocationDto[]>(`${base}/allocations`);
    const baseAlloc = allocations.find((a) => a.id === ids.get(DEMO_MANUAL_BASE))!;
    const moved = new Map(fixture.manual.map((m) => [subId.get(m.name)!, projectId.get(m.option)!]));
    clock.t += 25 * 60_000;
    await admin.post(`${base}/allocations`, {
      instanceHash: inst.instanceHash,
      seed: inst.seed,
      algorithm: MANUAL_LABEL[lang].algorithm,
      source: 'manual',
      parentId: baseAlloc.id,
      label: `${MANUAL_LABEL[lang].basedOn} #${baseAlloc.id}`,
      assignments: baseAlloc.assignments.map((a) => ({ submissionId: a.submissionId, projectId: moved.get(a.submissionId) ?? a.projectId })),
    });

    // Nobody keeps the sessions the seeding opened.
    const row = getSurveyBySlug(deps.db, slug, realNow)!;
    for (const kind of ['admin', 'student'] as const) dropSessions(deps.db, row.id, kind);
    return { slug, adminToken: created.adminToken, pin: created.pin, studentLinkKey: created.studentLinkKey, accessCode: DEMO_SURVEY.accessCode[lang], lang };
  } catch (e) {
    const row = deps.db.prepare('SELECT id FROM surveys WHERE slug = ?').get(slug) as { id: number } | undefined;
    if (row) deleteSurvey(deps, row.id);
    throw e;
  }
}

function deleteBySlug(deps: AppDeps, slugs: string[]): void {
  for (const slug of slugs) {
    const row = deps.db.prepare('SELECT id FROM surveys WHERE slug = ?').get(slug) as { id: number } | undefined;
    if (row) deleteSurvey(deps, row.id);
  }
}

/** Whether the demo surveys have to be (re)created: missing, older content, or close to their deadline. */
export function demoNeedsSeed(deps: AppDeps, reg: DemoRegistry | null): boolean {
  if (!reg || reg.version !== DEMO_CONTENT_VERSION) return true;
  const now = deps.now();
  return DEMO_LANGS.some((lang) => {
    const info = reg.surveys[lang];
    const row = info ? getSurveyBySlug(deps.db, info.slug, now) : null;
    return !row || row.status !== 'open' || row.closes_at === null || row.closes_at - now < RESEED_BEFORE_DEADLINE_MS;
  });
}

let queue: Promise<void> = Promise.resolve();

/**
 * Keeps the read-only demo surveys in place (at startup and from the hourly job): creates them when they are missing or
 * stale and only then removes the old ones, so the demo link keeps working meanwhile. With DEMO_SURVEY=false the demo
 * surveys are removed. Calls run one after another; a call that finds the demo up to date does nothing.
 */
export function ensureDemo(deps: AppDeps): Promise<void> {
  const run = queue.then(() => syncDemo(deps));
  queue = run.catch(() => {});
  return run;
}

/**
 * Old demo surveys stay in the registry as `retired` (and so stay read-only) until they are deleted: their credentials
 * were public, so they must never become writable.
 */
function retire(deps: AppDeps, reg: DemoRegistry | null, next: DemoRegistry | null, slugs: string[]): void {
  const retired = [...new Set([...(reg?.retired ?? []), ...slugs])];
  if (retired.length) {
    writeDemoRegistry(deps.db, { ...(next ?? { version: 0, seededAt: 0, surveys: {} }), retired });
    deleteBySlug(deps, retired);
  }
  writeDemoRegistry(deps.db, next);
}

async function syncDemo(deps: AppDeps): Promise<void> {
  const reg = readDemoRegistry(deps.db);
  const oldSlugs = Object.values(reg?.surveys ?? {}).map((s) => s.slug);
  if (!deps.config.demoSurvey) {
    if (reg) {
      retire(deps, reg, null, oldSlugs);
      deps.log.info('demo.removed');
    }
    return;
  }
  if (!demoNeedsSeed(deps, reg)) {
    // Leftovers of a renewal that was interrupted before the old surveys were deleted.
    if (reg?.retired?.length) retire(deps, reg, { version: reg.version, seededAt: reg.seededAt, surveys: reg.surveys }, []);
    return;
  }
  const surveys: DemoRegistry['surveys'] = {};
  try {
    for (const lang of DEMO_LANGS) surveys[lang] = await seedDemoSurvey(deps, lang);
  } catch (e) {
    deleteBySlug(deps, Object.values(surveys).map((s) => s.slug));
    deps.log.error('demo.seed_failed', { error: (e as Error).message });
    return;
  }
  retire(deps, reg, { version: DEMO_CONTENT_VERSION, seededAt: deps.now(), surveys }, oldSlugs);
  deps.log.info('demo.seeded', { slugs: Object.values(surveys).map((s) => s.slug) });
}
