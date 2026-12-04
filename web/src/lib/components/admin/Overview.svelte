<script lang="ts">
  import type { AdminSurveyDto } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import CopyField from '../CopyField.svelte';

  type Tab = 'overview' | 'projects' | 'files' | 'submissions' | 'matching' | 'settings';
  let { survey, reload, goto }: { survey: AdminSurveyDto; reload: () => Promise<void>; goto: (t: Tab) => void } = $props();
  let error = $state<string | null>(null);
  let busy = $state(false);
  const origin = window.location.origin;
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const capacity = $derived(activeProjects.reduce((a, p) => a + p.capacity, 0));
  const expiresSoon = $derived(survey.expiresAt - Date.now() < 14 * 86_400_000);

  async function transition(to: 'open' | 'closed') {
    busy = true;
    error = null;
    try {
      await api.post(`/api/admin/${survey.slug}/transition`, { to });
      await reload();
    } catch (e) {
      const ae = e as ApiError;
      const reason = (ae.details as { reason?: string } | undefined)?.reason;
      error = reason ? t(`transition.${reason}` as never) : tError(ae.code);
    } finally {
      busy = false;
    }
  }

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
          <button class="flex w-full items-center gap-2 rounded-xl border p-2 text-left text-sm {s.done ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/30' : 'border-slate-200 dark:border-slate-800'}" onclick={() => goto(s.tab)}>
            <span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold {s.done ? 'bg-emerald-500 text-white' : 'bg-slate-200 dark:bg-slate-700'}">{s.done ? '✓' : i + 1}</span>
            {s.label}
          </button>
        </li>
      {/each}
    </ol>
  </section>

  <section class="card space-y-4">
    <h2 class="font-semibold">{t('overview.status')}</h2>
    <dl class="grid gap-3 text-sm sm:grid-cols-4">
      <div><dt class="text-slate-500">{t('overview.projects')}</dt><dd class="text-lg font-semibold">{activeProjects.length}</dd></div>
      <div><dt class="text-slate-500">{t('overview.capacity')}</dt><dd class="text-lg font-semibold">{capacity}</dd></div>
      <div><dt class="text-slate-500">{t('overview.submissions')}</dt><dd class="text-lg font-semibold">{survey.counts.submissions}</dd></div>
      <div>
        <dt class="text-slate-500">{t('field.deadline')}</dt>
        <dd class="font-semibold">{survey.closesAt ? formatDate(survey.closesAt, i18n.locale, survey.timezone) : t('overview.noDeadline')}</dd>
      </div>
    </dl>
    {#if survey.counts.submissions > capacity && capacity > 0}
      <p class="alert-warn">{t('overview.capacityWarning', { n: survey.counts.submissions - capacity })}</p>
    {/if}
    {#if error}<p class="alert-error" role="alert">{error}</p>{/if}
    <div class="flex flex-wrap gap-2">
      {#if survey.status === 'draft'}
        <button class="btn-primary" disabled={busy} onclick={() => transition('open')}>{t('overview.open')}</button>
        <a class="btn-secondary" href="/s/{survey.slug}" target="_blank" rel="noopener">{t('overview.preview')}</a>
      {:else if survey.status === 'open'}
        <button class="btn-secondary" disabled={busy} onclick={() => transition('closed')}>{t('overview.close')}</button>
      {:else if survey.status === 'closed'}
        <button class="btn-secondary" disabled={busy} onclick={() => transition('open')}>{t('overview.reopen')}</button>
        <button class="btn-primary" onclick={() => goto('matching')}>{t('overview.toMatching')}</button>
      {:else}
        <a class="btn-primary" href="/r/{survey.slug}" target="_blank" rel="noopener">{t('overview.viewResults')}</a>
      {/if}
    </div>
  </section>

  <section class="card space-y-4">
    <h2 class="font-semibold">{t('overview.share')}</h2>
    <CopyField label={t('create.studentLink')} value="{origin}/s/{survey.slug}" />
    <CopyField label={t('field.accessCode')} value={survey.accessCode} />
    <CopyField label={t('create.resultsLink')} value="{origin}/r/{survey.slug}" hint={t(`resultsMode.${survey.resultsMode}.hint`)} />
    {#if survey.resultsMode === 'code' && survey.resultsCode}<CopyField label={t('field.resultsCode')} value={survey.resultsCode} />{/if}
  </section>
</div>
