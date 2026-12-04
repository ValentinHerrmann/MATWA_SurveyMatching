// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildRows, detectSeparator, guessColumns, matchProject, parseTable, unknownValues, type BuildOptions } from '../src/lib/answerImport';

const projects = [
  { id: 11, title: 'Robotics Lab' },
  { id: 12, title: 'Compilers' },
  { id: 13, title: 'Databases' },
];
const opts = (o: Partial<BuildOptions> = {}): BuildOptions => ({ projects, existing: new Set(), overwrite: false, minRank: 1, maxRank: 3, ...o });

describe('answer import', () => {
  it('detects separators', () => {
    expect(detectSeparator('a\tb;c')).toBe('\t');
    expect(detectSeparator('a;b,c;d')).toBe(';');
    expect(detectSeparator('a,b,c')).toBe(',');
    expect(detectSeparator('single')).toBe(';');
  });

  it('reads our own CSV export (BOM, header, date column ignored)', () => {
    const csv = '﻿Name;Kommentar;Wunsch 1;Wunsch 2;Abgegeben\r\nAda;"hi; there";Compilers;Databases;01.06.2026\r\n';
    const { rows } = parseTable(csv);
    const map = guessColumns(rows);
    expect(map).toMatchObject({ hasHeader: true, name: 0, comment: 1, choices: [2, 3] });
    const [r] = buildRows(rows, map, opts());
    expect(r).toMatchObject({ line: 2, name: 'Ada', comment: 'hi; there', ranking: [12, 13], status: 'ok' });
  });

  it('handles pasted spreadsheet rows without header, first/last name columns and numbered choices', () => {
    const { rows } = parseTable('Ada\t2\t3\nAlan\t1\n');
    const map = guessColumns(rows);
    expect(map.hasHeader).toBe(false);
    expect(buildRows(rows, map, opts()).map((r) => r.ranking)).toEqual([[12, 13], [11]]);

    const moodle = parseTable('Vorname,Nachname,1. Wahl,2. Wahl\nGrace,Hopper,Robotics,databases');
    const m2 = guessColumns(moodle.rows);
    expect(m2).toMatchObject({ name: -1, firstName: 0, lastName: 1, choices: [2, 3] });
    expect(buildRows(moodle.rows, m2, opts())[0]).toMatchObject({ name: 'Grace Hopper', ranking: [11, 13] });
  });

  it('orders choice columns by their number', () => {
    const { rows } = parseTable('Choice 2;Name;Choice 1\nDatabases;Ada;Compilers');
    const map = guessColumns(rows);
    expect(map.choices).toEqual([2, 0]);
    expect(buildRows(rows, map, opts())[0]!.ranking).toEqual([12, 13]);
  });

  it('matches projects by title, number and unique prefix', () => {
    expect(matchProject('  compilers ', projects)).toBe(12);
    expect(matchProject('#3', projects)).toBe(13);
    expect(matchProject('Robo', projects)).toBe(11);
    expect(matchProject('Co', projects)).toBe(null);
    expect(matchProject('Physics', projects)).toBe(null);
    expect(matchProject('9', projects)).toBe(null);
  });

  it('flags errors, duplicates, existing names and rank limits; resolutions fix unknown values', () => {
    const { rows } = parseTable(['Name;Wunsch 1;Wunsch 2;Wunsch 3', 'Ada;Physics;Compilers;', ';Compilers;;', 'ada ;Databases;;', 'Bob;Compilers;Compilers;', 'Eve;Databases;;'].join('\n'));
    const map = guessColumns(rows);
    let out = buildRows(rows, map, opts({ existing: new Set(['eve']), minRank: 2 }));
    expect(out.map((r) => r.status)).toEqual(['error', 'error', 'error', 'warn', 'skip']);
    expect(out[0]!.issues).toContainEqual({ code: 'unknownProject', value: 'Physics' });
    expect(out[2]!.issues).toContainEqual({ code: 'duplicate', line: 2 });
    expect(out[3]!.issues).toEqual([{ code: 'repeated', value: 'Compilers' }, { code: 'tooFew', min: 2 }]);
    expect(unknownValues(out)).toEqual(['Physics']);

    out = buildRows(rows, map, opts({ existing: new Set(['eve']), overwrite: true, resolutions: { physics: 13 } }));
    expect(out[0]).toMatchObject({ status: 'ok', ranking: [13, 12] });
    expect(out[4]!.status).toBe('warn');
    out = buildRows(rows, map, opts({ resolutions: { physics: null } }));
    expect(out[0]).toMatchObject({ status: 'ok', ranking: [12] });
  });
});

describe('round trips and limits', () => {
  it('undoes the formula guard of our exports', async () => {
    const { toDelimited, optionsCsv } = await import('../src/lib/exporters');
    const { parseOptionsCsv } = await import('@matwa/shared');
    const csv = toDelimited([['Name', '1. Wahl'], ['-Dash', '+Plus']], 'csv');
    expect(parseTable(csv).rows[1]).toEqual(['-Dash', '+Plus']);
    const opts = parseOptionsCsv(
      optionsCsv([{ id: 1, title: '+Plus', descriptionMd: '- bring a laptop\n- Python', capacity: 3, withdrawn: false, position: 1 } as never]),
    );
    expect(opts).toEqual([{ title: '+Plus', descriptionMd: '- bring a laptop\n- Python', capacity: 3 }]);
  });

  it('rejects comments longer than the server allows', () => {
    const long = 'x'.repeat(2001);
    const rows = buildRows([['Name', 'Kommentar', 'Wunsch 1'], ['Ada', long, 'Compilers']], guessColumns([['Name', 'Kommentar', 'Wunsch 1']]), opts());
    expect(rows[0]!.status).toBe('error');
    expect(rows[0]!.issues).toContainEqual({ code: 'commentTooLong', max: 2000 });
  });
});
