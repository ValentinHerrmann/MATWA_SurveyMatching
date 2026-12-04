import { z } from 'zod';
import { FILE_VISIBILITIES, MAX_CAPACITY, MAX_MARKDOWN, MAX_PROJECTS, MAX_TITLE, RESULTS_MODES } from './schemas';

// ---------------------------------------------------------------------------------------------
// Import manifest (survey.json) and options.csv. Parsed in the browser; the import itself goes
// through the regular API, so these schemas only pre-fill the UI and are never trusted server-side.
// Access and results codes are deliberately not part of the manifest (no secrets in shared files).
// ---------------------------------------------------------------------------------------------

const MAX_PATH = 1024;
const MAX_FILES_PER_OPTION = 100;

export const importManifestSchema = z.object({
  version: z.literal(1).default(1),
  survey: z
    .object({
      title: z.string().trim().max(MAX_TITLE).optional(),
      descriptionMd: z.string().max(MAX_MARKDOWN).optional(),
      minRank: z.number().int().min(1).max(MAX_PROJECTS).optional(),
      maxRank: z.number().int().min(1).max(MAX_PROJECTS).optional(),
      commentEnabled: z.boolean().optional(),
      /** Local date-time in `timezone`, e.g. "2027-01-31T23:59". */
      closesAt: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Expected YYYY-MM-DDTHH:MM')
        .optional(),
      /** Date in `timezone`, e.g. "2027-06-30". */
      expiryDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
        .optional(),
      timezone: z.string().min(1).max(64).optional(),
      resultsMode: z.enum(RESULTS_MODES).optional(),
    })
    .strict()
    .optional(),
  defaults: z
    .object({
      capacity: z.number().int().min(1).max(MAX_CAPACITY).optional(),
      visibility: z.enum(FILE_VISIBILITIES).optional(),
    })
    .strict()
    .optional(),
  options: z
    .array(
      z
        .object({
          title: z.string().trim().min(1).max(MAX_TITLE),
          descriptionMd: z.string().max(MAX_MARKDOWN).optional(),
          capacity: z.number().int().min(1).max(MAX_CAPACITY).optional(),
          files: z.array(z.string().min(1).max(MAX_PATH)).max(MAX_FILES_PER_OPTION).optional(),
        })
        .strict(),
    )
    .max(MAX_PROJECTS)
    .default([]),
  surveyFiles: z
    .array(
      z
        .object({
          path: z.string().min(1).max(MAX_PATH),
          visibility: z.enum(FILE_VISIBILITIES).optional(),
        })
        .strict(),
    )
    .max(MAX_FILES_PER_OPTION)
    .default([]),
});
export type ImportManifest = z.infer<typeof importManifestSchema>;
export type ImportManifestOption = ImportManifest['options'][number];

export type ManifestCheck = { ok: true; manifest: ImportManifest } | { ok: false; path: string; message: string };

/** Validates a parsed manifest; on failure returns the first issue in a displayable form. */
export function checkManifest(value: unknown): ManifestCheck {
  const r = importManifestSchema.safeParse(value);
  if (r.success) return { ok: true, manifest: r.data };
  const issue = r.error.issues[0]!;
  return { ok: false, path: issue.path.join('.') || '–', message: issue.message };
}

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

export class CsvImportError extends Error {
  constructor(
    public readonly code: 'EMPTY' | 'NO_TITLE_COLUMN' | 'BAD_CAPACITY' | 'TOO_MANY_ROWS',
    /** 1-based line in the file. */
    public readonly row?: number,
  ) {
    super(`${code}${row !== undefined ? ` (line ${row})` : ''}`);
  }
}

export interface CsvRow {
  cells: string[];
  /** 1-based line in the source text where the row starts. */
  line: number;
}

/**
 * RFC 4180-ish CSV tokenizer: quoted fields, doubled quotes, newlines inside quotes.
 * Blank rows are dropped; every row keeps the line number it starts on.
 */
export function parseCsvRows(text: string, sep: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const isBreak = (i: number) => text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        field += ch;
        if (isBreak(i)) line++;
      }
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push({ cells: row, line: rowLine });
      row = [];
      field = '';
      line++;
      rowLine = line;
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push({ cells: row, line: rowLine });
  }
  return rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
}

/**
 * Undoes the spreadsheet formula guard our CSV/TSV exports add: a cell that starts with `=`, `+`, `-` or `@` is written
 * as `'…`. Removing it on import makes exports round-trip (e.g. a Markdown description starting with "- ").
 */
export function unguardCell(v: string): string {
  return /^'[=+\-@]/.test(v) ? v.slice(1) : v;
}

/** Like `parseCsvRows`, without line numbers. */
export function parseCsv(text: string, sep: string): string[][] {
  return parseCsvRows(text, sep).map((r) => r.cells);
}

const HEADER_ALIASES: Record<'title' | 'description' | 'capacity' | 'files', string[]> = {
  title: ['title', 'titel', 'name', 'thema', 'topic', 'option', 'projekt', 'project'],
  description: ['description', 'descriptionmd', 'beschreibung'],
  capacity: ['capacity', 'kapazität', 'kapazitaet', 'plätze', 'plaetze', 'places', 'seats'],
  files: ['files', 'file', 'dateien', 'datei', 'attachments', 'anhänge', 'anhaenge'],
};

/**
 * Parses `options.csv` (columns title;description;capacity;files, `files` separated by `|`).
 * Separator `;` or `,` is detected from the header line; English and German headers are accepted.
 */
export function parseOptionsCsv(input: string): ImportManifestOption[] {
  const text = input.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows = parseCsvRows(text, sep);
  if (!rows.length) throw new CsvImportError('EMPTY');
  const header = rows[0]!.cells.map((h) => h.trim().toLowerCase());
  const col = (k: keyof typeof HEADER_ALIASES) => header.findIndex((h) => HEADER_ALIASES[k].includes(h));
  const ti = col('title');
  if (ti < 0) throw new CsvImportError('NO_TITLE_COLUMN');
  const di = col('description');
  const ci = col('capacity');
  const fi = col('files');
  const body = rows.slice(1);
  if (body.length > MAX_PROJECTS) throw new CsvImportError('TOO_MANY_ROWS');
  const out: ImportManifestOption[] = [];
  body.forEach(({ cells: r, line }) => {
    const title = unguardCell((r[ti] ?? '').trim()).slice(0, MAX_TITLE);
    if (!title) return;
    const opt: ImportManifestOption = { title };
    const desc = di >= 0 ? unguardCell((r[di] ?? '').trim()) : '';
    if (desc) opt.descriptionMd = desc.slice(0, MAX_MARKDOWN);
    const capRaw = ci >= 0 ? (r[ci] ?? '').trim() : '';
    if (capRaw) {
      const cap = Number(capRaw);
      if (!Number.isInteger(cap) || cap < 1 || cap > MAX_CAPACITY) throw new CsvImportError('BAD_CAPACITY', line);
      opt.capacity = cap;
    }
    const files = fi >= 0 ? (r[fi] ?? '').split('|').map((s) => s.trim()).filter(Boolean) : [];
    if (files.length) opt.files = files;
    out.push(opt);
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Titles from file names
// ---------------------------------------------------------------------------------------------

const stem = (name: string) => {
  const base = name.split('/').pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
};
/** Drops a trailing submission id such as `-12153513` (Artemis). */
const stripId = (s: string) => s.replace(/[-_ ]\d{4,}$/, '');

function commonPrefix(values: string[]): string {
  if (values.length < 2) return '';
  let p = values[0]!;
  for (const v of values.slice(1)) {
    let i = 0;
    while (i < p.length && i < v.length && p[i] === v[i]) i++;
    p = p.slice(0, i);
    if (!p) break;
  }
  // Only cut at a separator so we never split a word.
  const cut = Math.max(p.lastIndexOf('-'), p.lastIndexOf('_'));
  return cut >= 0 ? p.slice(0, cut + 1) : '';
}

/**
 * Derives an option title from a file name, e.g. `Abgabe_Lastenheft-nilssamuel-12153513.pdf`
 * becomes `nilssamuel` when all siblings share the `Abgabe_Lastenheft-` prefix.
 * `siblings` are all file names of the import (including `name`).
 */
export function deriveTitle(name: string, siblings: string[] = [name]): string {
  const raw = stem(name);
  const prefix = commonPrefix(siblings.map((s) => stripId(stem(s))));
  let t = stripId(raw);
  if (prefix && t.startsWith(prefix) && t.length > prefix.length) t = t.slice(prefix.length);
  t = t.replace(/_/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE).trim();
  return t || raw.slice(0, MAX_TITLE) || 'Option';
}
