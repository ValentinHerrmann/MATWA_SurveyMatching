/**
 * Client-side exports for teachers: answers, allocations, demand statistics and project lists as CSV (Excel, German
 * locale: BOM, `;`, CRLF), TSV (pastes cleanly into any spreadsheet) or plain text. Everything is built from data the
 * dashboard has already loaded and decrypted, so no extra server round trip is needed.
 */
import type { AdminSurveyDto, AllocationDto, ImportManifest, ProjectDto, SubmissionDto } from '@matwa/shared';
import type { MessageKey } from './i18n/index.svelte';
import { stripFileLinks } from './markdownImages';

export type TableFormat = 'csv' | 'tsv';
export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Spreadsheet cells starting with these characters are evaluated as formulas; prefix them with `'`. */
const FORMULA = /^[=+\-@\t\r]/;

function csvCell(v: string): string {
  const s = FORMULA.test(v) ? `'${v}` : v;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function tsvCell(v: string): string {
  const s = v.replace(/[\t\r\n]+/g, ' ');
  return FORMULA.test(s) ? `'${s}` : s;
}

/** Serialises a table (first row = header). */
export function toDelimited(rows: string[][], format: TableFormat): string {
  const cell = format === 'csv' ? csvCell : tsvCell;
  const sep = format === 'csv' ? ';' : '\t';
  return '﻿' + rows.map((r) => r.map(cell).join(sep)).join('\r\n') + '\r\n';
}

export const mimeOf = (format: TableFormat | 'txt' | 'json') =>
  format === 'csv' ? 'text/csv' : format === 'tsv' ? 'text/tab-separated-values' : format === 'json' ? 'application/json' : 'text/plain';

const titleMap = (projects: ProjectDto[]) => new Map(projects.map((p) => [p.id, p.title]));
const collator = () => new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const byName = <T>(name: (x: T) => string) => {
  const c = collator();
  return (a: T, b: T) => c.compare(name(a), name(b));
};

// ---------------------------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------------------------

/**
 * Name; Comment; Choice 1..n; Submitted. The same layout as the server CSV export, and re-importable through the
 * answer import (it recognises these headers).
 */
export function answersTable(subs: SubmissionDto[], projects: ProjectDto[], t: Translate, formatDate: (ms: number) => string): string[][] {
  const titles = titleMap(projects);
  const maxLen = subs.reduce((m, s) => Math.max(m, s.ranking.length), 0);
  const header = [t('export.col.name'), t('export.col.comment')];
  for (let i = 1; i <= maxLen; i++) header.push(t('matching.choiceN', { n: i }));
  header.push(t('subs.submitted'));
  const rows = subs
    .slice()
    .sort(byName((s) => s.name))
    .map((s) => {
      const row = [s.name, s.comment ?? ''];
      for (let i = 0; i < maxLen; i++) row.push(s.ranking[i] !== undefined ? (titles.get(s.ranking[i]!) ?? '') : '');
      row.push(formatDate(s.updatedAt));
      return row;
    });
  return [header, ...rows];
}

/** Readable list: one block per person. */
export function answersText(title: string, subs: SubmissionDto[], projects: ProjectDto[], t: Translate): string {
  const titles = titleMap(projects);
  const out = [title, '='.repeat(Math.min(title.length, 80)), t('admin.submissionsCount', { n: subs.length }), ''];
  for (const s of subs.slice().sort(byName((x) => x.name))) {
    out.push(s.name);
    s.ranking.forEach((pid, i) => out.push(`  ${i + 1}. ${titles.get(pid) ?? '?'}`));
    if (s.comment) out.push(`  ${t('export.col.comment')}: ${s.comment.replace(/\s*\n\s*/g, ' ')}`);
    out.push('');
  }
  return out.join('\r\n');
}

// ---------------------------------------------------------------------------------------------
// Demand
// ---------------------------------------------------------------------------------------------

export interface DemandRow {
  projectId: number;
  title: string;
  capacity: number;
  withdrawn: boolean;
  /** byRank[i] = number of people who put the project at rank i + 1. */
  byRank: number[];
  /** Number of people who ranked the project at all. */
  any: number;
}

export function demandStats(subs: SubmissionDto[], projects: ProjectDto[]): DemandRow[] {
  const maxLen = subs.reduce((m, s) => Math.max(m, s.ranking.length), 0);
  const rows = new Map<number, DemandRow>(
    projects.map((p) => [p.id, { projectId: p.id, title: p.title, capacity: p.capacity, withdrawn: p.withdrawn, byRank: Array(maxLen).fill(0), any: 0 }]),
  );
  for (const s of subs) {
    s.ranking.forEach((pid, i) => {
      const r = rows.get(pid);
      if (!r) return;
      r.byRank[i]!++;
      r.any++;
    });
  }
  return [...rows.values()];
}

export function demandTable(rows: DemandRow[], t: Translate, ranks = 3): string[][] {
  const n = Math.min(ranks, rows[0]?.byRank.length ?? 0);
  const header = [t('matching.project'), t('field.capacity')];
  for (let i = 1; i <= n; i++) header.push(t('matching.choiceN', { n: i }));
  header.push(t('demand.any'));
  return [header, ...rows.map((r) => [r.title, String(r.capacity), ...r.byRank.slice(0, n).map(String), String(r.any)])];
}

// ---------------------------------------------------------------------------------------------
// Allocations
// ---------------------------------------------------------------------------------------------

export interface AllocationLine {
  name: string;
  project: string | null;
  projectId: number | null;
  /** 1-based rank the person gave the assigned project, null if unassigned or not ranked. */
  rank: number | null;
}

export function allocationLines(a: AllocationDto, subs: SubmissionDto[], projects: ProjectDto[]): AllocationLine[] {
  const titles = titleMap(projects);
  const byId = new Map(subs.map((s) => [s.id, s]));
  return a.assignments
    .map((x) => {
      const s = byId.get(x.submissionId);
      const i = x.projectId === null || !s ? -1 : s.ranking.indexOf(x.projectId);
      return {
        name: s?.name ?? `#${x.submissionId}`,
        project: x.projectId === null ? null : (titles.get(x.projectId) ?? '?'),
        projectId: x.projectId,
        rank: i < 0 ? null : i + 1,
      };
    })
    .sort(byName((l) => l.name));
}

/** Name; Project; Rank – one row per person, sorted by name. */
export function allocationTable(lines: AllocationLine[], t: Translate): string[][] {
  return [
    [t('export.col.name'), t('matching.project'), t('matching.rank')],
    ...lines.map((l) => [l.name, l.project ?? t('matching.unmatched'), l.rank === null ? '' : String(l.rank)]),
  ];
}

/** Project; Places; Count; Students – one row per project, students joined with `, `. */
export function allocationByProjectTable(lines: AllocationLine[], projects: ProjectDto[], t: Translate): string[][] {
  const groups = groupByProject(lines, projects);
  return [
    [t('matching.project'), t('field.capacity'), t('export.col.count'), t('export.col.students')],
    ...groups.map((g) => [g.title ?? t('matching.unmatched'), g.capacity === null ? '' : String(g.capacity), String(g.names.length), g.names.join(', ')]),
  ];
}

export interface AllocationGroup {
  /** null = the people without a place. */
  projectId: number | null;
  title: string | null;
  capacity: number | null;
  people: { name: string; rank: number | null }[];
}

/** One group per option (in survey order, withdrawn ones only if used), then the people without a place. */
export function allocationGroups(lines: AllocationLine[], projects: ProjectDto[]): AllocationGroup[] {
  const used = new Set(lines.map((l) => l.projectId));
  const pick = (pid: number | null) => lines.filter((l) => l.projectId === pid).map((l) => ({ name: l.name, rank: l.rank }));
  const groups: AllocationGroup[] = projects
    .filter((p) => !p.withdrawn || used.has(p.id))
    .map((p) => ({ projectId: p.id, title: p.title, capacity: p.capacity, people: pick(p.id) }));
  const unmatched = pick(null);
  if (unmatched.length) groups.push({ projectId: null, title: null, capacity: null, people: unmatched });
  return groups;
}

const groupByProject = (lines: AllocationLine[], projects: ProjectDto[]) =>
  allocationGroups(lines, projects).map((g) => ({ ...g, names: g.people.map((x) => x.name) }));

/** Project headings with their students: ready to paste into an e-mail or print. */
export function allocationText(title: string, lines: AllocationLine[], projects: ProjectDto[], t: Translate): string {
  const out = [title, '='.repeat(Math.min(title.length, 80)), ''];
  for (const g of groupByProject(lines, projects)) {
    out.push(g.title === null ? t('matching.unmatched') : `${g.title} (${g.names.length}/${g.capacity})`);
    if (g.names.length) for (const n of g.names) out.push(`  - ${n}`);
    else out.push(`  ${t('results.noStudents')}`);
    out.push('');
  }
  return out.join('\r\n');
}

// ---------------------------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------------------------

/** `options.csv` in the format the project import reads (title;description;capacity). */
export function optionsCsv(projects: ProjectDto[]): string {
  const rows = [['title', 'description', 'capacity'], ...projects.filter((p) => !p.withdrawn).map((p) => [p.title, stripFileLinks(p.descriptionMd), String(p.capacity)])];
  return toDelimited(rows, 'csv');
}

/**
 * `survey.json` for the project import: settings and projects, to set up a similar survey. Dates, codes and files are
 * left out on purpose (dates would be in the past, codes are secrets, files are not part of a text export);
 * links to uploaded files in the descriptions are removed too, they only work in this survey.
 */
export function surveyManifest(survey: AdminSurveyDto): ImportManifest {
  return {
    version: 1,
    survey: {
      title: survey.title,
      descriptionMd: stripFileLinks(survey.descriptionMd),
      minRank: survey.minRank,
      maxRank: survey.maxRank,
      commentEnabled: survey.commentEnabled,
      timezone: survey.timezone,
      resultsMode: survey.resultsMode,
    },
    options: survey.projects
      .filter((p) => !p.withdrawn)
      .map((p) => ({ title: p.title, capacity: p.capacity, ...(stripFileLinks(p.descriptionMd) ? { descriptionMd: stripFileLinks(p.descriptionMd) } : {}) })),
    surveyFiles: [],
  };
}

/** File-name friendly version of a title. */
export function fileStem(title: string): string {
  return (
    title
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .toLowerCase() || 'survey'
  );
}
