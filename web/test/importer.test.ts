// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { PublicConfigDto } from '@matwa/shared';
import { fixName, ImportError, includedFiles, isJunk, planFromZip, readZip, uploadJobs, validatePlan } from '../src/lib/importer';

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
});
