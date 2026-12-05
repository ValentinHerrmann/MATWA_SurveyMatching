import { z } from 'zod';
import { isValidName } from './normalize';

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

export const MAX_PROJECTS = 200;
export const MAX_TITLE = 200;
export const MAX_MARKDOWN = 20_000;
export const MAX_COMMENT = 2_000;
export const MAX_CAPACITY = 1000;
export const MAX_EXPIRY_DAYS = 365;
export const CODE_MIN = 6;
export const CODE_MAX = 64;
export const DAY_MS = 86_400_000;

export const SURVEY_STATUSES = ['draft', 'open', 'closed', 'published'] as const;
export type SurveyStatus = (typeof SURVEY_STATUSES)[number];
export const EFFECTIVE_STATES = ['draft', 'open', 'deadline_passed', 'closed', 'published'] as const;
export type EffectiveState = (typeof EFFECTIVE_STATES)[number];
export const RESULTS_MODES = ['private', 'public', 'code'] as const;
export type ResultsMode = (typeof RESULTS_MODES)[number];
export const FILE_VISIBILITIES = ['survey_page', 'results', 'both'] as const;
export type FileVisibility = (typeof FILE_VISIBILITIES)[number];
export const ALLOCATION_SOURCES = ['matws', 'paste', 'manual'] as const;
export type AllocationSource = (typeof ALLOCATION_SOURCES)[number];

/** Stable error codes. The web app maps them to translated messages. */
export const ERROR_CODES = [
  'BAD_REQUEST',
  'VALIDATION',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'GONE',
  'RATE_LIMITED',
  'LOCKED',
  'CONFLICT',
  'STALE_REVISION',
  'STALE_INSTANCE',
  'INVALID_TRANSITION',
  'NAME_TAKEN',
  'CLOSED',
  'PROJECT_REFERENCED',
  'ALLOCATION_PUBLISHED',
  'CAPACITY_EXCEEDED',
  'QUOTA_EXCEEDED',
  'PAYLOAD_TOO_LARGE',
  'LENGTH_REQUIRED',
  'CREATION_KEY_INVALID',
  'TURNSTILE_FAILED',
  'BAD_ORIGIN',
  'INSTANCE_ERROR',
  'DEMO_READONLY',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiErrorBody {
  error: { code: ErrorCode; message: string; details?: unknown };
}

// ---------------------------------------------------------------------------------------------
// Primitive schemas
// ---------------------------------------------------------------------------------------------

const title = z.string().trim().min(1).max(MAX_TITLE);
const markdown = z.string().max(MAX_MARKDOWN);
const capacity = z.number().int().min(1).max(MAX_CAPACITY);
const code = z.string().trim().min(CODE_MIN).max(CODE_MAX);
const epochMs = z.number().int().min(0).max(8_640_000_000_000_000);
const id = z.number().int().positive();

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const timezone = z.string().min(1).max(64).refine(isValidTimezone, 'Invalid IANA timezone');

export const nameSchema = z.string().max(400).refine(isValidName, 'Invalid name');
const ranking = z
  .array(id)
  .min(1)
  .max(MAX_PROJECTS)
  .refine((r) => new Set(r).size === r.length, 'Duplicate project in ranking');
const comment = z.string().max(MAX_COMMENT).nullable().optional();

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

export const projectInputSchema = z.object({
  title,
  descriptionMd: markdown.default(''),
  capacity,
});
export type ProjectInput = z.infer<typeof projectInputSchema>;

const surveyCore = {
  title,
  descriptionMd: markdown.default(''),
  minRank: z.number().int().min(1).max(MAX_PROJECTS),
  maxRank: z.number().int().min(1).max(MAX_PROJECTS),
  commentEnabled: z.boolean(),
  closesAt: epochMs.nullable(),
  expiresAt: epochMs,
  timezone,
  accessCode: code,
  resultsMode: z.enum(RESULTS_MODES),
  resultsCode: code.nullable(),
};

export const createSurveySchema = z
  .object({
    creationKey: z.string().max(256).default(''),
    turnstileToken: z.string().max(2048).default(''),
    ...surveyCore,
    projects: z.array(projectInputSchema).max(MAX_PROJECTS).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.minRank > v.maxRank) ctx.addIssue({ code: 'custom', path: ['minRank'], message: 'minRank > maxRank' });
    if (v.resultsMode === 'code' && !v.resultsCode)
      ctx.addIssue({ code: 'custom', path: ['resultsCode'], message: 'resultsCode required' });
    if (v.closesAt !== null && v.closesAt > v.expiresAt)
      ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: 'expiresAt before closesAt' });
  });
export type CreateSurveyInput = z.infer<typeof createSurveySchema>;

export const patchSurveySchema = z
  .object({
    rev: z.number().int().min(0),
    title: surveyCore.title.optional(),
    descriptionMd: markdown.optional(),
    minRank: surveyCore.minRank.optional(),
    maxRank: surveyCore.maxRank.optional(),
    commentEnabled: z.boolean().optional(),
    closesAt: epochMs.nullable().optional(),
    expiresAt: epochMs.optional(),
    timezone: timezone.optional(),
    accessCode: code.optional(),
    resultsMode: z.enum(RESULTS_MODES).optional(),
    resultsCode: code.nullable().optional(),
  })
  .strict();
export type PatchSurveyInput = z.infer<typeof patchSurveySchema>;

export const transitionSchema = z.object({ to: z.enum(['open', 'closed']) });
export const deleteSurveySchema = z.object({ confirmSlug: z.string().max(64) });
export const adminLoginSchema = z.object({ token: z.string().min(10).max(200), pin: z.string().min(4).max(32) });
export const codeSchema = z.object({ code: z.string().max(CODE_MAX + 10) });
/** Results unlock: the code is only needed in "code" mode; "public" results need just the link key header. */
export const resultsUnlockSchema = z.object({ code: z.string().max(CODE_MAX + 10).optional() });
export const linkRotateSchema = z.object({ target: z.enum(['student', 'results']) });

export const patchProjectSchema = z
  .object({
    title: title.optional(),
    descriptionMd: markdown.optional(),
    capacity: capacity.optional(),
    withdrawn: z.boolean().optional(),
  })
  .strict();
export const projectOrderSchema = z.object({ ids: z.array(id).max(MAX_PROJECTS * 5) });

export const studentSubmissionSchema = z.object({
  name: nameSchema,
  ranking,
  comment,
});
export type StudentSubmissionInput = z.infer<typeof studentSubmissionSchema>;

export const adminSubmissionCreateSchema = z.object({
  name: nameSchema,
  ranking,
  comment,
});
/** Bulk import of submissions (e.g. from a CSV); `onConflict` decides what happens to names that already exist. */
export const MAX_BULK_SUBMISSIONS = 5000;
export const adminSubmissionBulkSchema = z.object({
  items: z
    .array(z.object({ name: nameSchema, ranking, comment }))
    .min(1)
    .max(MAX_BULK_SUBMISSIONS),
  onConflict: z.enum(['skip', 'overwrite']).default('skip'),
});
export type AdminSubmissionBulkInput = z.infer<typeof adminSubmissionBulkSchema>;
export interface BulkSubmissionResultDto {
  created: number;
  updated: number;
  /** 0-based index into `items` with the reason the item was not written. */
  skipped: { index: number; code: 'NAME_TAKEN' | 'DUPLICATE' }[];
}
export const adminSubmissionPatchSchema = z
  .object({
    name: nameSchema.optional(),
    ranking: ranking.optional(),
    comment,
    locked: z.boolean().optional(),
  })
  .strict();

export const instanceRequestSchema = z.object({ seed: z.string().min(1).max(64).optional() });

export const assignmentSchema = z.object({ submissionId: id, projectId: id.nullable() });
export const createAllocationSchema = z.object({
  instanceHash: z.string().regex(/^[0-9a-f]{64}$/),
  seed: z.string().min(1).max(64),
  algorithm: z.string().min(1).max(200),
  source: z.enum(ALLOCATION_SOURCES),
  parentId: id.nullable().optional(),
  label: z.string().max(200).nullable().optional(),
  matwaStats: z.record(z.string().max(200), z.string().max(2000)).optional(),
  rawResult: z.unknown().optional(),
  assignments: z.array(assignmentSchema).max(10_000),
});
export type CreateAllocationInput = z.infer<typeof createAllocationSchema>;

export const publishSchema = z.object({ allocationId: id });

export const patchFileSchema = z
  .object({
    filename: z.string().trim().min(1).max(255).optional(),
    visibility: z.enum(FILE_VISIBILITIES).optional(),
    projectId: id.nullable().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------------------------
// Persisted JSON documents (versioned envelopes). Readers accept only the current version.
// ---------------------------------------------------------------------------------------------

export const allocationStatsV1 = z.object({
  v: z.literal(1),
  profile: z.array(z.number().int().min(0)),
  matched: z.number().int().min(0),
  unmatched: z.number().int().min(0),
  unranked: z.number().int().min(0),
  averageRank: z.number().nullable(),
  matwa: z.record(z.string(), z.string()).default({}),
});
export type AllocationStats = z.infer<typeof allocationStatsV1>;

export const snapshotFileV1 = z.object({
  uuid: z.string(),
  filename: z.string(),
  mime: z.string(),
  size: z.number().int().min(0),
});
export const publishedSnapshotV1 = z.object({
  v: z.literal(1),
  title: z.string(),
  descriptionMd: z.string(),
  publishedAt: z.number().int(),
  allocationId: z.number().int(),
  projects: z.array(
    z.object({
      projectId: z.number().int(),
      title: z.string(),
      descriptionMd: z.string(),
      capacity: z.number().int(),
      students: z.array(z.string()),
      files: z.array(snapshotFileV1),
    }),
  ),
  unmatched: z.array(z.string()),
  files: z.array(snapshotFileV1),
});
export type PublishedSnapshot = z.infer<typeof publishedSnapshotV1>;

export const rawResultV1 = z.object({ v: z.literal(1), data: z.unknown() });

// ---------------------------------------------------------------------------------------------
// DTOs returned by the API
// ---------------------------------------------------------------------------------------------

export interface FileDto {
  uuid: string;
  filename: string;
  mime: string;
  size: number;
  visibility: FileVisibility;
  projectId: number | null;
  kind: FileKind;
}

export type FileKind = 'pdf' | 'markdown' | 'other';

export interface ProjectDto {
  id: number;
  position: number;
  title: string;
  descriptionMd: string;
  capacity: number;
  withdrawn: boolean;
  referenced?: boolean;
}

export interface AdminSurveyDto {
  slug: string;
  title: string;
  descriptionMd: string;
  status: SurveyStatus;
  effectiveState: EffectiveState;
  rev: number;
  minRank: number;
  maxRank: number;
  commentEnabled: boolean;
  closesAt: number | null;
  expiresAt: number;
  timezone: string;
  accessCode: string;
  resultsMode: ResultsMode;
  resultsCode: string | null;
  /** Secret part of the student link (`/s/<slug>#k=<key>`). Never sent to the server in the URL. */
  studentLinkKey: string;
  /** Secret part of the results link (`/r/<slug>#k=<key>`). */
  resultsLinkKey: string;
  /** Links issued before encryption (without `#k=`) still work for this survey. */
  legacyLinks: { student: boolean; results: boolean };
  /**
   * The survey existed before encryption at rest and still uses the keys made during the upgrade. Anyone with a database
   * copy from before the upgrade can derive them; re-encrypting the survey (new keys and links) ends that.
   */
  keysFromUpgrade: boolean;
  publishedAllocationId: number | null;
  publishedAt: number | null;
  publishedStale: boolean;
  createdAt: number;
  updatedAt: number;
  projects: ProjectDto[];
  files: FileDto[];
  counts: { submissions: number; files: number; fileBytes: number };
  /** The built-in demo survey: everything can be viewed, nothing can be changed. */
  demo: boolean;
}

export interface SubmissionDto {
  id: number;
  name: string;
  ranking: number[];
  comment: string | null;
  locked: boolean;
  source: 'student' | 'admin';
  createdAt: number;
  updatedAt: number;
}

export interface AllocationDto {
  id: number;
  parentId: number | null;
  algorithm: string;
  source: AllocationSource;
  label: string | null;
  seed: string;
  instanceHash: string;
  stats: AllocationStats;
  assignments: { submissionId: number; projectId: number | null }[];
  createdAt: number;
  stale: boolean;
  published: boolean;
}

export interface InstanceDto {
  text: string;
  instanceHash: string;
  seed: string;
  studentMap: Record<number, number>;
  projectMap: Record<number, number>;
  excluded: { submissionId: number; reason: string }[];
  warnings: unknown[];
  totalCapacity: number;
}

export interface PublicConfigDto {
  turnstileSiteKey: string | null;
  creationKeyRequired: boolean;
  matwsUrl: string;
  limits: {
    fileWarnBytes: number;
    fileMaxBytes: number;
    surveyWarnBytes: number;
    surveyMaxBytes: number;
    maxExpiryDays: number;
    maxProjects: number;
    maxFilesPerSurvey: number;
  };
  version: string;
  /** The server offers a read-only demo survey (`/demo`). */
  demo: boolean;
}

/** Credentials of the read-only demo survey (public on purpose: the server refuses every change to it). */
export interface DemoInfoDto {
  slug: string;
  adminToken: string;
  pin: string;
  studentLinkKey: string;
  accessCode: string;
  lang: 'de' | 'en';
}

/**
 * ok: the link carries the right key. legacy: an old link without key, still accepted for this survey.
 * invalid: the key is missing or wrong; the survey cannot be unlocked with this link.
 */
export type LinkStatus = 'ok' | 'legacy' | 'invalid';

export interface StudentSurveyInfoDto {
  /** Null unless the link key (or a session) allows decrypting it. */
  title: string | null;
  linkStatus: LinkStatus;
  effectiveState: EffectiveState;
  closesAt: number | null;
  timezone: string;
  resultsAvailable: boolean;
  /** Key for the results link, when results are available and the student link carries its key. */
  resultsLinkKey: string | null;
  /** Set for the read-only demo survey: its access code, so visitors can try the student view. */
  demo: { accessCode: string } | null;
}

export interface ResultsInfoDto {
  title: string | null;
  linkStatus: LinkStatus;
  published: boolean;
  needsCode: boolean;
  unlocked: boolean;
}

export interface CreatedSurveyDto {
  slug: string;
  adminToken: string;
  pin: string;
  studentLinkKey: string;
  resultsLinkKey: string;
}

export interface StudentSurveyDto {
  title: string;
  descriptionMd: string;
  effectiveState: EffectiveState;
  closesAt: number | null;
  timezone: string;
  minRank: number;
  maxRank: number;
  commentEnabled: boolean;
  projects: { id: number; title: string; descriptionMd: string; capacity: number; files: FileDto[] }[];
  files: FileDto[];
  /** The read-only demo survey: answers are not saved. */
  demo: boolean;
}

export interface SubmissionReceiptDto {
  name: string;
  ranking: { id: number; title: string }[];
  comment: string | null;
  submittedAt: number;
}

/**
 * File kinds that are rendered inline; all others are download-only and flagged as unusual.
 * `mime` is the server-detected type: PDFs are only `application/pdf` after a magic-byte check.
 */
export function fileKind(filename: string, mime: string): FileKind {
  const lower = filename.toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  return 'other';
}

/** Client-side guess (by extension only) used to warn before uploading. */
export function guessKindByName(filename: string): FileKind {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  return 'other';
}
