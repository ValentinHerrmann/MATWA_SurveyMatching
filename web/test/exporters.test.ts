// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { AllocationDto, ProjectDto, SubmissionDto } from '@matwa/shared';
import {
  allocationByProjectTable,
  allocationLines,
  allocationTable,
  allocationText,
  answersTable,
  answersText,
  demandStats,
  demandTable,
  fileStem,
  optionsCsv,
  toDelimited,
} from '../src/lib/exporters';
import { buildRows, guessColumns, parseTable } from '../src/lib/answerImport';
import { de } from '../src/lib/i18n/de';

const t = (k: keyof typeof de, p: Record<string, string | number> = {}) => de[k].replace(/\{(\w+)\}/g, (_, x: string) => String(p[x]));
const proj = (id: number, title: string, capacity = 2, withdrawn = false): ProjectDto => ({ id, position: id, title, descriptionMd: '', capacity, withdrawn });
const projects = [proj(1, 'Alpha'), proj(2, 'Beta', 1), proj(3, 'Gamma', 1, true)];
const sub = (id: number, name: string, ranking: number[], comment: string | null = null): SubmissionDto => ({
  id, name, ranking, comment, locked: true, source: 'student', createdAt: 0, updatedAt: 0,
});
const subs = [sub(1, 'Zoe', [2, 1]), sub(2, 'adam', [1], '=cmd'), sub(3, 'Ben', [1, 2, 3])];

describe('exporters', () => {
  it('writes Excel-friendly CSV and TSV and neutralises formulas', () => {
    expect(toDelimited([['a;b', '=1+1'], ['x"y', 'z']], 'csv')).toBe('﻿"a;b";\'=1+1\r\n"x""y";z\r\n');
    expect(toDelimited([['a\tb', 'c\nd']], 'tsv')).toBe('﻿a b\tc d\r\n');
  });

  it('exports answers sorted by name and re-imports them', () => {
    const table = answersTable(subs, projects, t, () => 'D');
    expect(table[0]).toEqual(['Name', 'Kommentar', '1. Wahl', '2. Wahl', '3. Wahl', 'Abgegeben']);
    expect(table.slice(1).map((r) => r[0])).toEqual(['adam', 'Ben', 'Zoe']);
    const { rows } = parseTable(toDelimited(table, 'csv'));
    const back = buildRows(rows, guessColumns(rows), { projects, existing: new Set(), overwrite: false, minRank: 1, maxRank: 3 });
    expect(back.map((r) => [r.name, r.ranking, r.comment])).toEqual([
      ['adam', [1], '=cmd'], // the export's formula guard is removed again on import
      ['Ben', [1, 2, 3], null],
      ['Zoe', [2, 1], null],
    ]);
    expect(answersText('S', subs, projects, t)).toContain('Ben\r\n  1. Alpha\r\n  2. Beta\r\n  3. Gamma');
  });

  it('computes demand per rank', () => {
    const d = demandStats(subs, projects);
    expect(d.map((r) => [r.title, r.byRank, r.any])).toEqual([
      ['Alpha', [2, 1, 0], 3],
      ['Beta', [1, 1, 0], 2],
      ['Gamma', [0, 0, 1], 1],
    ]);
    expect(demandTable(d, t, 2)[0]).toEqual(['Wahlmöglichkeit', 'Plätze', '1. Wahl', '2. Wahl', t('demand.any')]);
  });

  it('exports allocations per person, per project and as text', () => {
    const a = { id: 1, assignments: [{ submissionId: 1, projectId: 2 }, { submissionId: 2, projectId: 1 }, { submissionId: 3, projectId: null }] } as AllocationDto;
    const lines = allocationLines(a, subs, projects);
    expect(allocationTable(lines, t).slice(1)).toEqual([
      ['adam', 'Alpha', '1'],
      ['Ben', t('matching.unmatched'), ''],
      ['Zoe', 'Beta', '1'],
    ]);
    expect(allocationByProjectTable(lines, projects, t).slice(1)).toEqual([
      ['Alpha', '2', '1', 'adam'],
      ['Beta', '1', '1', 'Zoe'],
      [t('matching.unmatched'), '', '1', 'Ben'],
    ]);
    expect(allocationText('S', lines, projects, t)).toContain('Alpha (1/2)\r\n  - adam');
  });

  it('exports projects as options.csv and makes file names', () => {
    expect(optionsCsv(projects)).toBe('﻿title;description;capacity\r\nAlpha;;2\r\nBeta;;1\r\n');
    const img = { ...proj(4, 'Delta'), descriptionMd: 'Hi ![x](/api/files/123e4567-e89b-42d3-a456-426614174000)' };
    expect(optionsCsv([img])).toContain('Delta;Hi ;2');
    expect(fileStem('Seminar WS 26/27 – Ünïcode!')).toBe('seminar-ws-26-27-unicode');
  });
});
