import type { AdminSurveyDto, AllocationDto, SubmissionDto } from '@matwa/shared';
import { api } from './api';

/**
 * Survey, submissions and allocations of the admin dashboard, loaded once and shared by all sections, so the
 * navigation counts, the overview and each section always show the same state.
 */
export class AdminData {
  survey = $state<AdminSurveyDto | null>(null);
  subs = $state<SubmissionDto[]>([]);
  allocations = $state<AllocationDto[]>([]);
  /** False until submissions and allocations have been loaded at least once. */
  loaded = $state(false);

  constructor(public readonly slug: string) {}

  reloadSurvey = async () => {
    this.survey = await api.get<AdminSurveyDto>(`/api/admin/${this.slug}`);
  };
  reloadSubs = async () => {
    this.subs = await api.get<SubmissionDto[]>(`/api/admin/${this.slug}/submissions`);
  };
  reloadAllocations = async () => {
    this.allocations = await api.get<AllocationDto[]>(`/api/admin/${this.slug}/allocations`);
  };
  /** Everything; allocations depend on submissions (staleness), so they are fetched together. */
  reloadAll = async () => {
    await Promise.all([this.reloadSurvey(), this.reloadSubs(), this.reloadAllocations()]);
    this.loaded = true;
  };
}
