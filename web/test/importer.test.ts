// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { PublicConfigDto } from '@matwa/shared';
import { ApiError } from '../src/lib/api';
import {
  canSwitchLayout,
  decodeText,
  fixName,
  importIntoSurvey,
  ImportError,
  includedFiles,
  isJunk,
  planFromZip,
  readZip,
  uploadJobs,
  validatePlan,
} from '../src/lib/importer';

const apiMock = vi.hoisted(() => ({ post: vi.fn(), uploadFile: vi.fn() }));
vi.mock('../src/lib/api', async (orig) => {
  const mod = await orig<typeof import('../src/lib/api')>();
  return { ...mod, api: { ...mod.api, post: apiMock.post }, uploadFile: apiMock.uploadFile };
});

const PDF = strToU8('%PDF-1.4 test');
const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])));
const plan = (files: Record<string, string | Uint8Array>) => {
  const { files: f, root } = readZip(zip(files));
  return planFromZip(f, root);
};

const limits: PublicConfigDto['limits'] = {
  fileWarnBytes: 10_000,
  fileMaxBytes: 50_000,
  surveyWarnBytes: 60_000,
  surveyMaxBytes: 100_000,
  maxExpiryDays: 365,
  maxProjects: 200,
  maxFilesPerSurvey: 5,
};

describe('importer', () => {
  it('maps a Moodle folder ZIP to one option per folder', () => {
    const p = plan({
      'Seminar WS26/Topic A/brief.pdf': PDF,
      'Seminar WS26/Topic A/description.md': '# About A',
      'Seminar WS26/Topic A/extra/slides.pdf': PDF,
      'Seminar WS26/Topic_B/notes.md': 'notes',
      'Seminar WS26/overview.pdf': PDF,
      'Seminar WS26/.DS_Store': 'x',
      '__MACOSX/Seminar WS26/._overview.pdf': 'x',
    });
    expect(p.source).toBe('folders');
    expect(p.surveyTitle).toBe('Seminar WS26');
    expect(p.options.map((o) => o.title)).toEqual(['Topic A', 'Topic B']);
    expect(p.options[0]!.descriptionMd).toBe('# About A');
    expect(p.options[0]!.files.map((f) => f.path)).toEqual(['Topic A/brief.pdf', 'Topic A/extra/slides.pdf']);
    expect(p.options[1]!.files.map((f) => f.name)).toEqual(['notes.md']);
    expect(p.surveyFiles.map((f) => f.path)).toEqual(['overview.pdf']);
  });

  it('maps a flat Artemis ZIP to one option per file', () => {
    const p = plan({
      'Abgabe_Lastenheft-nilssamuel-12153513.pdf': PDF,
      'Abgabe_Lastenheft-annamaria-12153514.pdf': PDF,
      'Abgabe_Lastenheft-tomk-12153600.pdf': PDF,
    });
    expect(p.source).toBe('flat');
    expect(p.options.map((o) => o.title)).toEqual(['annamaria', 'nilssamuel', 'tomk']);
    expect(p.options.every((o) => o.files.length === 1)).toBe(true);
    expect(p.surveyFiles).toEqual([]);
  });

  it('follows survey.json inside the ZIP', () => {
    const manifest = {
      survey: { title: 'From manifest', maxRank: 2 },
      defaults: { capacity: 4, visibility: 'survey_page' },
      options: [
        { title: 'One', files: ['a/one.pdf', 'missing.pdf'] },
        { title: 'Two', capacity: 1, files: ['b'] },
      ],
      surveyFiles: [{ path: 'intro.md' }],
    };
    const p = plan({ 'survey.json': JSON.stringify(manifest), 'a/one.pdf': PDF, 'b/x.pdf': PDF, 'b/y.pdf': PDF, 'intro.md': '#', 'junk.txt': 'x' });
    expect(p.source).toBe('manifest');
    expect(p.surveyTitle).toBe('From manifest');
    expect(p.survey?.maxRank).toBe(2);
    expect(p.visibility).toBe('survey_page');
    expect(p.options.map((o) => [o.title, o.capacity, o.files.map((f) => f.path)])).toEqual([
      ['One', 4, ['a/one.pdf']],
      ['Two', 1, ['b/x.pdf', 'b/y.pdf']],
    ]);
    expect(p.surveyFiles.map((f) => f.path)).toEqual(['intro.md']);
    expect(p.warnings.map((w) => w.key)).toEqual(['import.warn.missingFile', 'import.warn.unreferenced']);
  });

  it('follows options.csv inside the ZIP', () => {
    const p = plan({ 'options.csv': 'title;capacity;files\nA;2;a.pdf\nB;;', 'a.pdf': PDF });
    expect(p.options.map((o) => [o.title, o.capacity, o.files.length])).toEqual([
      ['A', 2, 1],
      ['B', 1, 0],
    ]);
  });

  it('reports broken input', () => {
    expect(() => readZip(strToU8('not a zip'))).toThrow(ImportError);
    expect(() => plan({ 'survey.json': '{' })).toThrow(/import.err.badJson/);
    expect(() => plan({ 'survey.json': JSON.stringify({ options: [{ title: '' }] }) })).toThrow(/import.err.badManifest/);
  });

  it('validates against server limits', () => {
    const files = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`f${i}.pdf`, PDF]));
    const p = plan(files);
    expect(validatePlan(p, limits).errors.map((e) => e.key)).toEqual(['import.err.tooManyFiles']);
    p.options[0]!.files[0]!.include = false;
    expect(validatePlan(p, limits).errors).toEqual([]);
    expect(validatePlan(p, limits, { projects: 199, files: 0, bytes: 0 }).errors.map((e) => e.key)).toEqual(['import.err.tooManyOptions']);
    const big = plan({ 'a.pdf': new Uint8Array(60_000), 'b.exe': PDF });
    expect(validatePlan(big, limits).errors.map((e) => e.key)).toEqual(['import.err.fileTooLarge']);
    expect(validatePlan(big, limits).warnings.map((e) => e.key)).toContain('import.warn.unusualTypes');
    for (const o of big.options) o.include = false;
    expect(validatePlan(big, limits).errors.map((e) => e.key)).toEqual(['import.err.noOptions']);
  });

  it('builds upload jobs only for included options and files', () => {
    const p = plan({ 'A/1.pdf': PDF, 'B/2.pdf': PDF, 'C/3.pdf': PDF, 'root.pdf': PDF });
    p.options[1]!.include = false;
    expect(includedFiles(p)).toHaveLength(3);
    expect(uploadJobs(p, [10, 30]).map((j) => [j.file.path, j.projectId])).toEqual([
      ['A/1.pdf', 10],
      ['C/3.pdf', 30],
      ['root.pdf', null],
    ]);
  });

  it('cleans names', () => {
    expect(isJunk('__MACOSX/a')).toBe(true);
    expect(isJunk('a/Thumbs.db')).toBe(true);
    expect(isJunk('a/b.pdf')).toBe(false);
    expect(fixName('ThemaÃ¼.pdf')).toBe('Themaü.pdf');
    expect(fixName('Café.pdf')).toBe('Café.pdf');
  });

  it('treats a ZIP with a single folder of files as one project', () => {
    const { files, root } = readZip(zip({ 'Topic A/brief.pdf': PDF, 'Topic A/slides.pdf': PDF }));
    expect(root).toBeUndefined();
    const p = planFromZip(files, root);
    expect(p.source).toBe('folders');
    expect(p.options.map((o) => [o.title, o.files.length])).toEqual([['Topic A', 2]]);
    expect(canSwitchLayout(files, root)).toBe(true);
    const flat = planFromZip(files, root, 'flat');
    expect(flat.options.map((o) => o.title)).toEqual(['brief', 'slides']);
  });

  it('can switch an unwrapped flat ZIP to one project for the wrapper folder', () => {
    const { files, root } = readZip(zip({ 'Seminar/a/1.pdf': PDF, 'Seminar/b.pdf': PDF }));
    expect(root).toBe('Seminar');
    expect(planFromZip(files, root).options.map((o) => o.title)).toEqual(['a']);
    const flat = planFromZip(files, root, 'flat');
    expect(flat.options.map((o) => o.files[0]!.path)).toEqual(['a/1.pdf', 'b.pdf']);
  });

  it('keeps per-file visibility of survey files from survey.json', () => {
    const manifest = { defaults: { visibility: 'both' }, options: [{ title: 'A' }], surveyFiles: [{ path: 'o.pdf', visibility: 'survey_page' }, { path: 'p.pdf' }] };
    const p = plan({ 'survey.json': JSON.stringify(manifest), 'o.pdf': PDF, 'p.pdf': PDF });
    expect(p.surveyFiles.map((f) => f.visibility)).toEqual(['survey_page', undefined]);
  });

  it('rejects invalid capacities', () => {
    const p = plan({ 'a.pdf': PDF, 'b.pdf': PDF });
    p.options[0]!.capacity = 1.5;
    p.options[1]!.capacity = 2000;
    expect(validatePlan(p, limits).errors.map((e) => [e.key, e.params?.title])).toEqual([
      ['import.err.badCapacity', 'a'],
      ['import.err.badCapacity', 'b'],
    ]);
  });

  it('decodes Windows-1252 CSV from Excel', () => {
    const latin = Uint8Array.from([0x4b, 0xfc, 0x6e, 0x73, 0x74, 0x6c, 0x69, 0x63, 0x68]); // "Künstlich"
    expect(decodeText(latin)).toBe('Künstlich');
    expect(decodeText(strToU8('\uFEFFKünstlich'))).toBe('Künstlich');
    const p = plan({ 'options.csv': Uint8Array.from([...strToU8('title\n'), ...latin]) });
    expect(p.options[0]!.title).toBe('Künstlich');
  });

  it('formats schema errors as path and message', () => {
    expect(() => plan({ 'options.csv': `title\n${'x'.repeat(250)}` })).not.toThrow();
    try {
      plan({ 'survey.json': JSON.stringify({ options: [{ title: 'A', capacity: 0 }] }) });
      expect.unreachable();
    } catch (e) {
      expect((e as ImportError).msg).toMatchObject({ key: 'import.err.badManifest', params: { path: 'options.0.capacity' } });
    }
  });
});

describe('importIntoSurvey', () => {
  beforeEach(() => {
    apiMock.post.mockReset();
    apiMock.uploadFile.mockReset().mockResolvedValue({});
  });

  it("uploads each project's files right after creating it and stops at the first failure", async () => {
    let next = 1;
    apiMock.post.mockImplementation(async (_path: string, body: { title: string }) => {
      if (body.title === 'C') throw new ApiError(429, 'QUOTA_EXCEEDED', 'quota');
      return { id: next++ };
    });
    const p = plan({ 'A/1.pdf': PDF, 'B/2.pdf': PDF, 'C/3.pdf': PDF, 'D/4.pdf': PDF, 'root.pdf': PDF });
    const r = await importIntoSurvey('slug', p, () => {});
    expect(r).toEqual({ created: 2, total: 4, stopped: { title: 'C', code: 'QUOTA_EXCEEDED' }, failed: [] });
    expect(apiMock.uploadFile.mock.calls.map((c) => [(c[1] as File).name, c[2].projectId])).toEqual([
      ['1.pdf', 1],
      ['2.pdf', 2],
    ]);
  });

  it('uses per-file visibility and reports failed uploads', async () => {
    apiMock.post.mockResolvedValue({ id: 7 });
    apiMock.uploadFile.mockImplementation(async (_slug: string, f: File) => {
      if (f.name === 'bad.pdf') throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'big');
    });
    const manifest = { defaults: { visibility: 'results' }, options: [{ title: 'A', files: ['bad.pdf'] }], surveyFiles: [{ path: 'o.pdf', visibility: 'survey_page' }] };
    const p = plan({ 'survey.json': JSON.stringify(manifest), 'bad.pdf': PDF, 'o.pdf': PDF });
    const r = await importIntoSurvey('slug', p, () => {});
    expect(r.failed).toEqual([{ name: 'bad.pdf', code: 'PAYLOAD_TOO_LARGE' }]);
    expect(apiMock.uploadFile.mock.calls.map((c) => [(c[1] as File).name, c[2]])).toEqual([
      ['bad.pdf', { visibility: 'results', projectId: 7 }],
      ['o.pdf', { visibility: 'survey_page', projectId: null }],
    ]);
  });
  it('drops links to uploaded files of the exporting survey', () => {
    const u = '123e4567-e89b-42d3-a456-426614174000';
    const p = plan({
      'survey.json': JSON.stringify({
        version: 1,
        survey: { title: 'T', descriptionMd: `Intro ![a](/api/files/${u})` },
        options: [{ title: 'A', descriptionMd: `See [brief](/api/files/${u})` }],
        surveyFiles: [],
      }),
    });
    expect(p.options[0]!.descriptionMd).toBe('See brief');
    expect(p.survey?.descriptionMd).toBe('Intro ');
  });
});
