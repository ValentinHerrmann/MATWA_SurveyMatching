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
      results = {
        title: r.title,
        projects: r.projects.map((p: any) => ({ title: p.title, students: p.students, files: p.files.map((f: any) => f.filename) })),
        unmatched: r.unmatched,
        files: r.files.map((f: any) => f.filename),
      };
    }
    const student = new Client(ctx, '198.51.100.251');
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
