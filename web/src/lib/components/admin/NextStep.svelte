<script lang="ts">
  import type { AdminSurveyDto } from '@matwa/shared';
  import { Action, reasonMessage } from '$lib/action.svelte';
  import { api } from '$lib/api';
  import { t, type MessageKey } from '$lib/i18n/index.svelte';
  import { resultsLink, studentLink } from '$lib/links';
  import type { Section } from './sections';

  let {
    survey,
    allocations,
    goto,
    share,
    reload,
  }: { survey: AdminSurveyDto; allocations: number; goto: (s: Section) => void; share: () => void; reload: () => Promise<void> } = $props();

  const act = new Action();
  const transition = (to: 'open' | 'closed') =>
    act.run(async () => {
      await api.post(`/api/admin/${survey.slug}/transition`, { to });
      await reload();
    }, reasonMessage('transition'));

  const hasProjects = $derived(survey.projects.some((p) => !p.withdrawn));
  const origin = window.location.origin;

  /** What the teacher most likely wants to do now, depending on the survey state. */
  const hint = $derived.by((): MessageKey => {
    switch (survey.effectiveState) {
      case 'draft':
        return hasProjects ? 'next.hint.draft' : 'next.hint.noProjects';
      case 'open':
        return 'next.hint.open';
      case 'deadline_passed':
        return 'next.hint.deadline';
      case 'closed':
        return allocations ? 'next.hint.closedAlloc' : 'next.hint.closed';
      default:
        return survey.publishedStale ? 'next.hint.stale' : 'next.hint.published';
    }
  });
</script>

<div class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-brand-200 bg-brand-50/60 px-4 py-2.5 dark:border-brand-900 dark:bg-brand-950/30">
  <p class="min-w-0 flex-1 text-sm">
    <span class="mr-1 text-xs font-semibold tracking-wider text-brand-700 uppercase dark:text-brand-300">{t('next.label')}:</span>
    {t(hint)}
  </p>
  <div class="flex flex-wrap items-center gap-2">
    {#if survey.effectiveState === 'draft'}
      <a class="btn-ghost btn-sm" href={studentLink(origin, survey.slug, survey.studentLinkKey)} target="_blank" rel="noopener">{t('overview.preview')} ↗</a>
      {#if hasProjects}
        <button class="btn-primary btn-sm" disabled={act.busy} onclick={() => transition('open')}>{t('overview.open')}</button>
      {:else}
        <button class="btn-primary btn-sm" onclick={() => goto('projects')}>{t('next.addProjects')}</button>
      {/if}
    {:else if survey.effectiveState === 'open'}
      <button class="btn-secondary btn-sm" disabled={act.busy} onclick={() => transition('closed')}>{t('overview.close')}</button>
      <button class="btn-primary btn-sm" onclick={share}>{t('admin.shareLinks')}</button>
    {:else if survey.effectiveState === 'deadline_passed'}
      <button class="btn-primary btn-sm" disabled={act.busy} onclick={() => transition('closed')}>{t('overview.close')}</button>
    {:else if survey.effectiveState === 'closed'}
      <button class="btn-ghost btn-sm" disabled={act.busy} onclick={() => transition('open')}>{t('overview.reopen')}</button>
      {#if allocations}
        <button class="btn-primary btn-sm" onclick={() => goto('results')}>{t('next.review')}</button>
      {:else}
        <button class="btn-primary btn-sm" onclick={() => goto('matching')}>{t('overview.toMatching')}</button>
      {/if}
    {:else}
      {#if survey.publishedStale}<button class="btn-secondary btn-sm" onclick={() => goto('results')}>{t('next.republish')}</button>{/if}
      <a class="btn-primary btn-sm" href={resultsLink(origin, survey.slug, survey.resultsLinkKey)} target="_blank" rel="noopener">{t('overview.viewResults')} ↗</a>
    {/if}
  </div>
  {#if act.error}<p class="alert-error w-full" role="alert">{act.error}</p>{/if}
</div>
