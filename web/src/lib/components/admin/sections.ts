import type { AdminSurveyDto, AllocationDto } from '@matwa/shared';

/** The four numbered steps of the workflow, then the secondary pages. */
export const STEPS = ['options', 'collect', 'allocate', 'publish'] as const;
export const SECTIONS = [...STEPS, 'files', 'settings'] as const;
export type Step = (typeof STEPS)[number];
export type Section = (typeof SECTIONS)[number];
export const isSection = (v: string | null): v is Section => v !== null && (SECTIONS as readonly string[]).includes(v);

/** Tab names of earlier versions, so bookmarks keep working. */
const LEGACY: Record<string, Section> = { projects: 'options', submissions: 'collect', matching: 'allocate', results: 'allocate' };

/** `?tab=` value → section; `null` for "the step that is due now". */
export function sectionFromParam(v: string | null): Section | null {
  if (isSection(v)) return v;
  return (v && LEGACY[v]) || null;
}

/** The step the teacher most likely has to work on now. */
export function currentStep(survey: AdminSurveyDto, allocations: AllocationDto[]): Step {
  const hasOptions = survey.projects.some((p) => !p.withdrawn);
  switch (survey.effectiveState) {
    case 'draft':
      return hasOptions ? 'collect' : 'options';
    case 'open':
      return 'collect';
    case 'deadline_passed':
    case 'closed':
      return survey.counts.submissions || allocations.length ? 'allocate' : 'collect';
    default:
      return 'publish';
  }
}
