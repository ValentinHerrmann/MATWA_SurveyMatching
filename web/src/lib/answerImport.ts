/**
 * Reads student answers from CSV/TSV/text (a file or text pasted from a spreadsheet) and turns them into submissions.
 * Pure functions: the dialog shows the result as a preview, and only rows without errors are sent to the server.
 */
import { cleanDisplayName, isValidName, MAX_COMMENT, normalizeName, parseCsv, unguardCell, type ProjectDto } from '@matwa/shared';

export type Separator = '\t' | ';' | ',';

/** Picks the separator from the first non-empty line: tab (spreadsheet paste) wins, then `;` vs `,`. */
export function detectSeparator(text: string): Separator {
  const first = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  if (first.includes('\t')) return '\t';
  const semi = first.match(/;/g)?.length ?? 0;
  const comma = first.match(/,/g)?.length ?? 0;
  return semi >= comma && semi > 0 ? ';' : comma > 0 ? ',' : ';';
}

export function parseTable(input: string): { rows: string[][]; sep: Separator } {
  const text = input.replace(/^﻿/, '');
  const sep = detectSeparator(text);
  const rows = parseCsv(text, sep).map((r) => r.map((c) => unguardCell(c.trim())));
  return { rows, sep };
}

export interface ColumnMap {
  hasHeader: boolean;
  /** Column with the full name, or -1 when first/last name are separate columns. */
  name: number;
  firstName: number;
  lastName: number;
  comment: number;
  /** Columns holding choice 1, 2, … in this order. */
  choices: number[];
}

const NAME_RE = /^(name|full ?name|vollst(ä|ae)ndiger name|student(in)?|studierende[rn]?|teilnehmer(in)?|participant|person)$/;
const FIRST_RE = /^(vorname|first ?name|given ?name)$/;
const LAST_RE = /^(nachname|last ?name|surname|family ?name)$/;
const COMMENT_RE = /^(kommentar|comment|bemerkung|anmerkung|notes?|notiz)$/;
const CHOICE_WORD = '(wunsch|wahl|choice|rank|rang|priorit(ä|ae)t|priority|prio|präferenz|praeferenz|preference|option|projekt|project|thema|topic)';
const CHOICE_AFTER = new RegExp(`^${CHOICE_WORD}\\s*[#.:-]?\\s*(\\d+)$`);
const CHOICE_BEFORE = new RegExp(`^(\\d+)\\s*\\.?\\s*${CHOICE_WORD}$`);

function choiceIndex(h: string): number | null {
  const a = CHOICE_AFTER.exec(h);
  if (a) return Number(a[a.length - 1]);
  const b = CHOICE_BEFORE.exec(h);
  if (b) return Number(b[1]);
  return null;
}

/** Recognises our own export headers and common ones (Moodle, Forms); otherwise: name, then one choice per column. */
export function guessColumns(rows: string[][]): ColumnMap {
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const find = (re: RegExp) => head.findIndex((h) => re.test(h));
  const name = find(NAME_RE);
  const firstName = find(FIRST_RE);
  const lastName = find(LAST_RE);
  const comment = find(COMMENT_RE);
  const choiceCols = head
    .map((h, i) => ({ i, n: choiceIndex(h) }))
    .filter((x): x is { i: number; n: number } => x.n !== null)
    .sort((a, b) => a.n - b.n)
    .map((x) => x.i);
  const hasName = name >= 0 || (firstName >= 0 && lastName >= 0);
  if (hasName || choiceCols.length) {
    const nameCol = name >= 0 ? name : firstName >= 0 && lastName >= 0 ? -1 : 0;
    const used = new Set([nameCol, firstName, lastName, comment]);
    return {
      hasHeader: true,
      name: nameCol,
      firstName: nameCol === -1 ? firstName : -1,
      lastName: nameCol === -1 ? lastName : -1,
      comment,
      choices: choiceCols.length ? choiceCols : head.map((_, i) => i).filter((i) => !used.has(i)),
    };
  }
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return { hasHeader: false, name: 0, firstName: -1, lastName: -1, comment: -1, choices: Array.from({ length: Math.max(0, width - 1) }, (_, i) => i + 1) };
}

export type Issue =
  | { code: 'noName' }
  | { code: 'badName' }
  | { code: 'commentTooLong'; max: number }
  | { code: 'noChoices' }
  | { code: 'unknownProject'; value: string }
  | { code: 'repeated'; value: string }
  | { code: 'duplicate'; line: number }
  | { code: 'exists' }
  | { code: 'tooFew'; min: number }
  | { code: 'tooMany'; max: number };

export const ERROR_ISSUES = new Set<Issue['code']>(['noName', 'badName', 'commentTooLong', 'noChoices', 'unknownProject', 'duplicate']);

export interface AnswerRow {
  /** 1-based row in the input (header included). */
  line: number;
  name: string;
  comment: string | null;
  ranking: number[];
  issues: Issue[];
  /** error: not imported; skip: an existing name kept as it is; ok/warn: imported. */
  status: 'ok' | 'warn' | 'skip' | 'error';
}

/** Unknown cell value (normalised) → project id, or null to ignore that value. */
export type Resolutions = Record<string, number | null>;

export const cellKey = (v: string) => normalizeName(v);

/**
 * Finds the project a cell refers to: exact title (ignoring case and spacing), then a project number (1-based, in the
 * order shown to students), then a unique title prefix (e.g. "Robotics" for "Robotics Lab").
 */
export function matchProject(cell: string, projects: Pick<ProjectDto, 'id' | 'title'>[]): number | null {
  const key = cellKey(cell);
  if (!key) return null;
  const exact = projects.find((p) => cellKey(p.title) === key);
  if (exact) return exact.id;
  const num = /^#?\s*(\d{1,4})\.?$/.exec(key);
  if (num) return projects[Number(num[1]) - 1]?.id ?? null;
  const prefix = projects.filter((p) => cellKey(p.title).startsWith(key));
  return key.length >= 3 && prefix.length === 1 ? prefix[0]!.id : null;
}

export interface BuildOptions {
  /** Active projects in survey order. */
  projects: Pick<ProjectDto, 'id' | 'title'>[];
  /** Normalised names that already have a submission. */
  existing: Set<string>;
  overwrite: boolean;
  minRank: number;
  maxRank: number;
  resolutions?: Resolutions;
}

export function buildRows(rows: string[][], map: ColumnMap, opts: BuildOptions): AnswerRow[] {
  const body = map.hasHeader ? rows.slice(1) : rows;
  const offset = map.hasHeader ? 2 : 1;
  const seen = new Map<string, number>();
  const minRank = Math.min(opts.minRank, opts.projects.length);
  return body.map((r, idx) => {
    const line = idx + offset;
    const issues: Issue[] = [];
    const rawName = map.name >= 0 ? (r[map.name] ?? '') : `${r[map.firstName] ?? ''} ${r[map.lastName] ?? ''}`;
    const name = cleanDisplayName(rawName);
    const comment = map.comment >= 0 ? (r[map.comment] ?? '').trim() || null : null;
    if (!name) issues.push({ code: 'noName' });
    else if (!isValidName(name)) issues.push({ code: 'badName' });
    if (comment && comment.length > MAX_COMMENT) issues.push({ code: 'commentTooLong', max: MAX_COMMENT });
    const ranking: number[] = [];
    for (const col of map.choices) {
      const cell = (r[col] ?? '').trim();
      if (!cell) continue;
      const key = cellKey(cell);
      const resolved = opts.resolutions && key in opts.resolutions ? opts.resolutions[key] : undefined;
      const pid = resolved !== undefined ? resolved : matchProject(cell, opts.projects);
      if (resolved === null) continue;
      if (pid === null) {
        issues.push({ code: 'unknownProject', value: cell });
        continue;
      }
      if (ranking.includes(pid)) {
        issues.push({ code: 'repeated', value: cell });
        continue;
      }
      ranking.push(pid);
    }
    if (!ranking.length && !issues.some((i) => i.code === 'unknownProject')) issues.push({ code: 'noChoices' });
    else if (ranking.length && ranking.length < minRank) issues.push({ code: 'tooFew', min: minRank });
    if (ranking.length > opts.maxRank) issues.push({ code: 'tooMany', max: opts.maxRank });
    const norm = normalizeName(name);
    let exists = false;
    if (norm) {
      const first = seen.get(norm);
      if (first !== undefined) issues.push({ code: 'duplicate', line: first });
      else {
        seen.set(norm, line);
        if (opts.existing.has(norm)) {
          exists = true;
          issues.push({ code: 'exists' });
        }
      }
    }
    const status: AnswerRow['status'] = issues.some((i) => ERROR_ISSUES.has(i.code))
      ? 'error'
      : exists && !opts.overwrite
        ? 'skip'
        : issues.length
          ? 'warn'
          : 'ok';
    return { line, name, comment, ranking, issues, status };
  });
}

/** Distinct cell values no project could be found for, so the teacher can map them once. */
export function unknownValues(rows: AnswerRow[]): string[] {
  const out = new Map<string, string>();
  for (const r of rows) for (const i of r.issues) if (i.code === 'unknownProject' && !out.has(cellKey(i.value))) out.set(cellKey(i.value), i.value);
  return [...out.values()];
}

export const TEMPLATE_ANSWERS_CSV = ['Name;Kommentar;Wunsch 1;Wunsch 2;Wunsch 3', 'Ada Lovelace;;Robotics;Compilers;Databases', 'Alan Turing;"Gerne mit Ada";2;1;3'].join(
  '\r\n',
);
