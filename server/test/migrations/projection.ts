/**
 * Semantic projection of all data reachable through the API. Used to prove that a database migrated from an old
 * fixture still exposes exactly the same data. This file may evolve with the API; fixtures may not.
 */
import { Client, type TestCtx } from '../helpers';

export interface FixtureCredential {
  slug: string;
  adminToken: string;
  pin: string;
  accessCode: string;
  resultsCode: string | null;
  /** Fixtures from v2 on: secret parts of the student and results links. Older fixtures use legacy (keyless) links. */
  studentLinkKey?: string;
  resultsLinkKey?: string;
  expired?: boolean;
}

export interface FixtureExpect {
  version: number;
  now: number;
  credentials: FixtureCredential[];
  projection: unknown;
}

export async function projectAll(ctx: TestCtx, creds: FixtureCredential[]): Promise<unknown> {
  const out: Record<string, unknown> = {};
  for (const cr of creds) {
    if (cr.expired) continue;
    const admin = new Client(ctx, '198.51.100.250');
    const login = await admin.post(`/api/admin/${cr.slug}/session`, { token: cr.adminToken, pin: cr.pin });
    if (login.status !== 204) throw new Error(`login failed for ${cr.slug}: ${login.status} ${await login.text()}`);
    const s = (await (await admin.get(`/api/admin/${cr.slug}`)).json()) as any;
    const titles = new Map<number, string>(s.projects.map((p: any) => [p.id, p.title]));
    const subs = (await (await admin.get(`/api/admin/${cr.slug}/submissions`)).json()) as any[];
    const allocs = (await (await admin.get(`/api/admin/${cr.slug}/allocations`)).json()) as any[];
    const subName = new Map<number, string>(subs.map((x) => [x.id, x.name]));
    let results: unknown = null;
    if (s.status === 'published') {
      const r = (await (await admin.get(`/api/r/${cr.slug}/results`)).json()) as any;
      const project = (x: any) => ({
        title: x.title,
        projects: x.projects.map((p: any) => ({ title: p.title, students: p.students, files: p.files.map((f: any) => f.filename) })),
        unmatched: x.unmatched,
        files: x.files.map((f: any) => f.filename),
      });
      results = project(r);
      // Non-admin viewers (through the results link, plus code) must see exactly what the admin sees.
      if (s.resultsMode !== 'private') {
        const viewer = new Client(ctx, '198.51.100.252', cr.resultsLinkKey);
        const u = await viewer.post(`/api/r/${cr.slug}/unlock`, s.resultsMode === 'code' ? { code: cr.resultsCode } : {});
        if (u.status !== 204) throw new Error(`results unlock failed for ${cr.slug}: ${u.status}`);
        const vr = (await (await viewer.get(`/api/r/${cr.slug}/results`)).json()) as any;
        if (JSON.stringify(project(vr)) !== JSON.stringify(results)) throw new Error(`results differ for viewer of ${cr.slug}`);
      }
    }
    const student = new Client(ctx, '198.51.100.251', cr.studentLinkKey);
    const unlocked = (await student.post(`/api/s/${cr.slug}/unlock`, { code: cr.accessCode })).status;
    const sv = unlocked === 204 ? ((await (await student.get(`/api/s/${cr.slug}/survey`)).json()) as any) : null;
    out[cr.slug] = {
      title: s.title,
      descriptionMd: s.descriptionMd,
      status: s.status,
      effectiveState: s.effectiveState,
      minRank: s.minRank,
      maxRank: s.maxRank,
      commentEnabled: s.commentEnabled,
      closesAt: s.closesAt,
      expiresAt: s.expiresAt,
      timezone: s.timezone,
      resultsMode: s.resultsMode,
      publishedStale: s.publishedStale,
      projects: s.projects.map((p: any) => ({ title: p.title, capacity: p.capacity, withdrawn: p.withdrawn, referenced: p.referenced })),
      files: s.files.map((f: any) => ({
        filename: f.filename,
        visibility: f.visibility,
        project: f.projectId ? titles.get(f.projectId) : null,
        kind: f.kind,
        size: f.size,
      })),
      submissions: subs.map((x) => ({
        name: x.name,
        ranking: x.ranking.map((id: number) => titles.get(id)),
        comment: x.comment,
        locked: x.locked,
        source: x.source,
      })),
      allocations: allocs.map((a) => ({
        algorithm: a.algorithm,
        source: a.source,
        label: a.label,
        hasParent: a.parentId !== null,
        stale: a.stale,
        published: a.published,
        stats: a.stats,
        assignments: a.assignments
          .map((x: any) => [subName.get(x.submissionId), x.projectId === null ? null : titles.get(x.projectId)])
          .sort((p: any, q: any) => String(p[0]).localeCompare(String(q[0]))),
      })),
      results,
      studentView: sv && { projects: sv.projects.map((p: any) => p.title), files: sv.files.map((f: any) => f.filename) },
    };
  }
  return out;
}
