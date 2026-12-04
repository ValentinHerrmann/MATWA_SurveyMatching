import { afterEach, describe, expect, it } from 'vitest';
import { buildInstance, DAY_MS, type AdminSurveyDto, type AllocationDto, type DemoInfoDto, type SubmissionDto } from '@matwa/shared';
import { DEMO_STUDENTS, demoInstanceInput } from '../src/demo/content';
import fixture from '../src/demo/matwa.json';
import { readDemoRegistry, writeDemoRegistry } from '../src/demo/registry';
import { ensureDemo } from '../src/demo/seed';
import { Client, createTestContext, surveyBody, type TestCtx } from './helpers';

let ctx: TestCtx;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: Response): Promise<any> => r.json();
afterEach(() => ctx?.close());

async function seeded(env: Record<string, string> = {}): Promise<TestCtx> {
  ctx = createTestContext({ env });
  await ensureDemo(ctx.deps);
  return ctx;
}

async function demoAdmin(lang = 'en'): Promise<{ admin: Client; info: DemoInfoDto }> {
  const anon = new Client(ctx);
  const res = await anon.get(`/api/demo?lang=${lang}`);
  expect(res.status).toBe(200);
  const info = (await json(res)) as DemoInfoDto;
  const admin = new Client(ctx);
  expect((await admin.post(`/api/admin/${info.slug}/session`, { token: info.adminToken, pin: info.pin })).status).toBe(204);
  return { admin, info };
}

describe('demo survey', () => {
  it('stored MATWA results belong to the demo content', () => {
    expect(buildInstance(demoInstanceInput()).text).toBe(fixture.instanceText);
  });

  it('is seeded in both languages with answers, files and differing allocations', { timeout: 60_000 }, async () => {
    await seeded();
    const reg = readDemoRegistry(ctx.deps.db)!;
    expect(Object.keys(reg.surveys).sort()).toEqual(['de', 'en']);
    expect((await json(await new Client(ctx).get('/api/config'))).demo).toBe(true);

    const { admin, info } = await demoAdmin('de');
    expect(info.lang).toBe('de');
    const survey = (await json(await admin.get(`/api/admin/${info.slug}`))) as AdminSurveyDto;
    expect(survey.demo).toBe(true);
    expect(survey.effectiveState).toBe('open');
    expect(survey.projects.filter((p) => p.withdrawn)).toHaveLength(1);
    expect(survey.files.map((f) => f.visibility).sort()).toEqual(expect.arrayContaining(['both', 'results', 'survey_page']));
    expect(survey.projects.find((p) => p.position === 1)!.descriptionMd).toMatch(/!\[.*\]\(\/api\/files\/[0-9a-f-]{36}\)/);

    const subs = (await json(await admin.get(`/api/admin/${info.slug}/submissions`))) as SubmissionDto[];
    expect(subs).toHaveLength(DEMO_STUDENTS.length);
    expect(subs.filter((s) => s.source === 'admin')).toHaveLength(DEMO_STUDENTS.filter((s) => s.via === 'import').length);
    expect(subs.filter((s) => !s.locked)).toHaveLength(DEMO_STUDENTS.filter((s) => s.unlocked).length);

    const allocs = (await json(await admin.get(`/api/admin/${info.slug}/allocations`))) as AllocationDto[];
    expect(allocs).toHaveLength(fixture.results.length + 1);
    expect(allocs.every((a) => !a.stale)).toBe(true);
    expect(allocs.some((a) => a.source === 'manual' && a.parentId !== null)).toBe(true);
    // Greedy, Generous and Cost-optimal each come out differently; no result is best in every respect.
    const profiles = new Set(allocs.filter((a) => a.source === 'matws').map((a) => JSON.stringify([a.stats.profile, a.stats.unmatched])));
    expect(profiles.size).toBeGreaterThanOrEqual(4);
    const mostFirst = Math.max(...allocs.map((a) => a.stats.profile[0] ?? 0));
    const fewestLast = Math.min(...allocs.map((a) => a.stats.profile.length));
    expect(allocs.some((a) => a.stats.profile[0] === mostFirst && a.stats.profile.length === fewestLast)).toBe(false);
    // Realistic answers: at most half of the class gets its first choice, whichever allocation is chosen.
    for (const a of allocs) expect(a.stats.profile[0] ?? 0).toBeLessThanOrEqual(DEMO_STUDENTS.length / 2);
  });

  it('refuses every change but allows signing in, building the instance and trying the student view', { timeout: 60_000 }, async () => {
    await seeded();
    const { admin, info } = await demoAdmin();
    const s = info.slug;
    const survey = (await json(await admin.get(`/api/admin/${s}`))) as AdminSurveyDto;
    const pid = survey.projects[0]!.id;
    const writes: [string, string, unknown][] = [
      ['PATCH', `/api/admin/${s}`, { rev: survey.rev, title: 'Hacked' }],
      ['POST', `/api/admin/${s}/transition`, { to: 'closed' }],
      ['POST', `/api/admin/${s}/projects`, { title: 'X', capacity: 1 }],
      ['PATCH', `/api/admin/${s}/projects/${pid}`, { capacity: 9 }],
      ['DELETE', `/api/admin/${s}/projects/${pid}`, undefined],
      ['POST', `/api/admin/${s}/submissions`, { name: 'Eve', ranking: [pid] }],
      ['POST', `/api/admin/${s}/credentials/rotate`, {}],
      ['POST', `/api/admin/${s}/rekey`, {}],
      ['POST', `/api/admin/${s}/links/rotate`, { target: 'student' }],
      ['POST', `/api/admin/${s}/publish`, { allocationId: 1 }],
      ['PUT', `/api/admin/${s}/files`, 'hello'],
      ['DELETE', `/api/admin/${s}`, { confirmSlug: s }],
    ];
    for (const [method, path, body] of writes) {
      const res = await admin.req(method, path, body, method === 'PUT' ? { 'x-filename': 'a.txt' } : {});
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await json(res)).error.code).toBe('DEMO_READONLY');
    }
    expect((await admin.post(`/api/admin/${s}/instance`, {})).status).toBe(200);
    expect(((await json(await admin.get(`/api/admin/${s}`))) as AdminSurveyDto).title).toBe(survey.title);

    // Wrong PINs never lock the demo.
    const guest = new Client(ctx, '198.51.100.7');
    for (let i = 0; i < 7; i++) expect((await guest.post(`/api/admin/${s}/session`, { token: info.adminToken, pin: '000000x' })).status).toBe(401);
    expect((await guest.post(`/api/admin/${s}/session`, { token: info.adminToken, pin: info.pin })).status).toBe(204);

    const student = new Client(ctx, '198.51.100.8', info.studentLinkKey);
    const meta = await json(await student.get(`/api/s/${s}`));
    expect(meta.demo).toEqual({ accessCode: info.accessCode });
    expect((await student.post(`/api/s/${s}/unlock`, { code: info.accessCode })).status).toBe(204);
    const form = await json(await student.get(`/api/s/${s}/survey`));
    expect(form.demo).toBe(true);
    const res = await student.post(`/api/s/${s}/submissions`, { name: 'Visitor', ranking: form.projects.slice(0, 2).map((p: { id: number }) => p.id) });
    expect(res.status).toBe(403);
    expect((await json(res)).error.code).toBe('DEMO_READONLY');
  });

  it('leaves other surveys writable', { timeout: 60_000 }, async () => {
    await seeded();
    const owner = new Client(ctx);
    const created = await json(await owner.post('/api/surveys', surveyBody(ctx)));
    const survey = (await json(await owner.get(`/api/admin/${created.slug}`))) as AdminSurveyDto;
    expect(survey.demo).toBe(false);
    expect((await owner.patch(`/api/admin/${created.slug}`, { rev: survey.rev, title: 'Renamed' })).status).toBe(200);
  });

  it('is renewed before its deadline and removed when switched off', { timeout: 90_000 }, async () => {
    await seeded();
    const first = readDemoRegistry(ctx.deps.db)!;
    await ensureDemo(ctx.deps);
    expect(readDemoRegistry(ctx.deps.db)).toEqual(first);

    ctx.clock.t += 15 * DAY_MS;
    await ensureDemo(ctx.deps);
    const second = readDemoRegistry(ctx.deps.db)!;
    expect(second.surveys.en!.slug).not.toBe(first.surveys.en!.slug);
    const slugs = (ctx.deps.db.prepare('SELECT slug FROM surveys').all() as { slug: string }[]).map((r) => r.slug).sort();
    expect(slugs).toEqual([second.surveys.de!.slug, second.surveys.en!.slug].sort());

    const off = { ...ctx.deps, config: { ...ctx.deps.config, demoSurvey: false } };
    await ensureDemo(off);
    expect(readDemoRegistry(ctx.deps.db)).toBeNull();
    expect(ctx.deps.db.prepare('SELECT COUNT(*) AS n FROM surveys').get()).toEqual({ n: 0 });
  });

  it('works without a client IP header, outside the survey quotas, and for a whole class on one network', { timeout: 60_000 }, async () => {
    await seeded({ CLIENT_IP_HEADER: '', MAX_ACTIVE_SURVEYS: '1', MAX_SURVEYS_PER_IP: '1' });
    expect(readDemoRegistry(ctx.deps.db)).not.toBeNull();
    // The demo surveys do not use up the quota of real surveys.
    expect((await new Client(ctx).post('/api/surveys', surveyBody(ctx))).status).toBe(201);
    const info = (await json(await new Client(ctx).get('/api/demo?lang=en'))) as DemoInfoDto;
    for (let i = 0; i < 40; i++) {
      expect((await new Client(ctx).post(`/api/admin/${info.slug}/session`, { token: info.adminToken, pin: info.pin })).status).toBe(204);
    }
  });

  it('keeps replaced demo surveys read-only until they are deleted', { timeout: 90_000 }, async () => {
    await seeded();
    const { admin, info } = await demoAdmin();
    const reg = readDemoRegistry(ctx.deps.db)!;
    // As if a renewal stopped after registering the new surveys but before deleting this one.
    const { en: _old, ...rest } = reg.surveys;
    writeDemoRegistry(ctx.deps.db, { ...reg, surveys: rest, retired: [info.slug] });
    const survey = (await json(await admin.get(`/api/admin/${info.slug}`))) as AdminSurveyDto;
    expect((await admin.patch(`/api/admin/${info.slug}`, { rev: survey.rev, title: 'Hacked' })).status).toBe(403);
    await ensureDemo(ctx.deps);
    expect(ctx.deps.db.prepare('SELECT 1 FROM surveys WHERE slug = ?').get(info.slug)).toBeUndefined();
    expect(readDemoRegistry(ctx.deps.db)!.retired ?? []).toEqual([]);
  });

  it('is not offered when switched off', async () => {
    await seeded({ DEMO_SURVEY: 'false' });
    expect((await new Client(ctx).get('/api/demo')).status).toBe(404);
    expect((await json(await new Client(ctx).get('/api/config'))).demo).toBe(false);
  });
});
