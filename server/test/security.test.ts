/**
 * The two threats this suite guards against:
 *  1. URL / code / PIN protection must not be bypassable, including for file attachments.
 *  2. Someone with shell access to the server (database, files, backups) must not be able to read survey data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { normalizeName } from '@matwa/shared';
import { DecryptError, decryptStream, encryptFileSync, encryptStream, nameTag, open, randomKey } from '../src/crypto';
import { loadDump } from '../src/db/dump';
import { openDb } from '../src/db/open';
import { purgePlaintextBackups } from '../src/jobs/maintenance';
import { adminKeys, unwrapAdminKey, type SurveyRow } from '../src/vault';
import {
  Client,
  createSurvey,
  createTestContext,
  json,
  openSurvey,
  resultsClient,
  studentClient,
  studentSubmit,
  type TestCtx,
} from './helpers';

let ctx: TestCtx;
beforeEach(() => {
  ctx = createTestContext();
});
afterEach(() => ctx.close());

const enc = (s: string) => new TextEncoder().encode(s);
const upload = (admin: Client, slug: string, name: string, data: Uint8Array, headers: Record<string, string> = {}) =>
  admin.req('PUT', `/api/admin/${slug}/files`, data, { 'x-filename': encodeURIComponent(name), ...headers });

/** Every byte an operator could read: database, WAL, uploaded files, backups. */
function everythingOnDisk(dir: string): Buffer {
  const parts: Buffer[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, name.name);
      if (name.isDirectory()) walk(p);
      else parts.push(readFileSync(p));
    }
  };
  walk(dir);
  return Buffer.concat(parts);
}

async function populated() {
  const created = await createSurvey(ctx, {
    title: 'Geheimseminar Quantenkryptografie',
    descriptionMd: 'Vertrauliche Beschreibung XYZZY',
    accessCode: 'ZUGANG-4711',
    resultsMode: 'code',
    resultsCode: 'ERGEBNIS-0815',
    projects: [
      { title: 'Projekt Kolibri', descriptionMd: 'Beschreibung Kolibri', capacity: 2 },
      { title: 'Projekt Albatros', descriptionMd: 'Beschreibung Albatros', capacity: 2 },
    ],
  });
  const { admin, slug } = created;
  await openSurvey(admin, slug);
  const st = await json(await admin.get(`/api/admin/${slug}`));
  const [k, a] = st.projects.map((p: any) => p.id);
  await upload(admin, slug, 'Vertrag-Kolibri.pdf', enc('%PDF-1.4 Geheimer Vertragstext QWERTZ'), { 'x-visibility': 'both', 'x-project-id': String(k) });
  await upload(admin, slug, 'Notenliste.md', enc('# Noten Mustermann 1,0'), { 'x-visibility': 'results' });
  const s = studentClient(ctx, slug);
  expect((await s.post(`/api/s/${slug}/unlock`, { code: 'ZUGANG-4711' })).status).toBe(204);
  expect((await s.post(`/api/s/${slug}/submissions`, { name: 'Wilhelmina Zabrocki', ranking: [k, a], comment: 'Kommentar Pfefferminz' })).status).toBe(201);
  await admin.post(`/api/admin/${slug}/submissions`, { name: 'Bartholomäus Quast', ranking: [a, k], comment: null });
  await admin.post(`/api/admin/${slug}/transition`, { to: 'closed' });
  const inst = await json(await admin.post(`/api/admin/${slug}/instance`, {}));
  const assignments = (Object.values(inst.studentMap) as number[]).map((sid, i) => ({ submissionId: sid, projectId: i ? a : k }));
  const alloc = await json(
    await admin.post(`/api/admin/${slug}/allocations`, {
      instanceHash: inst.instanceHash,
      seed: inst.seed,
      algorithm: 'manual',
      source: 'manual',
      label: 'Variante Rhabarber',
      assignments,
    }),
  );
  expect((await admin.post(`/api/admin/${slug}/publish`, { allocationId: alloc.id })).status).toBe(200);
  return { ...created, k, a };
}

const SECRETS = [
  'Geheimseminar',
  'XYZZY',
  'ZUGANG-4711',
  'ERGEBNIS-0815',
  'Kolibri',
  'Albatros',
  'Vertrag',
  'QWERTZ',
  'Mustermann',
  'Notenliste',
  'Wilhelmina',
  'Zabrocki',
  'Pfefferminz',
  'Bartholom',
  'Rhabarber',
];

describe('threat 2: server access does not reveal survey data', () => {
  it('no plaintext in the database, WAL, files or backups', async () => {
    const { slug, adminToken, studentLinkKey, resultsLinkKey } = await populated();
    ctx.deps.db.prepare('VACUUM INTO ?').run(join(ctx.dir, 'backups', 'manual-test.db'));
    const disk = everythingOnDisk(ctx.dir);
    for (const s of [...SECRETS, adminToken, studentLinkKey, resultsLinkKey]) {
      expect(disk.includes(Buffer.from(s, 'utf8')), `"${s}" readable on disk`).toBe(false);
    }
    // slug and structure are not secret; they are what the operator sees
    expect(disk.includes(Buffer.from(slug))).toBe(true);
  });

  it('the database alone gives no key: session hashes are not cookies and the admin wrap needs the token', async () => {
    const { admin, slug } = await populated();
    const row = ctx.deps.db.prepare('SELECT token_hash FROM admin_sessions').get() as { token_hash: string };
    const forged = new Client(ctx);
    forged.cookies.set(`adm-${slug}`, row.token_hash);
    expect((await forged.get(`/api/admin/${slug}`)).status).toBe(401);
    const survey = ctx.deps.db.prepare(`SELECT kdf_salt, admin_wrap FROM surveys WHERE slug = ?`).get(slug) as SurveyRow;
    expect(unwrapAdminKey(survey, 'x'.repeat(43))).toBeNull();
    expect((await admin.get(`/api/admin/${slug}`)).status).toBe(200);
  });

  it('students hold the survey key but cannot open other submissions (sealed to the admin)', async () => {
    const { slug, adminToken } = await populated();
    const survey = ctx.deps.db.prepare(`SELECT kdf_salt, admin_wrap, ks_wrap_admin, kr_wrap_admin FROM surveys WHERE slug = ?`).get(slug) as SurveyRow;
    const { ks } = adminKeys(survey, unwrapAdminKey(survey, adminToken)!);
    const sub = ctx.deps.db.prepare('SELECT data_enc FROM submissions LIMIT 1').get() as { data_enc: string };
    expect(() => open(ks, sub.data_enc, 'submission')).toThrow(DecryptError);
  });

  it('upgrading a plaintext v1 installation encrypts uploaded files and keeps them downloadable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matwa-upgrade-'));
    try {
      const db = openDb(join(dir, 'app.db'));
      loadDump(db, readFileSync(new URL('./fixtures/db/v1.sql', import.meta.url), 'utf8'));
      const files = db.prepare(`SELECT uuid FROM files WHERE status = 'ready'`).all() as { uuid: string }[];
      db.close();
      expect(files.length).toBeGreaterThan(0);
      const { mkdirSync } = await import('node:fs');
      mkdirSync(join(dir, 'files', '.tmp'), { recursive: true });
      const big = Buffer.alloc(200_000, 'Klartext-Inhalt ');
      for (const f of files) writeFileSync(join(dir, 'files', f.uuid), big);
      // Plaintext left behind by an interrupted earlier start is shredded.
      writeFileSync(join(dir, 'files', '.tmp', 'plain-leftover'), 'Klartext-Inhalt');

      const up = createTestContext({ dir });
      try {
        for (const f of files) {
          const raw = readFileSync(join(dir, 'files', f.uuid));
          expect(raw.subarray(0, 8).toString('latin1')).toBe('MATWAE1\n');
          expect(raw.includes(Buffer.from('Klartext-Inhalt'))).toBe(false);
        }
        const expected = JSON.parse(readFileSync(new URL('./fixtures/db/v1.expect.json', import.meta.url), 'utf8'));
        up.clock.t = expected.now;
        const cr = expected.credentials.find((x: any) => !x.expired && x.slug === 'tc7bzi96sz') ?? expected.credentials[1];
        const admin = new Client(up, '198.51.100.250');
        expect((await admin.post(`/api/admin/${cr.slug}/session`, { token: cr.adminToken, pin: cr.pin })).status).toBe(204);
        const st = await json(await admin.get(`/api/admin/${cr.slug}`));
        for (const f of st.files) {
          const body = Buffer.from(await (await admin.get(`/api/files/${f.uuid}`)).arrayBuffer());
          expect(body.equals(big)).toBe(true);
        }
        expect(up.deps.db.prepare('SELECT COUNT(*) AS n FROM file_encryption_queue').get()).toEqual({ n: 0 });
        expect(readdirSync(join(dir, 'files', '.tmp')).filter((f) => f.startsWith('plain-'))).toEqual([]);

        // Keys made during the upgrade are flagged until the survey is re-encrypted.
        expect(st.keysFromUpgrade).toBe(true);
        const rk = await admin.post(`/api/admin/${cr.slug}/rekey`);
        expect(rk.status).toBe(200);
        const after = await json(await admin.get(`/api/admin/${cr.slug}`));
        expect(after.keysFromUpgrade).toBe(false);
        expect(after.legacyLinks).toEqual({ student: false, results: false });
        expect(after.submissions ?? null).toEqual(st.submissions ?? null);
        for (const f of after.files) {
          const body = Buffer.from(await (await admin.get(`/api/files/${f.uuid}`)).arrayBuffer());
          expect(body.equals(big)).toBe(true);
        }
        expect(after.files.map((f: any) => f.filename).sort()).toEqual(st.files.map((f: any) => f.filename).sort());
      } finally {
        up.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('purges backups written before the encryption upgrade after the grace period', () => {
    const backups = join(ctx.dir, 'backups');
    const old = join(backups, 'pre-v1-to-v2-x.db');
    const recent = join(backups, 'daily-new.db');
    writeFileSync(old, 'plaintext');
    writeFileSync(recent, 'ciphertext');
    const encryptedAt = Number((ctx.deps.db.prepare(`SELECT value FROM meta WHERE key = 'encrypted_at'`).get() as { value: string }).value);
    // a fresh install records no plaintext backups
    expect(purgePlaintextBackups(ctx.deps.db, backups, encryptedAt + 8 * 86_400_000, 0)).toEqual([]);
    ctx.deps.db.prepare(`UPDATE meta SET value = ? WHERE key = 'plaintext_backups'`).run(JSON.stringify(['pre-v1-to-v2-x.db', '../app.db']));
    expect(purgePlaintextBackups(ctx.deps.db, backups, encryptedAt + 1000, 7 * 86_400_000)).toEqual([]);
    expect(purgePlaintextBackups(ctx.deps.db, backups, encryptedAt + 8 * 86_400_000, 7 * 86_400_000)).toEqual(['pre-v1-to-v2-x.db']);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });
});

describe('threat 1: links, codes and PINs cannot be bypassed', () => {
  it('the student link key is required in addition to the access code', async () => {
    const { slug, studentLinkKey } = await createSurvey(ctx);
    const noKey = new Client(ctx, '203.0.113.10');
    const info = await json(await noKey.get(`/api/s/${slug}`));
    expect(info).toMatchObject({ title: null, linkStatus: 'invalid', unlocked: false });
    expect((await noKey.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' })).status).toBe(401);
    const wrongKey = new Client(ctx, '203.0.113.11', 'A'.repeat(43));
    expect((await wrongKey.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' })).status).toBe(401);
    const good = new Client(ctx, '203.0.113.12', studentLinkKey);
    expect(await json(await good.get(`/api/s/${slug}`))).toMatchObject({ title: 'Projektseminar WS26', linkStatus: 'ok', unlocked: false });
    expect((await good.post(`/api/s/${slug}/unlock`, { code: 'WRONG-CODE' })).status).toBe(401);
    expect((await good.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' })).status).toBe(204);
  });

  it('file access matrix: anonymous, other survey, student (draft, withdrawn), results (before/after publish, code)', async () => {
    const { admin, slug, k, a } = await populated();
    const st = await json(await admin.get(`/api/admin/${slug}`));
    const projectFile = st.files.find((f: any) => f.filename === 'Vertrag-Kolibri.pdf').uuid;
    const resultsFile = st.files.find((f: any) => f.filename === 'Notenliste.md').uuid;

    // anonymous and wrong-survey sessions get nothing
    expect((await new Client(ctx).get(`/api/files/${projectFile}`)).status).toBe(404);
    const other = await createSurvey(ctx);
    const otherStudent = studentClient(ctx, other.slug, '203.0.113.20');
    await otherStudent.post(`/api/s/${other.slug}/unlock`, { code: 'STUDENT1' });
    expect((await otherStudent.get(`/api/files/${projectFile}`)).status).toBe(404);
    expect((await other.admin.get(`/api/files/${projectFile}`)).status).toBe(404);

    // student: project file yes, results-only file no
    const s = studentClient(ctx, slug, '203.0.113.21');
    await s.post(`/api/s/${slug}/unlock`, { code: 'ZUGANG-4711' });
    expect((await s.get(`/api/files/${projectFile}`)).status).toBe(200);
    expect((await s.get(`/api/files/${resultsFile}`)).status).toBe(404);
    // withdrawn project: its files disappear for students
    await admin.patch(`/api/admin/${slug}/projects/${k}`, { withdrawn: true });
    expect((await s.get(`/api/files/${projectFile}`)).status).toBe(404);
    expect((await admin.get(`/api/files/${projectFile}`)).status).toBe(200);
    await admin.patch(`/api/admin/${slug}/projects/${k}`, { withdrawn: false });
    void a;

    // results: link key alone is not enough in code mode; key + code unlocks results files
    const rNoCode = resultsClient(ctx, slug, '203.0.113.22');
    expect((await rNoCode.post(`/api/r/${slug}/unlock`, {})).status).toBe(401);
    expect((await rNoCode.get(`/api/files/${resultsFile}`)).status).toBe(404);
    const rNoKey = new Client(ctx, '203.0.113.23');
    expect((await rNoKey.post(`/api/r/${slug}/unlock`, { code: 'ERGEBNIS-0815' })).status).toBe(401);
    const r = resultsClient(ctx, slug, '203.0.113.24');
    expect((await r.post(`/api/r/${slug}/unlock`, { code: 'ERGEBNIS-0815' })).status).toBe(204);
    expect((await r.get(`/api/files/${resultsFile}`)).status).toBe(200);
    expect(await (await r.get(`/api/files/${resultsFile}`)).text()).toBe('# Noten Mustermann 1,0');
    // a results session cannot open survey-page-only files
    const surveyOnly = await json(await upload(admin, slug, 'nur-umfrage.md', enc('x'), { 'x-visibility': 'survey_page' }));
    expect((await r.get(`/api/files/${surveyOnly.uuid}`)).status).toBe(404);
    // unpublishing closes results files again
    await admin.post(`/api/admin/${slug}/unpublish`);
    expect((await r.get(`/api/files/${resultsFile}`)).status).toBe(404);
  });

  it('student project files are hidden while the survey is a draft', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const st = await json(await admin.get(`/api/admin/${slug}`));
    const pf = await json(await upload(admin, slug, 'p.md', enc('x'), { 'x-visibility': 'survey_page', 'x-project-id': String(st.projects[0].id) }));
    const sf = await json(await upload(admin, slug, 's.md', enc('y'), { 'x-visibility': 'survey_page' }));
    const s = studentClient(ctx, slug);
    await s.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' });
    expect((await s.get(`/api/files/${pf.uuid}`)).status).toBe(404);
    expect((await s.get(`/api/files/${sf.uuid}`)).status).toBe(200);
    await openSurvey(admin, slug);
    expect((await s.get(`/api/files/${pf.uuid}`)).status).toBe(200);
  });

  it('rotating a link key invalidates the old link and its sessions', async () => {
    const { admin, slug, studentLinkKey } = await createSurvey(ctx);
    const s = studentClient(ctx, slug);
    await s.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' });
    expect((await s.get(`/api/s/${slug}/survey`)).status).toBe(200);
    const st = await json(await admin.post(`/api/admin/${slug}/links/rotate`, { target: 'student' }));
    expect(st.studentLinkKey).not.toBe(studentLinkKey);
    expect((await s.get(`/api/s/${slug}/survey`)).status).toBe(401);
    expect((await s.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' })).status).toBe(401);
    const fresh = new Client(ctx, '203.0.113.30', st.studentLinkKey);
    expect((await fresh.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' })).status).toBe(204);
  });

  it('changing the access code requires the new code and keeps the link', async () => {
    const { admin, slug } = await createSurvey(ctx);
    const st = await json(await admin.get(`/api/admin/${slug}`));
    await admin.patch(`/api/admin/${slug}`, { rev: st.rev, accessCode: 'NEUER-CODE' });
    const s = studentClient(ctx, slug);
    expect((await s.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' })).status).toBe(401);
    expect((await s.post(`/api/s/${slug}/unlock`, { code: 'NEUER-CODE' })).status).toBe(204);
    const after = await json(await admin.get(`/api/admin/${slug}`));
    expect(after.accessCode).toBe('NEUER-CODE');
  });

  it('private results stay private even with link key and a results session', async () => {
    const { admin, slug } = await createSurvey(ctx, { resultsMode: 'private', resultsCode: null });
    await openSurvey(admin, slug);
    const st = await json(await admin.get(`/api/admin/${slug}`));
    await studentSubmit(ctx, slug, 'Anna', [st.projects[0].id, st.projects[1].id]);
    await admin.post(`/api/admin/${slug}/transition`, { to: 'closed' });
    const inst = await json(await admin.post(`/api/admin/${slug}/instance`, {}));
    const alloc = await json(
      await admin.post(`/api/admin/${slug}/allocations`, {
        instanceHash: inst.instanceHash,
        seed: inst.seed,
        algorithm: 'x',
        source: 'manual',
        assignments: (Object.values(inst.studentMap) as number[]).map((sid) => ({ submissionId: sid, projectId: null })),
      }),
    );
    await admin.post(`/api/admin/${slug}/publish`, { allocationId: alloc.id });
    const r = resultsClient(ctx, slug);
    expect((await r.post(`/api/r/${slug}/unlock`, {})).status).toBe(404);
    expect((await r.get(`/api/r/${slug}/results`)).status).toBe(404);
  });
});

describe('file encryption format', () => {
  async function roundTrip(data: Buffer): Promise<Buffer> {
    const key = randomKey();
    const encChunks: Buffer[] = [];
    await pipeline(Readable.from([data]), encryptStream(key), async function* (src) {
      for await (const c of src) encChunks.push(c as Buffer);
    });
    const encrypted = Buffer.concat(encChunks);
    const out: Buffer[] = [];
    await pipeline(Readable.from([encrypted]), decryptStream(key), async function* (src) {
      for await (const c of src) out.push(c as Buffer);
    });
    return Buffer.concat(out);
  }

  it.each([0, 1, 65535, 65536, 65537, 3 * 65536, 200_001])('round-trips %i bytes', async (n) => {
    const data = Buffer.alloc(n, 7);
    expect((await roundTrip(data)).equals(data)).toBe(true);
  });

  it('stream and sync encryption produce compatible files; truncation and tampering are detected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matwa-enc-'));
    try {
      const key = randomKey();
      const data = Buffer.alloc(3 * 65536, 3);
      writeFileSync(join(dir, 'p'), data);
      encryptFileSync(join(dir, 'p'), join(dir, 'c'), key);
      const encrypted = readFileSync(join(dir, 'c'));
      const decrypt = async (buf: Buffer) => {
        const out: Buffer[] = [];
        await pipeline(Readable.from([buf]), decryptStream(key), async function* (src) {
          for await (const c of src) out.push(c as Buffer);
        });
        return Buffer.concat(out);
      };
      expect((await decrypt(encrypted)).equals(data)).toBe(true);
      // drop the final chunk: the previous chunk is not marked final, so decryption must fail
      await expect(decrypt(encrypted.subarray(0, 8 + 2 * (65536 + 16)))).rejects.toBeInstanceOf(DecryptError);
      const flipped = Buffer.from(encrypted);
      flipped[100] = flipped[100]! ^ 1;
      await expect(decrypt(flipped)).rejects.toBeInstanceOf(DecryptError);
      await expect(decrypt(encrypted.subarray(8))).rejects.toBeInstanceOf(DecryptError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('re-encryption with new keys', () => {
  it('replaces every key: old links, codes, sessions and database copies stop working; the data survives', async () => {
    const { admin, slug, adminToken, pin, studentLinkKey, resultsLinkKey } = await populated();
    const before = await json(await admin.get(`/api/admin/${slug}`));
    expect(before.keysFromUpgrade).toBe(false);
    const subsBefore = await json(await admin.get(`/api/admin/${slug}/submissions`));
    const student = studentClient(ctx, slug);
    expect((await student.post(`/api/s/${slug}/unlock`, { code: 'ZUGANG-4711' })).status).toBe(204);
    const results = resultsClient(ctx, slug);
    expect((await results.post(`/api/r/${slug}/unlock`, { code: 'ERGEBNIS-0815' })).status).toBe(204);
    const oldRow = ctx.deps.db.prepare('SELECT * FROM surveys WHERE slug = ?').get(slug) as SurveyRow;
    const oldUuids = before.files.map((f: any) => f.uuid);
    const pdfBefore = Buffer.from(await (await admin.get(`/api/files/${before.files.find((f: any) => f.filename.endsWith('.pdf')).uuid}`)).arrayBuffer());

    const rk = await admin.post(`/api/admin/${slug}/rekey`);
    expect(rk.status).toBe(200);
    const creds = await json(rk);
    expect(creds.adminToken).not.toBe(adminToken);

    // The caller keeps working with a new session; every other session and credential is gone.
    const after = await json(await admin.get(`/api/admin/${slug}`));
    expect(after.studentLinkKey).not.toBe(studentLinkKey);
    expect(after.resultsLinkKey).not.toBe(resultsLinkKey);
    expect(after.accessCode).toBe('ZUGANG-4711');
    expect(await json(await admin.get(`/api/admin/${slug}/submissions`))).toEqual(subsBefore);
    expect((await student.get(`/api/s/${slug}/survey`)).status).toBe(401);
    expect((await results.get(`/api/r/${slug}/results`)).status).toBe(401);
    const fresh = new Client(ctx, '198.51.100.7');
    expect((await fresh.post(`/api/admin/${slug}/session`, { token: adminToken, pin })).status).toBe(401);
    expect((await fresh.post(`/api/admin/${slug}/session`, { token: creds.adminToken, pin: creds.pin })).status).toBe(204);
    const oldLink = new Client(ctx, '198.51.100.8', studentLinkKey);
    expect((await oldLink.post(`/api/s/${slug}/unlock`, { code: 'ZUGANG-4711' })).status).toBe(401);
    const newLink = new Client(ctx, '198.51.100.9', after.studentLinkKey);
    expect((await newLink.post(`/api/s/${slug}/unlock`, { code: 'ZUGANG-4711' })).status).toBe(204);

    // Files were re-encrypted under new names; the old ciphertext is gone and the old admin key opens nothing.
    for (const u of oldUuids) expect(existsSync(join(ctx.deps.filesDir, u))).toBe(false);
    const pdf = after.files.find((f: any) => f.filename.endsWith('.pdf'));
    expect(Buffer.from(await (await admin.get(`/api/files/${pdf.uuid}`)).arrayBuffer()).equals(pdfBefore)).toBe(true);
    const oldKa = unwrapAdminKey(oldRow, adminToken)!;
    const newRow = ctx.deps.db.prepare('SELECT * FROM surveys WHERE slug = ?').get(slug) as SurveyRow;
    expect(() => adminKeys(newRow, oldKa)).toThrow(DecryptError);
    expect(unwrapAdminKey(newRow, adminToken)).toBeNull();
    // Name tags ("one submission per name") were recomputed with the new survey key.
    const newKs = adminKeys(newRow, unwrapAdminKey(newRow, creds.adminToken)!).ks;
    const tags = ctx.deps.db.prepare('SELECT name_tag FROM submissions WHERE survey_id = ? ORDER BY id').all(newRow.id) as { name_tag: string }[];
    expect(tags.map((t) => t.name_tag)).toEqual(subsBefore.map((x: any) => nameTag(newKs, normalizeName(x.name))));

    // Published results still list the (renamed) files.
    const viewer = new Client(ctx, '198.51.100.10', after.resultsLinkKey);
    expect((await viewer.post(`/api/r/${slug}/unlock`, { code: 'ERGEBNIS-0815' })).status).toBe(204);
    const res = await json(await viewer.get(`/api/r/${slug}/results`));
    expect(res.files.map((f: any) => [f.filename, f.missing])).toEqual([['Notenliste.md', false]]);
    expect(everythingOnDisk(ctx.dir).includes(Buffer.from('Wilhelmina'))).toBe(false);
  });

  it('refuses while a file upload is in progress', async () => {
    const { admin, slug } = await createSurvey(ctx);
    ctx.deps.db
      .prepare(
        `INSERT INTO files (uuid, survey_id, project_id, visibility, size, status, created_at, meta_enc, key_admin, key_survey, key_results)
         VALUES ('00000000-0000-4000-8000-000000000000', (SELECT id FROM surveys WHERE slug = ?), NULL, 'both', 1, 'uploading', 0, '1.x', '1.x', '1.x', '1.x')`,
      )
      .run(slug);
    expect((await admin.post(`/api/admin/${slug}/rekey`)).status).toBe(409);
  });
});

describe('results link handout and lockout', () => {
  it('the student link alone does not reveal the results link; unlocking does', async () => {
    const { admin, slug } = await createSurvey(ctx, { resultsMode: 'public' });
    await openSurvey(admin, slug);
    await admin.post(`/api/admin/${slug}/transition`, { to: 'closed' });
    const st = await json(await admin.get(`/api/admin/${slug}`));
    const s0 = studentClient(ctx, slug);
    const sub = await admin.post(`/api/admin/${slug}/submissions`, { name: 'Ada', ranking: [st.projects[0].id], comment: null });
    expect(sub.status).toBe(201);
    const inst = await json(await admin.post(`/api/admin/${slug}/instance`, {}));
    const alloc = await json(
      await admin.post(`/api/admin/${slug}/allocations`, {
        instanceHash: inst.instanceHash,
        seed: inst.seed,
        algorithm: 'manual',
        source: 'manual',
        assignments: (Object.values(inst.studentMap) as number[]).map((sid) => ({ submissionId: sid, projectId: st.projects[0].id })),
      }),
    );
    expect((await admin.post(`/api/admin/${slug}/publish`, { allocationId: alloc.id })).status).toBe(200);
    const locked = await json(await s0.get(`/api/s/${slug}`));
    expect(locked.resultsAvailable).toBe(true);
    expect(locked.resultsLinkKey).toBeNull();
    expect((await s0.post(`/api/s/${slug}/unlock`, { code: 'STUDENT1' })).status).toBe(204);
    expect((await json(await s0.get(`/api/s/${slug}`))).resultsLinkKey).toBe(st.resultsLinkKey);
  });

  it('failed public-results unlocks from one client do not lock out other viewers', async () => {
    const { admin, slug } = await createSurvey(ctx, { resultsMode: 'public' });
    await openSurvey(admin, slug);
    await admin.post(`/api/admin/${slug}/transition`, { to: 'closed' });
    const st = await json(await admin.get(`/api/admin/${slug}`));
    await admin.post(`/api/admin/${slug}/submissions`, { name: 'Ada', ranking: [st.projects[0].id], comment: null });
    const inst = await json(await admin.post(`/api/admin/${slug}/instance`, {}));
    const alloc = await json(
      await admin.post(`/api/admin/${slug}/allocations`, {
        instanceHash: inst.instanceHash,
        seed: inst.seed,
        algorithm: 'manual',
        source: 'manual',
        assignments: (Object.values(inst.studentMap) as number[]).map((sid) => ({ submissionId: sid, projectId: st.projects[0].id })),
      }),
    );
    await admin.post(`/api/admin/${slug}/publish`, { allocationId: alloc.id });
    for (let i = 0; i < 40; i++) {
      const attacker = new Client(ctx, `192.0.2.${i + 1}`);
      await attacker.post(`/api/r/${slug}/unlock`, {});
    }
    const viewer = resultsClient(ctx, slug);
    expect((await viewer.post(`/api/r/${slug}/unlock`, {})).status).toBe(204);
    expect((await viewer.get(`/api/r/${slug}/results`)).status).toBe(200);
  });
});
