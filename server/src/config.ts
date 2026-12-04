import { z } from 'zod';
import { MATWS_DEFAULT_URL } from '@matwa/shared';

declare const __APP_VERSION__: string | undefined;
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

const bool = (def: boolean) =>
  z
    .enum(['true', 'false', '1', '0', 'yes', 'no', ''])
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : ['true', '1', 'yes'].includes(v)));
const int = (def: number, min = 0) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : Number(v)))
    .pipe(z.number().int().min(min));
const MB = 1024 * 1024;

const envSchema = z.object({
  NODE_ENV: z.string().optional(),
  PORT: int(3000, 1),
  HOST: z.string().default('0.0.0.0'),
  DATA_DIR: z.string().default('/data'),
  STATIC_DIR: z.string().default(''),
  PUBLIC_ORIGIN: z.string().default(''),
  CREATION_KEY: z.string().default(''),
  ALLOW_OPEN_CREATION: bool(false),
  TURNSTILE_SITE_KEY: z.string().default(''),
  TURNSTILE_SECRET: z.string().default(''),
  CLIENT_IP_HEADER: z.string().default('x-client-ip'),
  COOKIE_SECURE: bool(true),
  FILE_WARN_MB: int(10, 1),
  FILE_MAX_MB: int(95, 1),
  SURVEY_WARN_MB: int(50, 1),
  SURVEY_MAX_MB: int(250, 1),
  MAX_ACTIVE_SURVEYS: int(300, 1),
  MAX_SURVEYS_PER_IP: int(20, 1),
  MAX_SUBMISSIONS: int(2000, 1),
  MAX_FILES_PER_SURVEY: int(50, 1),
  BACKUP_KEEP: int(5, 1),
  DAILY_BACKUP: bool(true),
  DAILY_BACKUP_KEEP: int(7, 1),
  PLAINTEXT_BACKUP_GRACE_DAYS: int(7, 0),
  MATWS_URL: z.string().default(MATWS_DEFAULT_URL),
  DEMO_SURVEY: bool(true),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export class ConfigError extends Error {}

/** Validated env -> runtime config. The Config type is derived from this function (single source of truth). */
function toConfig(e: z.infer<typeof envSchema>) {
  if (!e.CREATION_KEY && !e.ALLOW_OPEN_CREATION) {
    throw new ConfigError('CREATION_KEY is not set. Set it, or set ALLOW_OPEN_CREATION=true to allow anyone to create surveys.');
  }
  if (e.CREATION_KEY && e.ALLOW_OPEN_CREATION) {
    // Otherwise the key would still be required and ALLOW_OPEN_CREATION would silently do nothing.
    throw new ConfigError('Set either CREATION_KEY or ALLOW_OPEN_CREATION=true, not both. For open creation, leave CREATION_KEY empty.');
  }
  if (e.CREATION_KEY && e.CREATION_KEY.length < 12) throw new ConfigError('CREATION_KEY must be at least 12 characters');
  if (!e.PUBLIC_ORIGIN) throw new ConfigError('PUBLIC_ORIGIN is required (e.g. https://survey.example.org)');
  let url: URL;
  try {
    url = new URL(e.PUBLIC_ORIGIN);
  } catch {
    throw new ConfigError('PUBLIC_ORIGIN must be a URL like https://survey.example.org');
  }
  if (!!e.TURNSTILE_SITE_KEY !== !!e.TURNSTILE_SECRET) throw new ConfigError('Set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET, or neither');
  if (e.FILE_WARN_MB > e.FILE_MAX_MB || e.SURVEY_WARN_MB > e.SURVEY_MAX_MB || e.FILE_MAX_MB > e.SURVEY_MAX_MB) {
    throw new ConfigError('Upload limits inconsistent: need FILE_WARN_MB <= FILE_MAX_MB <= SURVEY_MAX_MB and SURVEY_WARN_MB <= SURVEY_MAX_MB');
  }
  return {
    port: e.PORT,
    host: e.HOST,
    dataDir: e.DATA_DIR,
    staticDir: e.STATIC_DIR,
    publicOrigin: url.origin,
    publicHost: url.hostname,
    creationKey: e.CREATION_KEY,
    allowOpenCreation: e.ALLOW_OPEN_CREATION,
    turnstileSiteKey: e.TURNSTILE_SITE_KEY,
    turnstileSecret: e.TURNSTILE_SECRET,
    clientIpHeader: e.CLIENT_IP_HEADER.toLowerCase(),
    cookieSecure: e.COOKIE_SECURE,
    fileWarnBytes: e.FILE_WARN_MB * MB,
    fileMaxBytes: e.FILE_MAX_MB * MB,
    surveyWarnBytes: e.SURVEY_WARN_MB * MB,
    surveyMaxBytes: e.SURVEY_MAX_MB * MB,
    maxActiveSurveys: e.MAX_ACTIVE_SURVEYS,
    maxSurveysPerIp: e.MAX_SURVEYS_PER_IP,
    maxSubmissions: e.MAX_SUBMISSIONS,
    maxFilesPerSurvey: e.MAX_FILES_PER_SURVEY,
    backupKeep: e.BACKUP_KEEP,
    dailyBackup: e.DAILY_BACKUP,
    dailyBackupKeep: e.DAILY_BACKUP_KEEP,
    plaintextBackupGraceDays: e.PLAINTEXT_BACKUP_GRACE_DAYS,
    matwsUrl: e.MATWS_URL,
    demoSurvey: e.DEMO_SURVEY,
    logLevel: e.LOG_LEVEL,
  };
}
export type Config = ReturnType<typeof toConfig>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return toConfig(parsed.data);
}
