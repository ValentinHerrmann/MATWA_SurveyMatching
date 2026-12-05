import { unzipSync } from 'fflate';
import { stripFileLinks } from './markdownImages';
import {
  CsvImportError,
  MAX_CAPACITY,
  deriveTitle,
  guessKindByName,
  checkManifest,
  MAX_PROJECTS,
  parseOptionsCsv,
  type FileVisibility,
  type ImportManifest,
  type PublicConfigDto,
} from '@matwa/shared';
import { api, ApiError, uploadFile } from './api';
import type { MessageKey } from './i18n/index.svelte';

/**
 * Turns a ZIP (Moodle folder download, Artemis submission export, or any ZIP with a manifest),
 * a `survey.json` or an `options.csv` into an editable import plan. Everything runs in the browser;
 * the plan is then applied through the regular API, so the server checks every option and file.
 */

export interface Msg {
  key: MessageKey;
  params?: Record<string, string | number>;
}
export interface ImportFile {
  /** Path inside the ZIP (after unwrapping a single top-level folder). */
  path: string;
  name: string;
  data: Uint8Array;
  include: boolean;
  /** Overrides the plan-wide visibility (from `surveyFiles[].visibility` in survey.json). */
  visibility?: FileVisibility;
}
export interface ImportOption {
  title: string;
  descriptionMd: string;
  capacity: number;
  include: boolean;
  files: ImportFile[];
}
export type ImportSource = 'folders' | 'flat' | 'manifest' | 'csv';
export interface ImportPlan {
  source: ImportSource;
  /** Suggested survey title (Moodle wrapper folder or manifest). */
  surveyTitle?: string;
  survey?: NonNullable<ImportManifest['survey']>;
  visibility: FileVisibility;
  options: ImportOption[];
  surveyFiles: ImportFile[];
  warnings: Msg[];
}

export class ImportError extends Error {
  constructor(public readonly msg: Msg) {
    super(msg.key);
  }
}

const MANIFEST_JSON = ['survey.json', 'manifest.json'];
const MANIFEST_CSV = ['options.csv', 'projects.csv', 'optionen.csv', 'projekte.csv'];
const DESCRIPTION_FILES = ['description.md', 'beschreibung.md', 'readme.md'];
const JUNK_NAMES = new Set(['thumbs.db', 'desktop.ini']);

const baseName = (p: string) => p.split('/').pop() ?? p;

/** Skip OS junk: `__MACOSX/`, dotfiles, Thumbs.db, desktop.ini. */
export function isJunk(path: string): boolean {
  const parts = path.split('/').filter(Boolean);
  if (parts.some((p) => p === '__MACOSX' || p.startsWith('.'))) return true;
  return JUNK_NAMES.has((parts[parts.length - 1] ?? '').toLowerCase());
}

/**
 * fflate decodes names without the UTF-8 flag as latin1. Many tools (macOS, Moodle) still write
 * UTF-8 without the flag, so re-decode when the bytes form valid UTF-8.
 */
export function fixName(name: string): string {
  if (!/[\u0080-ÿ]/.test(name) || /[^\u0000-ÿ]/.test(name)) return name;
  const bytes = Uint8Array.from(name, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return name;
  }
}

/**
 * Decodes text files: UTF-8 when valid, otherwise Windows-1252 (what German Excel writes for
 * "CSV (semicolon-separated)").
 */
export function decodeText(data: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    text = new TextDecoder('windows-1252').decode(data);
  }
  return text.replace(/^\uFEFF/, '');
}

function makeFile(path: string, data: Uint8Array): ImportFile {
  return { path, name: baseName(path), data, include: true };
}

/** Unzips and normalises paths; returns the files and the name of an unwrapped top-level folder. */
export function readZip(bytes: Uint8Array): { files: Map<string, Uint8Array>; root?: string } {
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(bytes, { filter: (f) => !f.name.endsWith('/') && !isJunk(fixName(f.name)) });
  } catch {
    throw new ImportError({ key: 'import.err.badZip' });
  }
  let entries = Object.entries(raw).map(([n, d]) => [fixName(n).replace(/\\/g, '/').replace(/^\/+/, ''), d] as const);
  // Unwrap a single top-level folder (Moodle puts everything into "<Folder name>/"), but only if it
  // is a wrapper: with no subfolders or manifest inside, that folder is itself the only project.
  let root: string | undefined;
  const tops = new Set(entries.map(([p]) => p.split('/')[0]));
  if (tops.size === 1 && entries.every(([p]) => p.includes('/'))) {
    const top = [...tops][0]!;
    const inner = entries.map(([p, d]) => [p.slice(top.length + 1), d] as const);
    const manifest = [...MANIFEST_JSON, ...MANIFEST_CSV];
    if (inner.some(([p]) => p.includes('/') || manifest.includes(p.toLowerCase()))) {
      root = top;
      entries = inner;
    }
  }
  return { files: new Map(entries), root };
}

function fromManifest(
  manifest: ImportManifest,
  files: Map<string, Uint8Array>,
  source: ImportSource,
  warnings: Msg[],
): Pick<ImportPlan, 'options' | 'surveyFiles' | 'visibility' | 'survey' | 'surveyTitle'> {
  const used = new Set<string>();
  const resolve = (ref: string): ImportFile[] => {
    const clean = ref.replace(/\\/g, '/').replace(/^\.?\/+/, '');
    const exact = files.get(clean);
    if (exact) {
      used.add(clean);
      return [makeFile(clean, exact)];
    }
    // A folder reference attaches everything below it.
    const dir = clean.endsWith('/') ? clean : clean + '/';
    const below = [...files.keys()].filter((p) => p.startsWith(dir)).sort();
    if (below.length) {
      below.forEach((p) => used.add(p));
      return below.map((p) => makeFile(p, files.get(p)!));
    }
    warnings.push({ key: 'import.warn.missingFile', params: { name: ref } });
    return [];
  };
  const capacity = manifest.defaults?.capacity ?? 1;
  const options = manifest.options.map((o) => ({
    title: o.title,
    // Links to files of the survey it was exported from would be dead here.
    descriptionMd: stripFileLinks(o.descriptionMd ?? ''),
    capacity: o.capacity ?? capacity,
    include: true,
    files: (o.files ?? []).flatMap(resolve),
  }));
  const surveyFiles = manifest.surveyFiles.flatMap((f) => resolve(f.path).map((x) => (f.visibility ? { ...x, visibility: f.visibility } : x)));
  const manifestNames = new Set([...MANIFEST_JSON, ...MANIFEST_CSV]);
  const unused = [...files.keys()].filter((p) => !used.has(p) && !manifestNames.has(p.toLowerCase()));
  if (files.size && unused.length) warnings.push({ key: 'import.warn.unreferenced', params: { n: unused.length } });
  return {
    options,
    surveyFiles,
    visibility: manifest.defaults?.visibility ?? 'both',
    survey: manifest.survey?.descriptionMd ? { ...manifest.survey, descriptionMd: stripFileLinks(manifest.survey.descriptionMd) } : manifest.survey,
    surveyTitle: manifest.survey?.title || undefined,
  };
}

function toManifest(value: unknown): ImportManifest {
  const r = checkManifest(value);
  if (!r.ok) throw new ImportError({ key: 'import.err.badManifest', params: { path: r.path, message: r.message } });
  return r.manifest;
}

function parseManifestJson(text: string): ImportManifest {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImportError({ key: 'import.err.badJson' });
  }
  return toManifest(json);
}

function parseCsvManifest(text: string): ImportManifest {
  let options;
  try {
    options = parseOptionsCsv(text);
  } catch (e) {
    if (e instanceof CsvImportError) {
      throw new ImportError({ key: `import.err.csv.${e.code}` as MessageKey, params: { row: e.row ?? '' } });
    }
    throw e;
  }
  return toManifest({ options });
}

export type ZipLayout = 'folders' | 'flat';

/** Whether both layouts give a sensible result, so the user may switch between them. */
export function canSwitchLayout(files: Map<string, Uint8Array>, root?: string): boolean {
  return !!root || [...files.keys()].some((p) => p.includes('/'));
}

/**
 * Builds a plan from the files of an (already unwrapped) ZIP. Without `layout` it is detected:
 * a manifest wins, then subfolders mean one project per folder, otherwise one project per file.
 */
export function planFromZip(files: Map<string, Uint8Array>, root?: string, layout?: ZipLayout): ImportPlan {
  const warnings: Msg[] = [];
  if (!files.size) throw new ImportError({ key: 'import.err.empty' });
  const atRoot = (names: string[]) => [...files.keys()].find((p) => !p.includes('/') && names.includes(p.toLowerCase()));

  const jsonName = atRoot(MANIFEST_JSON);
  const csvName = atRoot(MANIFEST_CSV);
  if (!layout && (jsonName || csvName)) {
    const text = decodeText(files.get((jsonName ?? csvName)!)!);
    const manifest = jsonName ? parseManifestJson(text) : parseCsvManifest(text);
    const rest = new Map(files);
    rest.delete((jsonName ?? csvName)!);
    const m = fromManifest(manifest, rest, 'manifest', warnings);
    return { source: 'manifest', ...m, surveyTitle: m.surveyTitle ?? root, warnings };
  }

  let paths = [...files.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const nested = paths.some((p) => p.includes('/'));
  if (layout === 'folders' && !nested && root) {
    // The unwrapped folder becomes the single project.
    files = new Map([...files].map(([p, d]) => [`${root}/${p}`, d]));
    paths = paths.map((p) => `${root}/${p}`);
    root = undefined;
  }
  if (layout ? layout === 'folders' : nested) {
    // Moodle folder download: one subfolder per option.
    const groups = new Map<string, string[]>();
    const surveyFiles: ImportFile[] = [];
    for (const p of paths) {
      const slash = p.indexOf('/');
      if (slash < 0) {
        surveyFiles.push(makeFile(p, files.get(p)!));
        continue;
      }
      const dir = p.slice(0, slash);
      groups.set(dir, [...(groups.get(dir) ?? []), p]);
    }
    const options: ImportOption[] = [...groups.entries()].map(([dir, ps]) => {
      const descPath = ps.find((p) => p === `${dir}/${baseName(p)}` && DESCRIPTION_FILES.includes(baseName(p).toLowerCase()));
      return {
        title: dir.replace(/_/g, ' ').trim().slice(0, 200) || dir,
        descriptionMd: descPath ? stripFileLinks(decodeText(files.get(descPath)!)).slice(0, 20_000) : '',
        capacity: 1,
        include: true,
        files: ps.filter((p) => p !== descPath).map((p) => makeFile(p, files.get(p)!)),
      };
    });
    return { source: 'folders', surveyTitle: root, visibility: 'both', options, surveyFiles, warnings };
  }

  // Flat ZIP (Artemis): one option per file.
  const names = paths.map(baseName);
  const options: ImportOption[] = paths.map((p) => ({
    title: deriveTitle(baseName(p), names),
    descriptionMd: '',
    capacity: 1,
    include: true,
    files: [makeFile(p, files.get(p)!)],
  }));
  const seen = new Map<string, number>();
  for (const o of options) seen.set(o.title, (seen.get(o.title) ?? 0) + 1);
  const dupes = [...seen.values()].filter((n) => n > 1).length;
  if (dupes) warnings.push({ key: 'import.warn.duplicateTitles', params: { n: dupes } });
  return { source: 'flat', surveyTitle: root, visibility: 'both', options, surveyFiles: [], warnings };
}

export interface ImportRead {
  plan: ImportPlan;
  /** The unzipped files, to re-plan with another layout. */
  zip?: { files: Map<string, Uint8Array>; root?: string };
}

/** Reads a `.zip`, `.json` or `.csv` file into a plan. Throws `ImportError`. */
export async function readImport(file: File): Promise<ImportRead> {
  const lower = file.name.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (lower.endsWith('.json') || lower.endsWith('.csv')) {
    const text = decodeText(bytes);
    const manifest = lower.endsWith('.json') ? parseManifestJson(text) : parseCsvManifest(text);
    const warnings: Msg[] = [];
    const m = fromManifest(manifest, new Map(), lower.endsWith('.json') ? 'manifest' : 'csv', warnings);
    if (!m.options.length) throw new ImportError({ key: 'import.err.empty' });
    return { plan: { source: lower.endsWith('.json') ? 'manifest' : 'csv', ...m, warnings } };
  }
  if (!lower.endsWith('.zip') && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new ImportError({ key: 'import.err.unsupported' });
  const zip = readZip(bytes);
  return { plan: planFromZip(zip.files, zip.root), zip };
}

// ---------------------------------------------------------------------------------------------
// Validation against server limits
// ---------------------------------------------------------------------------------------------

export interface Existing {
  projects: number;
  files: number;
  bytes: number;
}

export const includedOptions = (plan: ImportPlan) => plan.options.filter((o) => o.include && o.title.trim());
export const includedFiles = (plan: ImportPlan) => [
  ...includedOptions(plan).flatMap((o) => o.files.filter((f) => f.include)),
  ...plan.surveyFiles.filter((f) => f.include),
];

export function validatePlan(plan: ImportPlan, limits: PublicConfigDto['limits'], existing: Existing = { projects: 0, files: 0, bytes: 0 }) {
  const errors: Msg[] = [];
  const warnings: Msg[] = [...plan.warnings];
  const opts = includedOptions(plan);
  const files = includedFiles(plan);
  const maxProjects = Math.min(limits.maxProjects, MAX_PROJECTS);
  if (!opts.length) errors.push({ key: 'import.err.noOptions' });
  for (const o of opts) {
    const c = Number(o.capacity);
    if (!Number.isInteger(c) || c < 1 || c > MAX_CAPACITY) errors.push({ key: 'import.err.badCapacity', params: { title: o.title.trim(), max: MAX_CAPACITY } });
  }
  if (existing.projects + opts.length > maxProjects) {
    errors.push({ key: 'import.err.tooManyOptions', params: { n: existing.projects + opts.length, max: maxProjects } });
  }
  if (existing.files + files.length > limits.maxFilesPerSurvey) {
    errors.push({ key: 'import.err.tooManyFiles', params: { n: existing.files + files.length, max: limits.maxFilesPerSurvey } });
  }
  const tooBig = files.filter((f) => f.data.byteLength > limits.fileMaxBytes);
  for (const f of tooBig) errors.push({ key: 'import.err.fileTooLarge', params: { name: f.name } });
  const total = existing.bytes + files.reduce((s, f) => s + f.data.byteLength, 0);
  if (total > limits.surveyMaxBytes) errors.push({ key: 'import.err.totalTooLarge' });
  else if (total > limits.surveyWarnBytes) warnings.push({ key: 'import.warn.totalLarge' });
  const unusual = files.filter((f) => guessKindByName(f.name) === 'other').length;
  if (unusual) warnings.push({ key: 'import.warn.unusualTypes', params: { n: unusual } });
  return { errors, warnings, options: opts.length, files: files.length, bytes: total - existing.bytes };
}

// ---------------------------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------------------------

const MIME: Record<string, string> = { pdf: 'application/pdf', md: 'text/markdown', markdown: 'text/markdown' };
export function toFile(f: ImportFile): File {
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  return new File([f.data as BlobPart], f.name, { type: MIME[ext] ?? '' });
}

export interface UploadJob {
  file: ImportFile;
  projectId: number | null;
}
/** Jobs for the included files; `projectIds[i]` belongs to the i-th included option. */
export function uploadJobs(plan: ImportPlan, projectIds: number[]): UploadJob[] {
  const opts = includedOptions(plan);
  return [
    ...opts.flatMap((o, i) => o.files.filter((f) => f.include).map((file) => ({ file, projectId: projectIds[i] ?? null }))),
    ...plan.surveyFiles.filter((f) => f.include).map((file) => ({ file, projectId: null })),
  ];
}

// ---------------------------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------------------------

export const TEMPLATE_JSON = JSON.stringify(
  {
    version: 1,
    survey: {
      title: 'Seminar topics WS 2026/27',
      descriptionMd: 'Please rank the topics.',
      minRank: 1,
      maxRank: 3,
      commentEnabled: true,
      closesAt: '2027-01-31T23:59',
      expiryDate: '2027-06-30',
      timezone: 'Europe/Berlin',
      resultsMode: 'code',
    },
    defaults: { capacity: 2, visibility: 'both' },
    options: [
      { title: 'Topic A', descriptionMd: 'Short **Markdown** description.', capacity: 3, files: ['Topic A/brief.pdf'] },
      { title: 'Topic B', files: ['Topic B/'] },
    ],
    surveyFiles: [{ path: 'overview.pdf', visibility: 'survey_page' }],
  },
  null,
  2,
);

export const TEMPLATE_CSV = [
  'title;description;capacity;files',
  'Topic A;"Short **Markdown** description.";3;Topic A/brief.pdf',
  'Topic B;;2;Topic B/slides.pdf|Topic B/notes.md',
].join('\r\n');

/** Uploads the included files one after another; returns the failed ones with their error code. */
export async function uploadPlanFiles(
  slug: string,
  plan: ImportPlan,
  projectIds: number[],
  onProgress: (done: number, total: number) => void,
): Promise<{ name: string; code: string }[]> {
  const jobs = uploadJobs(plan, projectIds);
  const failed: { name: string; code: string }[] = [];
  onProgress(0, jobs.length);
  for (const [i, job] of jobs.entries()) {
    try {
      await uploadFile(slug, toFile(job.file), { visibility: job.file.visibility ?? plan.visibility, projectId: job.projectId }, () => {});
    } catch (e) {
      failed.push({ name: job.file.path, code: e instanceof ApiError ? e.code : 'INTERNAL' });
    }
    onProgress(i + 1, jobs.length);
  }
  return failed;
}

export interface ImportResult {
  /** Number of projects created, in plan order. */
  created: number;
  total: number;
  /** The project whose creation failed; later projects (and survey files) were not imported. */
  stopped?: { title: string; code: string };
  failed: { name: string; code: string }[];
}

/**
 * Imports into an existing survey: each project is created and its files are uploaded right away,
 * so a failure leaves every created project complete. Survey-level files come last.
 */
export async function importIntoSurvey(slug: string, plan: ImportPlan, onProgress: (m: Msg) => void): Promise<ImportResult> {
  const opts = includedOptions(plan);
  const totalFiles = includedFiles(plan).length;
  const failed: ImportResult['failed'] = [];
  let uploaded = 0;
  const upload = async (files: ImportFile[], projectId: number | null) => {
    for (const f of files.filter((x) => x.include)) {
      onProgress({ key: 'import.uploading', params: { done: uploaded, total: totalFiles } });
      try {
        await uploadFile(slug, toFile(f), { visibility: f.visibility ?? plan.visibility, projectId }, () => {});
      } catch (e) {
        failed.push({ name: f.path, code: e instanceof ApiError ? e.code : 'INTERNAL' });
      }
      uploaded++;
    }
  };
  let created = 0;
  for (const o of opts) {
    onProgress({ key: 'import.creating', params: { done: created, total: opts.length } });
    let id: number;
    try {
      id = (
        await api.post<{ id: number }>(`/api/admin/${slug}/projects`, {
          title: o.title.trim(),
          descriptionMd: o.descriptionMd,
          capacity: Number(o.capacity),
        })
      ).id;
    } catch (e) {
      return { created, total: opts.length, stopped: { title: o.title.trim(), code: e instanceof ApiError ? e.code : 'INTERNAL' }, failed };
    }
    created++;
    await upload(o.files, id);
  }
  await upload(plan.surveyFiles, null);
  return { created, total: opts.length, failed };
}
