import { DAY_MS, epochToZonedLocal, isValidTimezone, zonedLocalToEpoch, type AdminSurveyDto, type ImportManifest, type ResultsMode } from '@matwa/shared';
import { localTz } from './format';

/** Editable survey settings, shared by the "New survey" page and the Settings tab. */
export interface SurveyForm {
  title: string;
  descriptionMd: string;
  minRank: number;
  maxRank: number;
  commentEnabled: boolean;
  timezone: string;
  deadline: string; // datetime-local in `timezone`, '' = none
  expiryDate: string; // date in `timezone`
  accessCode: string;
  resultsMode: ResultsMode;
  resultsCode: string;
}

export function randomCode(len = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => alphabet[b % alphabet.length]).join('');
}

export const maxExpiryDate = (tz: string) => epochToZonedLocal(Date.now() + 365 * DAY_MS, tz).slice(0, 10);

export function newSurveyForm(): SurveyForm {
  const timezone = localTz();
  return {
    title: '',
    descriptionMd: '',
    minRank: 1,
    maxRank: 3,
    commentEnabled: true,
    timezone,
    deadline: '',
    expiryDate: epochToZonedLocal(Date.now() + 180 * DAY_MS, timezone).slice(0, 10),
    accessCode: randomCode(),
    resultsMode: 'code',
    resultsCode: randomCode(),
  };
}

export function surveyFormFrom(s: AdminSurveyDto): SurveyForm {
  return {
    title: s.title,
    descriptionMd: s.descriptionMd,
    minRank: s.minRank,
    maxRank: s.maxRank,
    commentEnabled: s.commentEnabled,
    timezone: s.timezone,
    deadline: s.closesAt ? epochToZonedLocal(s.closesAt, s.timezone) : '',
    expiryDate: epochToZonedLocal(s.expiresAt, s.timezone).slice(0, 10),
    accessCode: s.accessCode,
    resultsMode: s.resultsMode,
    resultsCode: s.resultsCode ?? randomCode(),
  };
}

/** API payload (create and patch use the same fields). Throws on an invalid date. */
export function surveyPayload(f: SurveyForm) {
  return {
    title: f.title,
    descriptionMd: f.descriptionMd,
    minRank: f.minRank,
    maxRank: f.maxRank,
    commentEnabled: f.commentEnabled,
    closesAt: f.deadline ? zonedLocalToEpoch(f.deadline, f.timezone) : null,
    expiresAt: Math.min(zonedLocalToEpoch(`${f.expiryDate}T23:59`, f.timezone), Date.now() + 365 * DAY_MS),
    timezone: f.timezone,
    accessCode: f.accessCode.trim(),
    resultsMode: f.resultsMode,
    resultsCode: f.resultsMode === 'code' ? f.resultsCode.trim() : null,
  };
}

/** Merges the survey fields of an import manifest into the form (codes are never imported). */
export function applyManifestSurvey(f: SurveyForm, s: NonNullable<ImportManifest['survey']> | undefined): SurveyForm {
  if (!s) return f;
  const out = { ...f };
  if (s.title) out.title = s.title;
  if (s.descriptionMd !== undefined) out.descriptionMd = s.descriptionMd;
  if (s.minRank !== undefined) out.minRank = s.minRank;
  if (s.maxRank !== undefined) out.maxRank = s.maxRank;
  if (s.commentEnabled !== undefined) out.commentEnabled = s.commentEnabled;
  if (s.timezone && isValidTimezone(s.timezone)) out.timezone = s.timezone;
  if (s.closesAt) out.deadline = s.closesAt;
  if (s.expiryDate) {
    const max = maxExpiryDate(out.timezone);
    out.expiryDate = s.expiryDate > max ? max : s.expiryDate;
  }
  if (s.resultsMode) out.resultsMode = s.resultsMode;
  return out;
}
