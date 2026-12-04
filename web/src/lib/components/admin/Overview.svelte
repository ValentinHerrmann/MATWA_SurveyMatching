<script lang="ts">
  import type { AdminSurveyDto } from '@matwa/shared';
  import { Action, reasonMessage } from '$lib/action.svelte';
  import { api } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import { resultsLink, studentLink } from '$lib/links';
  import CopyField from '../CopyField.svelte';

  type Tab = 'overview' | 'projects' | 'files' | 'submissions' | 'matching' | 'settings';
  let { survey, reload, goto }: { survey: AdminSurveyDto; reload: () => Promise<void>; goto: (t: Tab) => void } = $props();
  const origin = window.location.origin;
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const capacity = $derived(activeProjects.reduce((a, p) => a + p.capacity, 0));
  const expiresSoon = $derived(survey.expiresAt - Date.now() < 14 * 86_400_000);

  const act = new Action();
  const sLink = $derived(studentLink(origin, survey.slug, survey.studentLinkKey));
  const rLink = $derived(resultsLink(origin, survey.slug, survey.resultsLinkKey));
  const rotateLink = (target: 'student' | 'results') => {
    if (!confirm(t('overview.rotateConfirm'))) return;
    act.run(async () => { await api.post(`/api/admin/${survey.slug}/links/rotate`, { target }); await reload(); });
  };
  const transition = (to: 'open' | 'closed') =>
    act.run(async () => { await api.post(`/api/admin/${survey.slug}/transition`, { to }); await reload(); }, reasonMessage('transition'));

  const steps = $derived([
    { done: activeProjects.length > 0, label: t('overview.stepProjects'), tab: 'projects' as Tab },
    { done: survey.status !== 'draft', label: t('overview.stepOpen'), tab: 'overview' as Tab },
    { done: survey.counts.submissions > 0, label: t('overview.stepCollect'), tab: 'submissions' as Tab },
    { done: survey.status === 'closed' || survey.status === 'published' || survey.effectiveState === 'deadline_passed', label: t('overview.stepClose'), tab: 'overview' as Tab },
    { done: survey.status === 'published', label: t('overview.stepPublish'), tab: 'matching' as Tab },
  ]);
</script>

<div class="space-y-6">
  {#if expiresSoon}
    <p class="alert-warn">{t('overview.expiresSoon', { date: formatDate(survey.expiresAt, i18n.locale) })}</p>
  {/if}
  {#if survey.publishedStale}
    <p class="alert-warn">{t('overview.publishedStale')}</p>
  {/if}

  <section class="card">
    <h2 class="mb-4 font-semibold">{t('overview.progress')}</h2>
    <ol class="grid gap-2 sm:grid-cols-5">
      {#each steps as s, i (i)}
        <li>
          <button class="flex w-full items-center gap-2.5 border-t-4 bg-neutral-50 px-3 py-2 text-left text-sm hover:bg-neutral-100 dark:bg-neutral-800/40 dark:hover:bg-neutral-800 {s.done ? 'border-brand-700 dark:border-brand-400' : 'border-neutral-300 dark:border-neutral-700'}" onclick={() => goto(s.tab)}>
            <span class="w-4 shrink-0 font-serif text-base font-semibold {s.done ? 'text-brand-700 dark:text-brand-300' : 'text-neutral-400'}">{s.done ? '✓' : i + 1}</span>
            {s.label}
          </button>
        </li>
      {/each}
    </ol>
  </section>

  <section class="card space-y-4">
    <h2 class="font-semibold">{t('overview.status')}</h2>
    <dl class="grid gap-3 text-sm sm:grid-cols-4">
      <div><dt class="text-neutral-500">{t('overview.projects')}</dt><dd class="text-lg font-semibold">{activeProjects.length}</dd></div>
      <div><dt class="text-neutral-500">{t('overview.capacity')}</dt><dd class="text-lg font-semibold">{capacity}</dd></div>
      <div><dt class="text-neutral-500">{t('overview.submissions')}</dt><dd class="text-lg font-semibold">{survey.counts.submissions}</dd></div>
      <div>
        <dt class="text-neutral-500">{t('field.deadline')}</dt>
        <dd class="font-semibold">{survey.closesAt ? formatDate(survey.closesAt, i18n.locale, survey.timezone) : t('overview.noDeadline')}</dd>
      </div>
    </dl>
    {#if survey.counts.submissions > capacity && capacity > 0}
      <p class="alert-warn">{t('overview.capacityWarning', { n: survey.counts.submissions - capacity })}</p>
    {/if}
    {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
    <div class="flex flex-wrap gap-2">
      {#if survey.status === 'draft'}
        <button class="btn-primary" disabled={act.busy} onclick={() => transition('open')}>{t('overview.open')}</button>
        <a class="btn-secondary" href={sLink} target="_blank" rel="noopener">{t('overview.preview')}</a>
      {:else if survey.status === 'open'}
        <button class="btn-secondary" disabled={act.busy} onclick={() => transition('closed')}>{t('overview.close')}</button>
      {:else if survey.status === 'closed'}
        <button class="btn-secondary" disabled={act.busy} onclick={() => transition('open')}>{t('overview.reopen')}</button>
        <button class="btn-primary" onclick={() => goto('matching')}>{t('overview.toMatching')}</button>
      {:else}
        <a class="btn-primary" href={rLink} target="_blank" rel="noopener">{t('overview.viewResults')}</a>
      {/if}
    </div>
  </section>

  <section class="card space-y-4">
    <h2 class="font-semibold">{t('overview.share')}</h2>
    <p class="hint">{t('overview.linksHint')}</p>
    {#if survey.legacyLinks.student || survey.legacyLinks.results}
      <p class="alert-warn">{t('overview.legacyLinks')}</p>
    {/if}
    {#if survey.keysFromUpgrade}
      <p class="alert-warn">{t('overview.keysFromUpgrade')}</p>
    {/if}
    <CopyField label={t('create.studentLink')} value={sLink} />
    <CopyField label={t('field.accessCode')} value={survey.accessCode} />
    <CopyField label={t('create.resultsLink')} value={rLink} hint={t(`resultsMode.${survey.resultsMode}.hint`)} />
    {#if survey.resultsMode === 'code' && survey.resultsCode}<CopyField label={t('field.resultsCode')} value={survey.resultsCode} />{/if}
    <div class="flex flex-wrap gap-2">
      <button class="btn-secondary btn-sm" disabled={act.busy} onclick={() => rotateLink('student')}>{t('overview.rotateStudent')}</button>
      <button class="btn-secondary btn-sm" disabled={act.busy} onclick={() => rotateLink('results')}>{t('overview.rotateResults')}</button>
    </div>
  </section>
</div>
