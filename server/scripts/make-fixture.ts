/**
 * Generates the migration fixture for the CURRENT head schema version:
 *   test/fixtures/db/v<HEAD>.sql          deterministic SQL dump of a richly populated database
 *   test/fixtures/db/v<HEAD>.expect.json  credentials + semantic projection of the data via the API
 *
 * Run once per schema version, right after adding a migration (`pnpm db:fixture`), then
 * `pnpm --filter ./server run migrations:lock`. Existing fixtures are never overwritten.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HEAD } from '../src/migrations/index';
import { dumpDatabase } from '../src/db/dump';
import { createSurvey, createTestContext, openSurvey, studentClient, studentSubmit } from '../test/helpers';
import { projectAll, type FixtureCredential, type FixtureExpect } from '../test/migrations/projection';

const dir = fileURLToPath(new URL('../test/fixtures/db/', import.meta.url));
const sqlPath = `${dir}v${HEAD}.sql`;
const expPath = `${dir}v${HEAD}.expect.json`;
if (existsSync(sqlPath) || existsSync(expPath)) {
  console.error(`Fixture for v${HEAD} already exists. Fixtures are immutable.`);
  process.exit(1);
}

const ctx = createTestContext();
const day = 86_400_000;
const creds: FixtureCredential[] = [];
const j = async (r: Response) => {
  if (r.status >= 400) throw new Error(`${r.status} ${await r.text()}`);
  return r.status === 204 ? null : ((await r.json()) as any);
};
const enc = (s: string) => new TextEncoder().encode(s);

async function make(overrides: Record<string, unknown>, extra: Partial<FixtureCredential> = {}) {
  const r = await createSurvey(ctx, overrides);
  const body = { accessCode: 'STUDENT1', resultsCode: 'RESULTS1', ...overrides } as any;
  creds.push({
    slug: r.slug,
    adminToken: r.adminToken,
    pin: r.pin,
    accessCode: body.accessCode,
    resultsCode: body.resultsCode,
    studentLinkKey: r.studentLinkKey,
    resultsLinkKey: r.resultsLinkKey,
    ...extra,
  });
  return r;
}

// 1) Draft, unicode + max length title, no projects, no deadline, private results, emoji description
await make({
  title: 'Ü'.repeat(150) + ' 🎓 Seminar ' + 'x'.repeat(200 - 150 - 12),
  descriptionMd: '## Beschreibung 🎉\n\n- Punkt *eins*\n- `code`\n\n' + 'Lorem ipsum. '.repeat(100),
  projects: [],
  closesAt: null,
  resultsMode: 'private',
  resultsCode: null,
  commentEnabled: false,
});

// 2) Open survey: withdrawn project, unicode names, unlocked + admin-created submissions, files
{
  const { admin, slug } = await make({ title: 'Offene Umfrage', minRank: 1, maxRank: 4 });
  await j(await admin.post(`/api/admin/${slug}/projects`, { title: 'Delta 🚀', descriptionMd: 'D'.repeat(20000), capacity: 1000 }));
  await openSurvey(admin, slug);
  const st = await j(await admin.get(`/api/admin/${slug}`));
  const [a, b, g, d] = st.projects.map((p: any) => p.id);
  await studentSubmit(ctx, slug, 'Zoë 🎉', [a, b, g, d]);
  await studentSubmit(ctx, slug, 'Ömer Çelik', [d]);
  await studentSubmit(ctx, slug, "O'Brien; \"quoted\"", [g, a]);
  const s = studentClient(ctx, slug, '203.0.113.60');
  await j(await s.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' }));
  await j(await s.post(`/api/s/${slug}/submissions`, { name: 'Max Mustermann', ranking: [b], comment: 'K'.repeat(2000) }));
  const subs = await j(await admin.get(`/api/admin/${slug}/submissions`));
  await j(await admin.patch(`/api/admin/${slug}/submissions/${subs[1].id}`, { locked: false }));
  await j(await admin.post(`/api/admin/${slug}/submissions`, { name: 'Nachzügler (admin)', ranking: [a, g], comment: null }));
  await j(await admin.patch(`/api/admin/${slug}/projects/${b}`, { withdrawn: true }));
  const up = (name: string, data: Uint8Array, h: Record<string, string>) =>
    admin.req('PUT', `/api/admin/${slug}/files`, data, { 'x-filename': encodeURIComponent(name), ...h });
  await j(await up('Anleitung.pdf', enc('%PDF-1.4\n%%EOF\n'), { 'x-visibility': 'survey_page' }));
  await j(await up('Projekt Delta.md', enc('# Delta\nDetails'), { 'x-visibility': 'both', 'x-project-id': String(d) }));
  await j(await up('daten.xlsx', enc('PK\u0003\u0004fake'), { 'x-visibility': 'results', 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}

// 3) Closed survey with an allocation chain (MATWA result + manual child), not published
{
  const { admin, slug } = await make({ title: 'Geschlossen', resultsMode: 'public', resultsCode: null });
  await openSurvey(admin, slug);
  const st = await j(await admin.get(`/api/admin/${slug}`));
  const [a, b, g] = st.projects.map((p: any) => p.id);
  await studentSubmit(ctx, slug, 'Anna', [a, b]);
  await studentSubmit(ctx, slug, 'Ben', [a, g]);
  await studentSubmit(ctx, slug, 'Cem', [b, a, g]);
  await j(await admin.post(`/api/admin/${slug}/transition`, { to: 'closed' }));
  const inst = await j(await admin.post(`/api/admin/${slug}/instance`, { seed: 'fixture-seed-3' }));
  const ids = Object.values(inst.studentMap) as number[];
  const parent = await j(
    await admin.post(`/api/admin/${slug}/allocations`, {
      instanceHash: inst.instanceHash,
      seed: inst.seed,
      algorithm: 'Greedy (1-sided preferences)',
      source: 'matws',
      assignments: ids.map((sid, i) => ({ submissionId: sid, projectId: [a, b, g][i % 3] })),
      matwaStats: { Size: '3', 'Profile (Student)': '(2, 1)' },
      rawResult: [{ status: 'success', matchings: [] }],
    }),
  );
  await j(
    await admin.post(`/api/admin/${slug}/allocations`, {
      instanceHash: inst.instanceHash,
      seed: inst.seed,
      algorithm: 'Manual adjustment',
      source: 'manual',
      parentId: parent.id,
      label: 'Tausch Anna/Ben',
      assignments: ids.map((sid, i) => ({ submissionId: sid, projectId: i === 0 ? null : [a, b, g][i % 3] })),
    }),
  );
}

// 4) Published survey (results code) with an unmatched student and a later edit (published stale)
{
  const { admin, slug } = await make({ title: 'Veröffentlicht', projects: [{ title: 'Nur eins', descriptionMd: '', capacity: 1 }], minRank: 1, maxRank: 1 });
  await openSurvey(admin, slug);
  const st = await j(await admin.get(`/api/admin/${slug}`));
  const [p] = st.projects.map((x: any) => x.id);
  await studentSubmit(ctx, slug, 'Erster', [p]);
  await studentSubmit(ctx, slug, 'Zweite', [p]);
  await j(await admin.req('PUT', `/api/admin/${slug}/files`, enc('# Ergebnis-Info'), { 'x-filename': 'ergebnis.md', 'x-visibility': 'results' }));
  await j(await admin.post(`/api/admin/${slug}/transition`, { to: 'closed' }));
  const inst = await j(await admin.post(`/api/admin/${slug}/instance`, { seed: 'fixture-seed-4' }));
  const ids = Object.values(inst.studentMap) as number[];
  const alloc = await j(
    await admin.post(`/api/admin/${slug}/allocations`, {
      instanceHash: inst.instanceHash,
      seed: inst.seed,
      algorithm: 'Stable (Student Optimal)',
      source: 'paste',
      assignments: ids.map((sid, i) => ({ submissionId: sid, projectId: i === 0 ? p : null })),
    }),
  );
  await j(await admin.post(`/api/admin/${slug}/publish`, { allocationId: alloc.id }));
  await j(await admin.patch(`/api/admin/${slug}/projects/${p}`, { title: 'Nur eins (umbenannt)' }));
}

// 5) Survey that expired but was not yet cleaned up
{
  await make({ title: 'Abgelaufen', closesAt: ctx.clock.t + day, expiresAt: ctx.clock.t + 2 * day }, { expired: true });
}

ctx.clock.t += 3 * day; // survey 5 now expired; others still valid (deadline of 2-4 is 7 days)

const projection = await projectAll(ctx, creds);
const expect: FixtureExpect = { version: HEAD, now: ctx.clock.t, credentials: creds, projection };
writeFileSync(sqlPath, dumpDatabase(ctx.deps.db));
writeFileSync(expPath, JSON.stringify(expect, null, 2) + '\n');
ctx.close();
console.log(`Wrote ${sqlPath} and ${expPath}. Now run: pnpm --filter ./server run migrations:lock`);
