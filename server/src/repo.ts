import {
  allocationStatsV1,
  buildInstance,
  fileKind,
  instanceHashMaterial,
  type AdminSurveyDto,
  type AllocationDto,
  type AllocationSource,
  type BuiltInstance,
  type EffectiveState,
  type FileDto,
  type FileVisibility,
  type ProjectDto,
  type ResultsMode,
  type SubmissionDto,
  type SurveyStatus,
} from '@matwa/shared';
import { sha256Hex } from './auth';
import type { DB } from './db/open';

export interface SurveyRow {
  id: number;
  slug: string;
  title: string;
  description_md: string;
  status: SurveyStatus;
  rev: number;
  admin_token_hash: string;
  pin_hash: string;
  admin_epoch: number;
  pin_fail_count: number;
  pin_locked_until: number | null;
  access_code: string;
  access_epoch: number;
  results_mode: ResultsMode;
  results_code: string | null;
  results_epoch: number;
  min_rank: number;
  max_rank: number;
  comment_enabled: number;
  closes_at: number | null;
  expires_at: number;
  timezone: string;
  published_allocation_id: number | null;
  published_snapshot: string | null;
  published_at: number | null;
  created_at: number;
  updated_at: number;
}

export const SURVEY_COLUMNS = `id, slug, title, description_md, status, rev, admin_token_hash, pin_hash, admin_epoch,
  pin_fail_count, pin_locked_until, access_code, access_epoch, results_mode, results_code, results_epoch, min_rank,
  max_rank, comment_enabled, closes_at, expires_at, timezone, published_allocation_id, published_snapshot,
  published_at, created_at, updated_at`;

export function getSurveyBySlug(db: DB, slug: string, now: number): SurveyRow | null {
  if (!/^[a-z0-9]{4,32}$/.test(slug)) return null;
  const row = db.prepare(`SELECT ${SURVEY_COLUMNS} FROM surveys WHERE slug = ?`).get(slug) as SurveyRow | undefined;
  if (!row || row.expires_at <= now) return null;
  return row;
}

export function getSurveyById(db: DB, id: number): SurveyRow | null {
  return (db.prepare(`SELECT ${SURVEY_COLUMNS} FROM surveys WHERE id = ?`).get(id) as SurveyRow | undefined) ?? null;
}

export function effectiveState(s: Pick<SurveyRow, 'status' | 'closes_at'>, now: number): EffectiveState {
  if (s.status === 'open') return s.closes_at !== null && now >= s.closes_at ? 'deadline_passed' : 'open';
  return s.status;
}

export function acceptsSubmissions(s: SurveyRow, now: number): boolean {
  return effectiveState(s, now) === 'open';
}

// --- Projects ---------------------------------------------------------------------------------

export interface ProjectRow {
  id: number;
  survey_id: number;
  position: number;
  title: string;
  description_md: string;
  capacity: number;
  withdrawn_at: number | null;
}
const PROJECT_COLUMNS = 'id, survey_id, position, title, description_md, capacity, withdrawn_at';

export function listProjects(db: DB, surveyId: number, activeOnly = false): ProjectRow[] {
  return db
    .prepare(
      `SELECT ${PROJECT_COLUMNS} FROM projects WHERE survey_id = ? ${activeOnly ? 'AND withdrawn_at IS NULL' : ''} ORDER BY position, id`,
    )
    .all(surveyId) as ProjectRow[];
}

export function getProject(db: DB, surveyId: number, projectId: number): ProjectRow | null {
  return (
    (db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ? AND survey_id = ?`).get(projectId, surveyId) as
      | ProjectRow
      | undefined) ?? null
  );
}

export function isProjectReferenced(db: DB, projectId: number): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM submission_ranks WHERE project_id = ?
         UNION ALL SELECT 1 FROM allocation_assignments WHERE project_id = ? LIMIT 1`,
      )
      .get(projectId, projectId),
  );
}

function projectDto(db: DB, p: ProjectRow, withRefs: boolean): ProjectDto {
  return {
    id: p.id,
    position: p.position,
    title: p.title,
    descriptionMd: p.description_md,
    capacity: p.capacity,
    withdrawn: p.withdrawn_at !== null,
    ...(withRefs ? { referenced: isProjectReferenced(db, p.id) } : {}),
  };
}

// --- Files ------------------------------------------------------------------------------------

export interface FileRow {
  id: number;
  uuid: string;
  survey_id: number;
  project_id: number | null;
  visibility: FileVisibility;
  filename: string;
  mime: string;
  size: number;
  sha256: string | null;
  status: 'uploading' | 'ready';
  created_at: number;
}
export const FILE_COLUMNS = 'id, uuid, survey_id, project_id, visibility, filename, mime, size, sha256, status, created_at';

export function listFiles(db: DB, surveyId: number): FileRow[] {
  return db
    .prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE survey_id = ? AND status = 'ready' ORDER BY id`)
    .all(surveyId) as FileRow[];
}

export function fileDto(f: FileRow): FileDto {
  return {
    uuid: f.uuid,
    filename: f.filename,
    mime: f.mime,
    size: f.size,
    visibility: f.visibility,
    projectId: f.project_id,
    kind: fileKind(f.filename, f.mime),
  };
}

export function visibleOnSurveyPage(v: FileVisibility): boolean {
  return v === 'survey_page' || v === 'both';
}
export function visibleOnResults(v: FileVisibility): boolean {
  return v === 'results' || v === 'both';
}

// --- Submissions ------------------------------------------------------------------------------

interface SubmissionRow {
  id: number;
  name: string;
  comment: string | null;
  locked: number;
  source: 'student' | 'admin';
  created_at: number;
  updated_at: number;
}

export function rankingsBySubmission(db: DB, surveyId: number): Map<number, number[]> {
  const rows = db
    .prepare(
      `SELECT r.submission_id AS sid, r.project_id AS pid FROM submission_ranks r
       JOIN submissions s ON s.id = r.submission_id WHERE s.survey_id = ? ORDER BY r.submission_id, r.rank`,
    )
    .all(surveyId) as { sid: number; pid: number }[];
  const map = new Map<number, number[]>();
  for (const r of rows) {
    const list = map.get(r.sid) ?? [];
    list.push(r.pid);
    map.set(r.sid, list);
  }
  return map;
}

export function listSubmissions(db: DB, surveyId: number): SubmissionDto[] {
  const rows = db
    .prepare(
      `SELECT id, name, comment, locked, source, created_at, updated_at FROM submissions WHERE survey_id = ? ORDER BY created_at, id`,
    )
    .all(surveyId) as SubmissionRow[];
  const ranks = rankingsBySubmission(db, surveyId);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    ranking: ranks.get(r.id) ?? [],
    comment: r.comment,
    locked: r.locked === 1,
    source: r.source,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function getSubmission(db: DB, surveyId: number, id: number): SubmissionDto | null {
  return listSubmissions(db, surveyId).find((s) => s.id === id) ?? null;
}

export function writeRanking(db: DB, submissionId: number, ranking: number[]): void {
  db.prepare('DELETE FROM submission_ranks WHERE submission_id = ?').run(submissionId);
  const ins = db.prepare('INSERT INTO submission_ranks (submission_id, rank, project_id) VALUES (?, ?, ?)');
  ranking.forEach((pid, idx) => ins.run(submissionId, idx + 1, pid));
}

// --- Instance & allocations -------------------------------------------------------------------

export function buildSurveyInstance(db: DB, surveyId: number, seed: string): { built: BuiltInstance; hash: string } {
  const projects = listProjects(db, surveyId, true);
  const ranks = rankingsBySubmission(db, surveyId);
  const subs = db.prepare('SELECT id FROM submissions WHERE survey_id = ?').all(surveyId) as { id: number }[];
  const built = buildInstance({
    students: subs.map((s) => ({ submissionId: s.id, ranking: ranks.get(s.id) ?? [] })),
    projects: projects.map((p) => ({ projectId: p.id, capacity: p.capacity })),
    seed,
  });
  return { built, hash: sha256Hex(instanceHashMaterial(built)) };
}

/** Current instance hash for a seed, or null if no instance can be built (e.g. no students). */
export function currentInstanceHash(db: DB, surveyId: number, seed: string): string | null {
  try {
    return buildSurveyInstance(db, surveyId, seed).hash;
  } catch {
    return null;
  }
}

interface AllocationRow {
  id: number;
  parent_id: number | null;
  algorithm: string;
  source: AllocationSource;
  instance_hash: string;
  seed: string;
  stats: string;
  label: string | null;
  created_at: number;
}

export function listAllocations(db: DB, survey: SurveyRow): AllocationDto[] {
  const rows = db
    .prepare(
      `SELECT id, parent_id, algorithm, source, instance_hash, seed, stats, label, created_at
       FROM allocations WHERE survey_id = ? ORDER BY id`,
    )
    .all(survey.id) as AllocationRow[];
  const assignRows = db
    .prepare(
      `SELECT a.allocation_id AS aid, a.submission_id AS sid, a.project_id AS pid FROM allocation_assignments a
       JOIN allocations al ON al.id = a.allocation_id WHERE al.survey_id = ? ORDER BY a.allocation_id, a.submission_id`,
    )
    .all(survey.id) as { aid: number; sid: number; pid: number | null }[];
  const byAlloc = new Map<number, { submissionId: number; projectId: number | null }[]>();
  for (const a of assignRows) {
    const l = byAlloc.get(a.aid) ?? [];
    l.push({ submissionId: a.sid, projectId: a.pid });
    byAlloc.set(a.aid, l);
  }
  const hashCache = new Map<string, string | null>();
  return rows.map((r) => {
    if (!hashCache.has(r.seed)) hashCache.set(r.seed, currentInstanceHash(db, survey.id, r.seed));
    return {
      id: r.id,
      parentId: r.parent_id,
      algorithm: r.algorithm,
      source: r.source,
      label: r.label,
      seed: r.seed,
      instanceHash: r.instance_hash,
      stats: allocationStatsV1.parse(JSON.parse(r.stats)),
      assignments: byAlloc.get(r.id) ?? [],
      createdAt: r.created_at,
      stale: hashCache.get(r.seed) !== r.instance_hash,
      published: survey.published_allocation_id === r.id,
    };
  });
}

export function isPublishedStale(db: DB, survey: SurveyRow): boolean {
  if (survey.published_allocation_id === null) return false;
  const a = db
    .prepare('SELECT instance_hash, seed FROM allocations WHERE id = ?')
    .get(survey.published_allocation_id) as { instance_hash: string; seed: string } | undefined;
  if (!a) return true;
  return currentInstanceHash(db, survey.id, a.seed) !== a.instance_hash;
}

// --- DTO --------------------------------------------------------------------------------------

export function adminSurveyDto(db: DB, s: SurveyRow, now: number): AdminSurveyDto {
  const files = listFiles(db, s.id);
  const subCount = (db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE survey_id = ?').get(s.id) as { n: number }).n;
  return {
    slug: s.slug,
    title: s.title,
    descriptionMd: s.description_md,
    status: s.status,
    effectiveState: effectiveState(s, now),
    rev: s.rev,
    minRank: s.min_rank,
    maxRank: s.max_rank,
    commentEnabled: s.comment_enabled === 1,
    closesAt: s.closes_at,
    expiresAt: s.expires_at,
    timezone: s.timezone,
    accessCode: s.access_code,
    resultsMode: s.results_mode,
    resultsCode: s.results_code,
    publishedAllocationId: s.published_allocation_id,
    publishedAt: s.published_at,
    publishedStale: isPublishedStale(db, s),
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    projects: listProjects(db, s.id).map((p) => projectDto(db, p, true)),
    files: files.map(fileDto),
    counts: { submissions: subCount, files: files.length, fileBytes: files.reduce((a, f) => a + f.size, 0) },
  };
}
