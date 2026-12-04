/**
 * Per-survey key hierarchy. Nothing here is persisted in plaintext; every key is wrapped with a user-held secret.
 *
 *   KA (admin key)    wrapped by HKDF(sha256(admin token))                      -> admin_wrap
 *   KS (survey key)   wrapped by KA and by scrypt(student link key, access code) -> ks_wrap_admin, student_wrap
 *   KR (results key)  wrapped by KA and by the results link key (+ results code) -> kr_wrap_admin, results_wrap
 *   Submission key pair: public key in clear (students seal to it), private key wrapped by KA.
 *   File keys: one per file, wrapped by KA and, depending on visibility, by KS and/or KR.
 *   Sessions: the tier key (KA, KS or KR) wrapped by HKDF(sha256(cookie token)).
 *
 * KS encrypts what students may see (survey text, projects, survey-page files) and the name tags used for
 * "one submission per name". KR encrypts the published results. Submissions are sealed to the survey's public key, so
 * holders of KS (every student) cannot read other students' submissions.
 */
import { publishedSnapshotV1, type PublishedSnapshot, type ResultsMode } from '@matwa/shared';
import { sha256Hex } from './auth';
import {
  DecryptError,
  fromB64u,
  generateSealKeyPair,
  b64u,
  open,
  openJson,
  passwordKek,
  randomKey,
  randomLinkKey,
  seal,
  sealJson,
  sealOpener,
  secretKek,
  tokenKek,
  type SealOpener,
} from './crypto';
import { randomBytes } from 'node:crypto';

/** Survey row as stored. Columns ending in _enc / _wrap are ciphertext. */
export interface SurveyRow {
  id: number;
  slug: string;
  status: 'draft' | 'open' | 'closed' | 'published';
  rev: number;
  pin_hash: string;
  admin_epoch: number;
  pin_fail_count: number;
  pin_locked_until: number | null;
  access_epoch: number;
  results_mode: ResultsMode;
  results_epoch: number;
  min_rank: number;
  max_rank: number;
  comment_enabled: number;
  closes_at: number | null;
  expires_at: number;
  timezone: string;
  published_allocation_id: number | null;
  published_at: number | null;
  created_at: number;
  updated_at: number;
  kdf_salt: string;
  admin_wrap: string;
  ks_wrap_admin: string;
  kr_wrap_admin: string;
  secrets_enc: string;
  sub_public_key: string;
  sub_private_key_enc: string;
  content_enc: string;
  student_info_enc: string;
  results_info_enc: string;
  student_wrap: string;
  student_wrap_legacy: string | null;
  results_wrap: string | null;
  results_wrap_legacy: string | null;
  published_snapshot_enc: string | null;
}

export const SURVEY_COLUMNS = `id, slug, status, rev, pin_hash, admin_epoch, pin_fail_count, pin_locked_until, access_epoch,
  results_mode, results_epoch, min_rank, max_rank, comment_enabled, closes_at, expires_at, timezone,
  published_allocation_id, published_at, created_at, updated_at, kdf_salt, admin_wrap, ks_wrap_admin, kr_wrap_admin,
  secrets_enc, sub_public_key, sub_private_key_enc, content_enc, student_info_enc, results_info_enc, student_wrap,
  student_wrap_legacy, results_wrap, results_wrap_legacy, published_snapshot_enc`;

export interface Secrets {
  v: 1;
  accessCode: string;
  resultsCode: string | null;
  studentLinkKey: string;
  resultsLinkKey: string;
  /**
   * Set when the keys were made by this server version (new survey, or re-encryption). Missing for surveys encrypted by
   * migration 0002, whose keys were derived from data that used to be stored in plaintext.
   */
  freshKeys?: true;
}

export interface SurveyContent {
  title: string;
  descriptionMd: string;
}

export interface AdminKeys {
  ka: Buffer;
  ks: Buffer;
  kr: Buffer;
}

const LINK_KEY_RE = /^[A-Za-z0-9_-]{43}$/;

/** Validate a link key from a request header; anything malformed counts as "no key". */
export function parseLinkKey(raw: string | undefined | null): string | null {
  const v = (raw ?? '').trim();
  return LINK_KEY_RE.test(v) ? v : null;
}

const salt = (s: Pick<SurveyRow, 'kdf_salt'>) => fromB64u(s.kdf_salt);

function tryOpen(fn: () => Buffer): Buffer | null {
  try {
    return fn();
  } catch (e) {
    if (e instanceof DecryptError) return null;
    throw e;
  }
}

// --- Admin -----------------------------------------------------------------------------------

export function adminKekForToken(s: Pick<SurveyRow, 'kdf_salt'>, token: string): Buffer {
  return tokenKek(sha256Hex(token), salt(s), 'admin');
}

/** KA if the token is this survey's admin token, otherwise null. */
export function unwrapAdminKey(s: SurveyRow, token: string): Buffer | null {
  return tryOpen(() => open(adminKekForToken(s, token), s.admin_wrap, 'admin-key'));
}

export function adminKeys(s: SurveyRow, ka: Buffer): AdminKeys {
  return { ka, ks: open(ka, s.ks_wrap_admin, 'survey-key'), kr: open(ka, s.kr_wrap_admin, 'results-key') };
}

export function readSecrets(s: SurveyRow, ka: Buffer): Secrets {
  return openJson<Secrets>(ka, s.secrets_enc, 'secrets');
}

export function sealSecrets(ka: Buffer, secrets: Secrets): string {
  return sealJson(ka, secrets, 'secrets');
}

export function submissionOpener(s: SurveyRow, ka: Buffer): SealOpener {
  return sealOpener(s.sub_public_key, open(ka, s.sub_private_key_enc, 'sub-private-key'));
}

// --- Survey content --------------------------------------------------------------------------

export function readContent(s: SurveyRow, ks: Buffer): SurveyContent {
  const c = openJson<{ title: string; descriptionMd: string }>(ks, s.content_enc, 'survey-content');
  return { title: c.title, descriptionMd: c.descriptionMd };
}

export function sealContent(ks: Buffer, c: SurveyContent): string {
  return sealJson(ks, { v: 1, title: c.title, descriptionMd: c.descriptionMd }, 'survey-content');
}

export function sealStudentInfo(s: Pick<SurveyRow, 'kdf_salt'>, studentLinkKey: string, title: string, resultsLinkKey: string): string {
  return sealJson(secretKek('student-info', studentLinkKey, salt(s)), { v: 1, title, resultsLinkKey }, 'student-info');
}

export function sealResultsInfo(s: Pick<SurveyRow, 'kdf_salt'>, resultsLinkKey: string, title: string): string {
  return sealJson(secretKek('results-info', resultsLinkKey, salt(s)), { v: 1, title }, 'results-info');
}

/** Title and results link key, readable with the student link key alone (shown before the access code). */
export function readStudentInfo(s: SurveyRow, linkKey: string): { title: string; resultsLinkKey: string } | null {
  const buf = tryOpen(() => open(secretKek('student-info', linkKey, salt(s)), s.student_info_enc, 'student-info'));
  if (!buf) return null;
  const v = JSON.parse(buf.toString('utf8')) as { title: string; resultsLinkKey: string };
  return { title: v.title, resultsLinkKey: v.resultsLinkKey };
}

export function readResultsInfo(s: SurveyRow, linkKey: string): { title: string } | null {
  const buf = tryOpen(() => open(secretKek('results-info', linkKey, salt(s)), s.results_info_enc, 'results-info'));
  if (!buf) return null;
  return { title: (JSON.parse(buf.toString('utf8')) as { title: string }).title };
}

// --- Student / results unlock ----------------------------------------------------------------

export function sealStudentWrap(s: Pick<SurveyRow, 'kdf_salt'>, ks: Buffer, linkKey: string, accessCode: string): string {
  return seal(passwordKek('student', linkKey, accessCode, salt(s)), ks, 'student-wrap');
}

/**
 * KS for a student who presents the link key and the access code. Without a link key only the legacy wrap (surveys
 * created before encryption, whose links carry no key) can match.
 */
export function unlockStudent(s: SurveyRow, linkKey: string | null, code: string): Buffer | null {
  const wrap = linkKey ? s.student_wrap : s.student_wrap_legacy;
  if (!wrap) return null;
  return tryOpen(() => open(passwordKek('student', linkKey ?? '', code, salt(s)), wrap, 'student-wrap'));
}

function resultsKek(mode: ResultsMode, linkKey: string, code: string, sl: Buffer): Buffer | null {
  if (mode === 'private') return null;
  return mode === 'public' ? secretKek('results-public', linkKey, sl) : passwordKek('results', linkKey, code, sl);
}

export function sealResultsWrap(
  s: Pick<SurveyRow, 'kdf_salt'>,
  kr: Buffer,
  mode: ResultsMode,
  linkKey: string,
  code: string | null,
): string | null {
  const kek = resultsKek(mode, linkKey, code ?? '', salt(s));
  return kek ? seal(kek, kr, 'results-wrap') : null;
}

export function unlockResults(s: SurveyRow, linkKey: string | null, code: string): Buffer | null {
  const wrap = linkKey ? s.results_wrap : s.results_wrap_legacy;
  if (!wrap) return null;
  const kek = resultsKek(s.results_mode, linkKey ?? '', code, salt(s));
  return kek ? tryOpen(() => open(kek, wrap, 'results-wrap')) : null;
}

// --- Results ---------------------------------------------------------------------------------

export function readSnapshot(s: SurveyRow, kr: Buffer): PublishedSnapshot | null {
  if (!s.published_snapshot_enc) return null;
  return publishedSnapshotV1.parse(JSON.parse(open(kr, s.published_snapshot_enc, 'snapshot').toString('utf8')));
}

export function sealSnapshot(kr: Buffer, snap: PublishedSnapshot): string {
  return seal(kr, JSON.stringify(snap), 'snapshot');
}

// --- New survey ------------------------------------------------------------------------------

export interface NewSurveyInput {
  title: string;
  descriptionMd: string;
  accessCode: string;
  resultsMode: ResultsMode;
  resultsCode: string | null;
}

/** All crypto columns for a new survey, plus the keys (to encrypt projects and start the admin session). */
export function newSurveyCrypto(input: NewSurveyInput, adminToken: string) {
  const s = { kdf_salt: b64u(randomBytes(16)) };
  const ka = randomKey();
  const ks = randomKey();
  const kr = randomKey();
  const studentLinkKey = randomLinkKey();
  const resultsLinkKey = randomLinkKey();
  const kp = generateSealKeyPair();
  const secrets: Secrets = {
    v: 1,
    accessCode: input.accessCode,
    resultsCode: input.resultsCode,
    studentLinkKey,
    resultsLinkKey,
    freshKeys: true,
  };
  const columns = {
    kdf_salt: s.kdf_salt,
    admin_wrap: seal(adminKekForToken(s, adminToken), ka, 'admin-key'),
    ks_wrap_admin: seal(ka, ks, 'survey-key'),
    kr_wrap_admin: seal(ka, kr, 'results-key'),
    secrets_enc: sealSecrets(ka, secrets),
    sub_public_key: kp.publicKey,
    sub_private_key_enc: seal(ka, kp.privateKey, 'sub-private-key'),
    content_enc: sealContent(ks, input),
    student_info_enc: sealStudentInfo(s, studentLinkKey, input.title, resultsLinkKey),
    results_info_enc: sealResultsInfo(s, resultsLinkKey, input.title),
    student_wrap: sealStudentWrap(s, ks, studentLinkKey, input.accessCode),
    results_wrap: sealResultsWrap(s, kr, input.resultsMode, resultsLinkKey, input.resultsCode),
  };
  return { columns, keys: { ka, ks, kr } satisfies AdminKeys, secrets };
}

export { randomLinkKey };
