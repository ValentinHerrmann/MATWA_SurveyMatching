import { isDemoSlug } from './demo/registry';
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
  type SubmissionDto,
} from '@matwa/shared';
import { sha256Hex } from './auth';
import { open, openJson, seal, sealJson, sealTo, type SealOpener } from './crypto';
import type { DB } from './db/open';
import { readContent, readSecrets, submissionOpener, SURVEY_COLUMNS, type AdminKeys, type SurveyRow } from './vault';

export { SURVEY_COLUMNS, type SurveyRow } from './vault';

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

/** Project row without decryption (enough for capacities, ordering and existence checks). */
export interface ProjectMeta {
  id: number;
  survey_id: number;
  position: number;
  capacity: number;
  withdrawn_at: number | null;
  content_enc: string;
}
export interface ProjectRow extends ProjectMeta {
  title: string;
  description_md: string;
}
const PROJECT_COLUMNS = 'id, survey_id, position, capacity, withdrawn_at, content_enc';

export function listProjectMeta(db: DB, surveyId: number, activeOnly = false): ProjectMeta[] {
  return db
    .prepare(
      `SELECT ${PROJECT_COLUMNS} FROM projects WHERE survey_id = ? ${activeOnly ? 'AND withdrawn_at IS NULL' : ''} ORDER BY position, id`,
    )
    .all(surveyId) as ProjectMeta[];
}

export function getProjectMeta(db: DB, surveyId: number, projectId: number): ProjectMeta | null {
  return (
    (db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ? AND survey_id = ?`).get(projectId, surveyId) as
      | ProjectMeta
      | undefined) ?? null
  );
}

export function sealProject(ks: Buffer, title: string, descriptionMd: string): string {
  return sealJson(ks, { v: 1, title, descriptionMd }, 'project-content');
}

export function decryptProject(p: ProjectMeta, ks: Buffer): ProjectRow {
  const c = openJson<{ title: string; descriptionMd: string }>(ks, p.content_enc, 'project-content');
  return { ...p, title: c.title, description_md: c.descriptionMd };
}

export function listProjects(db: DB, surveyId: number, ks: Buffer, activeOnly = false): ProjectRow[] {
  return listProjectMeta(db, surveyId, activeOnly).map((p) => decryptProject(p, ks));
}

export function isProjectReferenced(db: DB, projectId: number, subs: SubmissionDto[]): boolean {
  if (subs.some((s) => s.ranking.includes(projectId))) return true;
  return Boolean(db.prepare('SELECT 1 FROM allocation_assignments WHERE project_id = ? LIMIT 1').get(projectId));
}

function projectDto(db: DB, p: ProjectRow, subs: SubmissionDto[] | null): ProjectDto {
  return {
    id: p.id,
    position: p.position,
    title: p.title,
    descriptionMd: p.description_md,
    capacity: p.capacity,
    withdrawn: p.withdrawn_at !== null,
    ...(subs ? { referenced: isProjectReferenced(db, p.id, subs) } : {}),
  };
}

// --- Files ------------------------------------------------------------------------------------

export interface FileRow {
  id: number;
  uuid: string;
  survey_id: number;
  project_id: number | null;
  visibility: FileVisibility;
  size: number;
  status: 'uploading' | 'ready';
  created_at: number;
  meta_enc: string;
  key_admin: string;
  key_survey: string | null;
  key_results: string | null;
}
export const FILE_COLUMNS = 'id, uuid, survey_id, project_id, visibility, size, status, created_at, meta_enc, key_admin, key_survey, key_results';

/** Which key the requester holds; decides which wrapped file key can be opened. */
export type FileAccess = { tier: 'admin'; ka: Buffer } | { tier: 'student'; ks: Buffer } | { tier: 'results'; kr: Buffer };

export interface OpenFile {
  row: FileRow;
  key: Buffer;
  filename: string;
  mime: string;
  /** True when `mime` was proven from the file's bytes at upload (only then are images served inline). */
  sniffed: boolean;
}

export function listFileRows(db: DB, surveyId: number): FileRow[] {
  return db
    .prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE survey_id = ? AND status = 'ready' ORDER BY id`)
    .all(surveyId) as FileRow[];
}

/** The file's key for this requester, or null if their tier is not allowed to read the file. */
export function fileKey(row: FileRow, access: FileAccess): Buffer | null {
  if (access.tier === 'admin') return open(access.ka, row.key_admin, 'file-key');
  if (access.tier === 'student') return row.key_survey ? open(access.ks, row.key_survey, 'file-key') : null;
  return row.key_results ? open(access.kr, row.key_results, 'file-key') : null;
}

export function sealFileMeta(fk: Buffer, filename: string, mime: string, sniffed = false): string {
  return sealJson(fk, sniffed ? { v: 1, filename, mime, sniffed } : { v: 1, filename, mime }, 'file-meta');
}

export function openFileRow(row: FileRow, access: FileAccess): OpenFile | null {
  const key = fileKey(row, access);
  if (!key) return null;
  const meta = openJson<{ filename: string; mime: string; sniffed?: boolean }>(key, row.meta_enc, 'file-meta');
  return { row, key, filename: meta.filename, mime: meta.mime, sniffed: meta.sniffed === true };
}

/** Ready files of a survey that this requester can read, decrypted metadata included. */
export function listFiles(db: DB, surveyId: number, access: FileAccess): OpenFile[] {
  return listFileRows(db, surveyId)
    .map((r) => openFileRow(r, access))
    .filter((f): f is OpenFile => f !== null);
}

/** Wrapped copies of a file key for the given visibility. */
export function wrapFileKey(fk: Buffer, keys: AdminKeys, visibility: FileVisibility) {
  return {
    key_admin: seal(keys.ka, fk, 'file-key'),
    key_survey: visibleOnSurveyPage(visibility) ? seal(keys.ks, fk, 'file-key') : null,
    key_results: visibleOnResults(visibility) ? seal(keys.kr, fk, 'file-key') : null,
  };
}

export function fileDto(f: OpenFile): FileDto {
  return {
    uuid: f.row.uuid,
    filename: f.filename,
    mime: f.mime,
    size: f.row.size,
    visibility: f.row.visibility,
    projectId: f.row.project_id,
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
  data_enc: string;
  locked: number;
  source: 'student' | 'admin';
  created_at: number;
  updated_at: number;
}

export interface SubmissionData {
  name: string;
  comment: string | null;
  ranking: number[];
}

/** Seal a submission to the survey's public key: anyone may write, only the admin can read. */
export function sealSubmission(publicKey: string, d: SubmissionData): string {
  return sealTo(publicKey, JSON.stringify({ v: 1, name: d.name, comment: d.comment, ranking: d.ranking }), 'submission');
}

export function listSubmissions(db: DB, surveyId: number, opener: SealOpener): SubmissionDto[] {
  const rows = db
    .prepare(
      `SELECT id, data_enc, locked, source, created_at, updated_at FROM submissions WHERE survey_id = ? ORDER BY created_at, id`,
    )
    .all(surveyId) as SubmissionRow[];
  return rows.map((r) => {
    const d = JSON.parse(opener.open(r.data_enc, 'submission').toString('utf8')) as SubmissionData;
    return {
      id: r.id,
      name: d.name,
      ranking: d.ranking,
      comment: d.comment,
      locked: r.locked === 1,
      source: r.source,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

export function rankingsBySubmission(subs: SubmissionDto[]): Map<number, number[]> {
  return new Map(subs.map((s) => [s.id, s.ranking]));
}

// --- Admin view: decrypted data of one survey, loaded lazily once per request -------------------

export class AdminView {
  private subs: SubmissionDto[] | null = null;
  private opener: SealOpener | null = null;
  constructor(
    readonly db: DB,
    public survey: SurveyRow,
    readonly keys: AdminKeys,
  ) {}

  get access(): FileAccess {
    return { tier: 'admin', ka: this.keys.ka };
  }
  content() {
    return readContent(this.survey, this.keys.ks);
  }
  secrets() {
    return readSecrets(this.survey, this.keys.ka);
  }
  submissions(): SubmissionDto[] {
    if (!this.subs) {
      this.opener ??= submissionOpener(this.survey, this.keys.ka);
      this.subs = listSubmissions(this.db, this.survey.id, this.opener);
    }
    return this.subs;
  }
  /** Call after writes, so later reads in the same request see them. */
  refresh(): this {
    this.subs = null;
    const s = getSurveyById(this.db, this.survey.id);
    if (s) this.survey = s;
    return this;
  }
  projects(activeOnly = false): ProjectRow[] {
    return listProjects(this.db, this.survey.id, this.keys.ks, activeOnly);
  }
  files(): OpenFile[] {
    return listFiles(this.db, this.survey.id, this.access);
  }
}

// --- Instance & allocations -------------------------------------------------------------------

export function buildSurveyInstance(
  db: DB,
  surveyId: number,
  seed: string,
  subs: SubmissionDto[],
): { built: BuiltInstance; hash: string } {
  const projects = listProjectMeta(db, surveyId, true);
  const built = buildInstance({
    students: subs.map((s) => ({ submissionId: s.id, ranking: s.ranking })),
    projects: projects.map((p) => ({ projectId: p.id, capacity: p.capacity })),
    seed,
  });
  return { built, hash: sha256Hex(instanceHashMaterial(built)) };
}

/** Current instance hash for a seed, or null if no instance can be built (e.g. no students). */
export function currentInstanceHash(db: DB, surveyId: number, seed: string, subs: SubmissionDto[]): string | null {
  try {
    return buildSurveyInstance(db, surveyId, seed, subs).hash;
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
  label_enc: string | null;
  created_at: number;
}

export function sealAllocationLabel(ka: Buffer, label: string | null | undefined): string | null {
  return label ? seal(ka, label, 'allocation-label') : null;
}
export function sealRawResult(ka: Buffer, raw: string | null): string | null {
  return raw === null ? null : seal(ka, raw, 'allocation-raw');
}

export function listAllocations(view: AdminView): AllocationDto[] {
  const { db, survey } = view;
  const subs = view.submissions();
  const rows = db
    .prepare(
      `SELECT id, parent_id, algorithm, source, instance_hash, seed, stats, label_enc, created_at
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
    if (!hashCache.has(r.seed)) hashCache.set(r.seed, currentInstanceHash(db, survey.id, r.seed, subs));
    return {
      id: r.id,
      parentId: r.parent_id,
      algorithm: r.algorithm,
      source: r.source,
      label: r.label_enc ? open(view.keys.ka, r.label_enc, 'allocation-label').toString('utf8') : null,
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

export function isPublishedStale(view: AdminView): boolean {
  const { db, survey } = view;
  if (survey.published_allocation_id === null) return false;
  const a = db
    .prepare('SELECT instance_hash, seed FROM allocations WHERE id = ?')
    .get(survey.published_allocation_id) as { instance_hash: string; seed: string } | undefined;
  if (!a) return true;
  return currentInstanceHash(db, survey.id, a.seed, view.submissions()) !== a.instance_hash;
}

// --- DTO --------------------------------------------------------------------------------------

export function adminSurveyDto(view: AdminView, now: number): AdminSurveyDto {
  const { db } = view;
  const s = view.survey;
  const files = view.files();
  const subs = view.submissions();
  const content = view.content();
  const secrets = view.secrets();
  return {
    slug: s.slug,
    title: content.title,
    descriptionMd: content.descriptionMd,
    status: s.status,
    effectiveState: effectiveState(s, now),
    rev: s.rev,
    minRank: s.min_rank,
    maxRank: s.max_rank,
    commentEnabled: s.comment_enabled === 1,
    closesAt: s.closes_at,
    expiresAt: s.expires_at,
    timezone: s.timezone,
    accessCode: secrets.accessCode,
    resultsMode: s.results_mode,
    resultsCode: secrets.resultsCode,
    studentLinkKey: secrets.studentLinkKey,
    resultsLinkKey: secrets.resultsLinkKey,
    legacyLinks: { student: s.student_wrap_legacy !== null, results: s.results_wrap_legacy !== null },
    keysFromUpgrade: secrets.freshKeys !== true,
    publishedAllocationId: s.published_allocation_id,
    publishedAt: s.published_at,
    publishedStale: isPublishedStale(view),
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    projects: view.projects().map((p) => projectDto(db, p, subs)),
    files: files.map(fileDto),
    counts: { submissions: subs.length, files: files.length, fileBytes: files.reduce((a, f) => a + f.row.size, 0) },
    demo: isDemoSlug(db, s.slug),
  };
}
