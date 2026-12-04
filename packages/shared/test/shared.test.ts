import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildInstance,
  extractMatching,
  instanceHashMaterial,
  InstanceError,
  normalizeName,
  parseMatching,
  ParseError,
  rankProfile,
  seededShuffle,
  isValidName,
  zonedLocalToEpoch,
  epochToZonedLocal,
  createSurveySchema,
  studentSubmissionSchema,
  fileKind,
  deriveTitle,
  parseOptionsCsv,
  CsvImportError,
  importManifestSchema,
} from '../src/index';

describe('normalizeName', () => {
  it('collapses whitespace, trims and lowercases', () => {
    expect(normalizeName('  Max   Müller ')).toBe('max müller');
    expect(normalizeName('max müller')).toBe(normalizeName('Max  Müller'));
  });
  it('applies NFKC (composed vs decomposed umlaut, fullwidth)', () => {
    expect(normalizeName('Müller')).toBe(normalizeName('Müller'));
    expect(normalizeName('ＡＢＣ')).toBe('abc');
  });
  it('validates length and control chars', () => {
    expect(isValidName('   ')).toBe(false);
    expect(isValidName('a'.repeat(101))).toBe(false);
    expect(isValidName('Anna 🎉')).toBe(true);
  });
});

describe('seededShuffle', () => {
  it('is deterministic and a permutation', () => {
    const a = seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], 'seed-1');
    const b = seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], 'seed-1');
    expect(a).toEqual(b);
    expect(a.slice().sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it('frozen output (stored allocations depend on it)', () => {
    expect(seededShuffle([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'abc')).toMatchInlineSnapshot(`
      [
        6,
        1,
        8,
        10,
        7,
        3,
        4,
        2,
        5,
        9,
      ]
    `);
  });
});

describe('buildInstance', () => {
  const projects = [
    { projectId: 10, capacity: 2 },
    { projectId: 20, capacity: 1 },
    { projectId: 30, capacity: 1 },
  ];
  it('builds the MATWA SPA format with one lecturer using a strict lottery order', () => {
    const inst = buildInstance({
      students: [
        { submissionId: 1, ranking: [30, 10] },
        { submissionId: 2, ranking: [10, 20, 30] },
        { submissionId: 3, ranking: [20, 30] },
      ],
      projects,
      seed: 'fixed',
    });
    const lines = inst.text.trimEnd().split('\n');
    expect(lines[0]).toBe('3 3 1');
    expect(lines).toHaveLength(1 + 3 + 1 + 3);
    expect(lines[4]).toBe('1: 4: 1 2 3'); // strict order: MATWS Stable algorithms reject bracketed ties
    expect(lines.slice(5)).toEqual(['1: 2: 1', '2: 1: 1', '3: 1: 1']);
    expect(inst.projectMap).toEqual({ 1: 10, 2: 20, 3: 30 });
    // each student line maps back to the original ranking
    for (let i = 1; i <= 3; i++) {
      const sub = inst.studentMap[i]!;
      const prefs = lines[i]!.split(': ')[1]!.split(' ').map((x) => inst.projectMap[Number(x)]);
      const original = { 1: [30, 10], 2: [10, 20, 30], 3: [20, 30] }[sub as 1 | 2 | 3];
      expect(prefs).toEqual(original);
    }
    expect(inst.totalCapacity).toBe(4);
    expect(inst.warnings).toEqual([]);
  });
  it('is independent of input order and changes with seed', () => {
    const s = [
      { submissionId: 5, ranking: [10] },
      { submissionId: 2, ranking: [20] },
      { submissionId: 9, ranking: [30] },
    ];
    const a = buildInstance({ students: s, projects, seed: 'x' });
    const b = buildInstance({ students: s.slice().reverse(), projects, seed: 'x' });
    expect(instanceHashMaterial(a)).toBe(instanceHashMaterial(b));
  });
  it('hashes the encoded data (frozen format), not the instance text', () => {
    const s = [
      { submissionId: 1, ranking: [10, 20] },
      { submissionId: 2, ranking: [30] },
    ];
    const a = buildInstance({ students: s, projects, seed: 'x' });
    // Pinned: changing this string marks all stored allocations stale after an upgrade.
    expect(instanceHashMaterial(a)).toMatchInlineSnapshot(`
      "data-v1
      x
      S:1>10.20,2>30
      P:10*2,20*1,30*1"
    `);
    expect(instanceHashMaterial({ ...a, text: 'different encoding' } as typeof a)).toBe(instanceHashMaterial(a));
    const cap = buildInstance({ students: s, projects: projects.map((p, i) => (i === 0 ? { ...p, capacity: p.capacity + 1 } : p)), seed: 'x' });
    expect(instanceHashMaterial(cap)).not.toBe(instanceHashMaterial(a));
    const rank = buildInstance({ students: [s[0]!, { submissionId: 2, ranking: [30, 10] }], projects, seed: 'x' });
    expect(instanceHashMaterial(rank)).not.toBe(instanceHashMaterial(a));
    expect(instanceHashMaterial(buildInstance({ students: s, projects, seed: 'y' }))).not.toBe(instanceHashMaterial(a));
  });
  it('drops withdrawn projects and excludes empty rankings', () => {
    const inst = buildInstance({
      students: [
        { submissionId: 1, ranking: [99, 10] },
        { submissionId: 2, ranking: [99] },
      ],
      projects,
      seed: 's',
    });
    expect(inst.excluded).toEqual([{ submissionId: 2, reason: 'no_valid_preferences' }]);
    expect(inst.text.split('\n')[0]).toBe('1 3 1');
    expect(inst.text.split('\n')[1]).toBe('1: 1');
    expect(inst.text.split('\n')[2]).toBe('1: 4: 1');
    expect(inst.warnings).toContainEqual({ code: 'excluded_students', count: 1 });
  });
  it('warns when capacity is below student count', () => {
    const inst = buildInstance({
      students: Array.from({ length: 6 }, (_, i) => ({ submissionId: i + 1, ranking: [10] })),
      projects,
      seed: 's',
    });
    expect(inst.warnings).toContainEqual({ code: 'capacity_below_students', students: 6, capacity: 4 });
  });
  it('throws on no projects / no students', () => {
    expect(() => buildInstance({ students: [], projects, seed: 's' })).toThrow(InstanceError);
    expect(() => buildInstance({ students: [{ submissionId: 1, ranking: [1] }], projects: [], seed: 's' })).toThrow(
      InstanceError,
    );
  });
});

describe('parseMatching / extractMatching', () => {
  const resp = JSON.parse(readFileSync(new URL('./fixtures/matws-greedy.json', import.meta.url), 'utf8'));
  it('parses the real MATWS response', () => {
    const { text, stats, algorithm } = extractMatching(resp);
    expect(algorithm.toLowerCase()).toContain('greedy');
    expect(stats['Size']).toBe('4');
    const sm = { 1: 101, 2: 102, 3: 103, 4: 104 };
    const pm = { 1: 11, 2: 12, 3: 13 };
    const parsed = parseMatching(text, sm, pm);
    expect(parsed.matchedLines).toBe(4);
    expect(parsed.unmatched).toEqual([]);
    for (const v of parsed.assigned.values()) expect([11, 12, 13]).toContain(v);
  });
  it('reports unmatched, ignores noise, rejects duplicates and unknown ids', () => {
    const sm = { 1: 1, 2: 2 };
    const pm = { 1: 7 };
    const p = parseMatching('foo\nStudent 1 matched with project 1, supervised by Lecturer 1\n', sm, pm);
    expect(p.unmatched).toEqual([2]);
    expect(p.ignoredLines).toBe(1);
    expect(() => parseMatching('Student 1 matched with project 1\nStudent 1 matched with project 1', sm, pm)).toThrow(
      ParseError,
    );
    expect(() => parseMatching('Student 3 matched with project 1', sm, pm)).toThrow(ParseError);
    expect(() => parseMatching('Student 1 matched with project 2', sm, pm)).toThrow(ParseError);
  });
  it('rejects failure responses', () => {
    expect(() => extractMatching([{ status: 'failure', description: 'nope' }])).toThrow(ParseError);
  });
});

describe('rankProfile', () => {
  it('counts per rank, unmatched and unranked', () => {
    const rankings = new Map([
      [1, [10, 20]],
      [2, [20, 10]],
      [3, [10]],
      [4, [10]],
    ]);
    const p = rankProfile(
      [
        { submissionId: 1, projectId: 10 },
        { submissionId: 2, projectId: 10 },
        { submissionId: 3, projectId: null },
        { submissionId: 4, projectId: 30 },
      ],
      rankings,
    );
    expect(p).toEqual({ profile: [1, 1], matched: 3, unmatched: 1, unranked: 1, averageRank: 1.5 });
  });
});

describe('time helpers', () => {
  it('round-trips across DST', () => {
    for (const local of ['2026-03-29T01:30', '2026-07-01T12:00', '2026-12-24T23:59']) {
      const ms = zonedLocalToEpoch(local, 'Europe/Berlin');
      expect(epochToZonedLocal(ms, 'Europe/Berlin')).toBe(local);
    }
    expect(zonedLocalToEpoch('2026-07-01T12:00', 'Europe/Berlin')).toBe(Date.UTC(2026, 6, 1, 10, 0));
    expect(zonedLocalToEpoch('2026-01-01T12:00', 'UTC')).toBe(Date.UTC(2026, 0, 1, 12, 0));
  });
});

describe('schemas', () => {
  const base = {
    title: 'T',
    minRank: 1,
    maxRank: 3,
    commentEnabled: true,
    closesAt: null,
    expiresAt: Date.now() + 1000,
    timezone: 'Europe/Berlin',
    accessCode: 'abcdef',
    resultsMode: 'public',
    resultsCode: null,
  };
  it('accepts a valid survey and rejects inconsistent ones', () => {
    expect(createSurveySchema.safeParse(base).success).toBe(true);
    expect(createSurveySchema.safeParse({ ...base, minRank: 4 }).success).toBe(false);
    expect(createSurveySchema.safeParse({ ...base, resultsMode: 'code' }).success).toBe(false);
    expect(createSurveySchema.safeParse({ ...base, timezone: 'Mars/Base' }).success).toBe(false);
    expect(createSurveySchema.safeParse({ ...base, accessCode: '123' }).success).toBe(false);
  });
  it('rejects duplicate rankings', () => {
    expect(studentSubmissionSchema.safeParse({ name: 'a', ranking: [1, 1] }).success).toBe(false);
    expect(studentSubmissionSchema.safeParse({ name: 'a', ranking: [1, 2] }).success).toBe(true);
  });
  it('fileKind', () => {
    expect(fileKind('a.PDF', 'application/pdf')).toBe('pdf');
    expect(fileKind('fake.pdf', 'application/octet-stream')).toBe('other');
    expect(fileKind('readme.md', '')).toBe('markdown');
    expect(fileKind('x.exe', '')).toBe('other');
  });
});

describe('import helpers', () => {
  it('derives titles from Artemis submission names', () => {
    const names = ['Abgabe_Lastenheft-nilssamuel-12153513.pdf', 'Abgabe_Lastenheft-annamaria-12153514.pdf', 'Abgabe_Lastenheft-tomk-12153600.pdf'];
    expect(names.map((n) => deriveTitle(n, names))).toEqual(['nilssamuel', 'annamaria', 'tomk']);
  });
  it('keeps a single file title readable', () => {
    expect(deriveTitle('Abgabe_Lastenheft-nilssamuel-12153513.pdf')).toBe('Abgabe Lastenheft-nilssamuel');
    expect(deriveTitle('Topic_A.pdf', ['Topic_A.pdf', 'Topic_B.pdf'])).toBe('A');
    expect(deriveTitle('.pdf')).toBe('.pdf');
  });
  it('does not cut inside a word', () => {
    const names = ['Graph.pdf', 'Grammar.pdf'];
    expect(names.map((n) => deriveTitle(n, names))).toEqual(['Graph', 'Grammar']);
  });
  it('parses options.csv with ; and quotes', () => {
    const csv = '\uFEFFtitle;description;capacity;files\r\nTopic A;"Multi\nline; ""quoted""";3;a.pdf | b.md\r\n;;;\r\nTopic B;;;\r\n';
    expect(parseOptionsCsv(csv)).toEqual([
      { title: 'Topic A', descriptionMd: 'Multi\nline; "quoted"', capacity: 3, files: ['a.pdf', 'b.md'] },
      { title: 'Topic B' },
    ]);
  });
  it('parses comma-separated CSV with German headers', () => {
    expect(parseOptionsCsv('Titel,Beschreibung,Plätze,Dateien\nThema 1,Text,2,x.pdf')).toEqual([
      { title: 'Thema 1', descriptionMd: 'Text', capacity: 2, files: ['x.pdf'] },
    ]);
  });
  it('rejects CSV without title column or with bad capacity', () => {
    expect(() => parseOptionsCsv('foo;bar\n1;2')).toThrow(CsvImportError);
    expect(() => parseOptionsCsv('title;capacity\nA;0')).toThrow(/BAD_CAPACITY \(line 2\)/);
  });
  it('validates the manifest', () => {
    const m = importManifestSchema.parse({ options: [{ title: ' A ', files: ['A/x.pdf'] }], defaults: { capacity: 2 } });
    expect(m.version).toBe(1);
    expect(m.options[0]!.title).toBe('A');
    expect(m.surveyFiles).toEqual([]);
    expect(importManifestSchema.safeParse({ options: [{ title: 'A', capacity: 0 }] }).success).toBe(false);
    expect(importManifestSchema.safeParse({ survey: { accessCode: 'secret123' } }).success).toBe(false);
    expect(importManifestSchema.safeParse({ survey: { closesAt: '2027-01-31' } }).success).toBe(false);
  });
});

describe('CSV line numbers', () => {
  it('reports the source line, skipping blank lines and multi-line fields', () => {
    expect(() => parseOptionsCsv('title;capacity\n\nA;1\n"B\nb";x')).toThrow(/BAD_CAPACITY \(line 4\)/);
    expect(() => parseOptionsCsv('title;capacity\r\n\r\nA;1\r\n\r\nB;0')).toThrow(/BAD_CAPACITY \(line 5\)/);
  });
});
