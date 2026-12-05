import type { DemoInfoDto } from '@matwa/shared';
import type { DB } from '../db/open';

/**
 * The read-only demo surveys (one per UI language) are ordinary surveys whose credentials are kept in the `meta` table.
 * They are public on purpose: the guard in demo/guard.ts refuses every change to these surveys.
 */
export type DemoLang = DemoInfoDto['lang'];
export const DEMO_LANGS: readonly DemoLang[] = ['de', 'en'];

export interface DemoRegistry {
  /** Content version (DEMO_CONTENT_VERSION) the surveys were seeded with. */
  version: number;
  seededAt: number;
  surveys: Partial<Record<DemoLang, DemoInfoDto>>;
  /** Replaced demo surveys that are not deleted yet; they stay read-only until then. */
  retired?: string[];
}

const KEY = 'demo_surveys';

export function readDemoRegistry(db: DB): DemoRegistry | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value) as DemoRegistry;
  } catch {
    return null;
  }
}

export function writeDemoRegistry(db: DB, reg: DemoRegistry | null): void {
  if (reg === null) db.prepare('DELETE FROM meta WHERE key = ?').run(KEY);
  else db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(reg));
}

export function demoSlugs(db: DB): Set<string> {
  const reg = readDemoRegistry(db);
  return new Set([...Object.values(reg?.surveys ?? {}).map((s) => s.slug), ...(reg?.retired ?? [])]);
}

export function isDemoSlug(db: DB, slug: string): boolean {
  return demoSlugs(db).has(slug);
}

/** The demo survey for a language, falling back to any other language. */
export function demoFor(db: DB, lang: string | undefined): DemoInfoDto | null {
  const reg = readDemoRegistry(db);
  if (!reg) return null;
  const wanted = DEMO_LANGS.includes(lang as DemoLang) ? (lang as DemoLang) : 'de';
  return reg.surveys[wanted] ?? Object.values(reg.surveys)[0] ?? null;
}

export function demoAccessCode(db: DB, slug: string): string | null {
  const reg = readDemoRegistry(db);
  return Object.values(reg?.surveys ?? {}).find((s) => s.slug === slug)?.accessCode ?? null;
}
