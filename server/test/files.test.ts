import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client, createSurvey, createTestContext, json, openSurvey, studentClient, type TestCtx } from './helpers';
import { cleanupExpired, sweepOrphans } from '../src/jobs/maintenance';
import { etagMatches, sanitizeFilename, servesAsImage } from '../src/routes/files';
import { rewriteFileLinks } from '../src/rekey';

let ctx: TestCtx;
beforeEach(() => {
  ctx = createTestContext({ env: { FILE_MAX_MB: '2', FILE_WARN_MB: '1', SURVEY_MAX_MB: '3', SURVEY_WARN_MB: '1', MAX_FILES_PER_SURVEY: '4' } });
});
afterEach(() => ctx.close());

const PDF = new TextEncoder().encode('%PDF-1.4\n%fake pdf\n');

async function upload(admin: Client, slug: string, name: string, data: Uint8Array, headers: Record<string, string> = {}) {
  return admin.req('PUT', `/api/admin/${slug}/files`, data, { 'x-filename': encodeURIComponent(name), ...headers });
}

describe('uploads', () => {
  it('stores PDF (magic checked), markdown and other files, encrypted at rest', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const pdf = await json(await upload(admin, slug, 'Anleitung ä.pdf', PDF, { 'content-type': 'application/pdf' }));
    expect(pdf).toMatchObject({ filename: 'Anleitung ä.pdf', mime: 'application/pdf', kind: 'pdf', visibility: 'both' });
    const fake = await json(await upload(admin, slug, 'evil.pdf', new TextEncoder().encode('<html>'), { 'content-type': 'application/pdf' }));
    expect(fake).toMatchObject({ mime: 'application/octet-stream', kind: 'other' });
    const md = await json(await upload(admin, slug, 'info.md', new TextEncoder().encode('# Hi')));
    expect(md.kind).toBe('markdown');
    const row = ctx.deps.db.prepare('SELECT status, meta_enc FROM files WHERE uuid = ?').get(pdf.uuid) as any;
    expect(row.status).toBe('ready');
    expect(row.meta_enc).not.toContain('Anleitung');
    expect(existsSync(join(ctx.deps.filesDir, pdf.uuid))).toBe(true);
    // on disk: encrypted format, no plaintext; through the API: the original bytes
    const onDisk = readFileSync(join(ctx.deps.filesDir, pdf.uuid));
    expect(onDisk.subarray(0, 8).toString('latin1')).toBe('MATWAE1\n');
    expect(onDisk.includes(Buffer.from('%PDF-'))).toBe(false);
    const back = new Uint8Array(await (await admin.get(`/api/files/${pdf.uuid}`)).arrayBuffer());
    expect(Buffer.from(back).equals(Buffer.from(PDF))).toBe(true);
    expect(readdirSync(join(ctx.deps.filesDir, '.tmp'))).toEqual([]);
  });

  it('enforces size, count and survey quotas, requires Content-Length', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    const r = await upload(admin, slug, 'big.bin', big);
    expect(r.status).toBe(413);
    const ok = new Uint8Array(1024 * 1024 + 10);
    expect((await upload(admin, slug, 'a.bin', ok)).status).toBe(201);
    expect((await upload(admin, slug, 'b.bin', ok)).status).toBe(201);
    const q = await upload(admin, slug, 'c.bin', ok);
    expect(q.status).toBe(413);
    expect((await json(q)).error.code).toBe('QUOTA_EXCEEDED');
    expect((await upload(admin, slug, 'd.bin', new Uint8Array(10))).status).toBe(201);
    expect((await upload(admin, slug, 'e.bin', new Uint8Array(10))).status).toBe(201);
    expect((await upload(admin, slug, 'f.bin', new Uint8Array(10))).status).toBe(413); // 4 files max
    // lying Content-Length
    const second = await createSurvey(ctx);
    const lie = await second.admin.req('PUT', `/api/admin/${second.slug}/files`, new Uint8Array(100), { 'x-filename': 'x', 'content-length': '50' });
    expect(lie.status).toBe(400);
    expect((ctx.deps.db.prepare(`SELECT COUNT(*) AS n FROM files WHERE status = 'uploading'`).get() as any).n).toBe(0);
  });

  it('sanitises filenames', () => {
    expect(sanitizeFilename('..%2F..%2Fetc%2Fpasswd')).toBe('.._.._etc_passwd');
    expect(sanitizeFilename('a\r\nb.txt')).toBe('ab.txt');
    expect(sanitizeFilename('')).toBe('file');
    expect(sanitizeFilename('x'.repeat(300) + '.pdf')).toHaveLength(255);
  });
});

describe('download access matrix and headers', () => {
  it('serves by visibility and session; PDFs inline, others as sandboxed attachments', async () => {
    const { admin, slug } = await createSurvey(ctx);
    await openSurvey(admin, slug);
    const surveyFile = await json(await upload(admin, slug, 'info.pdf', PDF, { 'x-visibility': 'survey_page' }));
    const resultsFile = await json(await upload(admin, slug, 'page.html', new TextEncoder().encode('<script>alert(1)</script>'), { 'x-visibility': 'results' }));
    const anon = new Client(ctx);
    expect((await anon.get(`/api/files/${surveyFile.uuid}`)).status).toBe(404);
    const student = studentClient(ctx, slug);
    await student.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' });
    const pdfRes = await student.get(`/api/files/${surveyFile.uuid}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(pdfRes.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(pdfRes.headers.get('content-security-policy')).toBe("frame-ancestors 'self'");
    expect((await student.get(`/api/files/${surveyFile.uuid}?download=1`)).headers.get('content-disposition')).toMatch(/^attachment;/);
    // results file not visible before publishing
    expect((await student.get(`/api/files/${resultsFile.uuid}`)).status).toBe(404);
    const adminRes = await admin.get(`/api/files/${resultsFile.uuid}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(adminRes.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(adminRes.headers.get('content-security-policy')).toContain('sandbox');
    // missing on disk -> 410
    const { rmSync } = await import('node:fs');
    rmSync(join(ctx.deps.filesDir, surveyFile.uuid));
    expect((await student.get(`/api/files/${surveyFile.uuid}`)).status).toBe(410);
    expect((await student.get('/api/files/not-a-uuid')).status).toBe(404);
  });

  it('serves raster images (proven by magic bytes) inline, never SVG or a mere declared image type', async () => {
    const { admin, slug } = await createSurvey(ctx);
    await openSurvey(admin, slug);
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const WEBP = new TextEncoder().encode('RIFF\x00\x00\x00\x00WEBPVP8 ');
    const png = await json(await upload(admin, slug, 'bild.png', PNG));
    const webp = await json(await upload(admin, slug, 'bild', WEBP, { 'content-type': 'application/octet-stream' }));
    const svg = await json(await upload(admin, slug, 'x.svg', new TextEncoder().encode('<svg onload="alert(1)"/>'), { 'content-type': 'image/svg+xml' }));
    const fake = await json(await upload(admin, slug, 'fake.png', new TextEncoder().encode('<html>'), { 'content-type': 'image/png' }));
    const student = studentClient(ctx, slug);
    await student.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' });
    const r = await student.get(`/api/files/${png.uuid}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toBe('private, no-cache');
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
    expect(r.headers.get('etag')).toBe(`"${png.uuid}"`);
    // Revalidation: the access check still runs, an unchanged image answers 304.
    const again = await student.req('GET', `/api/files/${png.uuid}`, undefined, { 'if-none-match': `"${png.uuid}"` });
    expect(again.status).toBe(304);
    expect(again.headers.get('cache-control')).toBe('private, no-cache');
    const weak = await student.req('GET', `/api/files/${png.uuid}`, undefined, { 'if-none-match': `"other", W/"${png.uuid}"` });
    expect(weak.status).toBe(304);
    expect(etagMatches('*', '"x"')).toBe(true);
    expect(etagMatches('"a", "b"', '"x"')).toBe(false);
    expect(etagMatches(undefined, '"x"')).toBe(false);
    const outsider = await new Client(ctx).req('GET', `/api/files/${png.uuid}`, undefined, { 'if-none-match': `"${png.uuid}"` });
    expect(outsider.status).not.toBe(304);
    expect(outsider.status).toBeGreaterThanOrEqual(400);
    expect((await student.get(`/api/files/${png.uuid}?download=1`)).headers.get('content-disposition')).toMatch(/^attachment;/);
    expect((await student.get(`/api/files/${webp.uuid}`)).headers.get('content-type')).toBe('image/webp');
    for (const f of [svg, fake]) {
      const res = await student.get(`/api/files/${f.uuid}`);
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    }
  });

  it('only serves images inline whose type was proven at upload (not legacy declared types)', () => {
    expect(servesAsImage({ mime: 'image/png', sniffed: true })).toBe(true);
    expect(servesAsImage({ mime: 'image/png', sniffed: false })).toBe(false);
    expect(servesAsImage({ mime: 'image/svg+xml', sniffed: true })).toBe(false);
  });

  it('keeps embedded image links working when the survey is re-keyed', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const img = await json(await upload(admin, slug, 'bild.png', PNG));
    const before = await json(await admin.get(`/api/admin/${slug}`));
    const md = `Intro\n![Bild](/api/files/${img.uuid})`;
    expect((await admin.patch(`/api/admin/${slug}`, { rev: before.rev, descriptionMd: md })).status).toBeLessThan(300);
    const pid = before.projects[0].id;
    expect((await admin.patch(`/api/admin/${slug}/projects/${pid}`, { descriptionMd: md })).status).toBeLessThan(300);
    expect((await admin.post(`/api/admin/${slug}/rekey`)).status).toBe(200);
    const after = await json(await admin.get(`/api/admin/${slug}`));
    const moved = after.files[0].uuid;
    expect(moved).not.toBe(img.uuid);
    expect(after.descriptionMd).toBe(`Intro\n![Bild](/api/files/${moved})`);
    expect(after.projects[0].descriptionMd).toBe(`Intro\n![Bild](/api/files/${moved})`);
    expect((await admin.get(`/api/files/${moved}`)).headers.get('content-type')).toBe('image/png');
    expect(rewriteFileLinks('x /api/files/AAAAAAAA-0000-0000-0000-000000000000', new Map())).toBe('x /api/files/AAAAAAAA-0000-0000-0000-000000000000');
  });

  it('admin can move, rename and delete files', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const st = await json(await admin.get(`/api/admin/${slug}`));
    const f = await json(await upload(admin, slug, 'x.md', new TextEncoder().encode('x')));
    const moved = await json(await admin.patch(`/api/admin/${slug}/files/${f.uuid}`, { projectId: st.projects[0].id, filename: 'y.md', visibility: 'results' }));
    expect(moved).toMatchObject({ projectId: st.projects[0].id, filename: 'y.md', visibility: 'results' });
    expect((await admin.del(`/api/admin/${slug}/files/${f.uuid}`)).status).toBe(204);
    expect(existsSync(join(ctx.deps.filesDir, f.uuid))).toBe(false);
  });
});

describe('maintenance jobs', () => {
  it('deletes expired surveys with files and sessions', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const f = await json(await upload(admin, slug, 'x.md', new TextEncoder().encode('x')));
    const st = await json(await admin.get(`/api/admin/${slug}`));
    ctx.clock.t = st.expiresAt + 1;
    expect((await admin.get(`/api/admin/${slug}`)).status).toBe(404);
    expect(cleanupExpired(ctx.deps)).toBe(1);
    expect(existsSync(join(ctx.deps.filesDir, f.uuid))).toBe(false);
    expect((ctx.deps.db.prepare('SELECT COUNT(*) AS n FROM admin_sessions').get() as any).n).toBe(0);
  });

  it('sweeps orphaned files, temp files and stuck uploads older than 1h', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const keep = await json(await upload(admin, slug, 'keep.md', new TextEncoder().encode('x')));
    const orphan = randomUUID();
    const orphanPath = join(ctx.deps.filesDir, orphan);
    writeFileSync(orphanPath, 'x');
    const tmp = join(ctx.deps.filesDir, '.tmp', randomUUID());
    writeFileSync(tmp, 'x');
    const old = (ctx.clock.t - 2 * 3_600_000) / 1000;
    utimesSync(orphanPath, old, old);
    utimesSync(tmp, old, old);
    ctx.deps.db
      .prepare(
        `INSERT INTO files (uuid, survey_id, project_id, visibility, size, status, created_at, meta_enc, key_admin, key_survey, key_results)
         VALUES (?, (SELECT id FROM surveys LIMIT 1), NULL, 'both', 1, 'uploading', ?, '1.x', '1.x', '1.x', '1.x')`,
      )
      .run(randomUUID(), ctx.clock.t - 2 * 3_600_000);
    // files on disk are judged by real mtime; move our clock to real time for the sweep
    ctx.clock.t = Date.now();
    const res = sweepOrphans(ctx.deps);
    expect(res).toEqual({ files: 1, tmp: 1, rows: 1 });
    expect(existsSync(join(ctx.deps.filesDir, keep.uuid))).toBe(true);
    expect(existsSync(orphanPath)).toBe(false);
  });
});
