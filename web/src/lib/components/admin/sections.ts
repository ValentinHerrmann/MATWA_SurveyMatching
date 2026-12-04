export const SECTIONS = ['overview', 'projects', 'files', 'submissions', 'matching', 'results', 'settings'] as const;
export type Section = (typeof SECTIONS)[number];
export const isSection = (v: string | null): v is Section => v !== null && (SECTIONS as readonly string[]).includes(v);
