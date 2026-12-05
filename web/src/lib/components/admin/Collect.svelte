<script lang="ts">
  import { Action, reasonMessage } from '$lib/action.svelte';
  import type { AdminData } from '$lib/adminData.svelte';
  import { api } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import { studentLink } from '$lib/links';
  import SharePanel from './SharePanel.svelte';
  import StepIntro from './StepIntro.svelte';
  import Submissions from './Submissions.svelte';
  import type { Section } from './sections';

  let { data, goto }: { data: AdminData; goto: (s: Section) => void } = $props();
  const survey = $derived(data.survey!);
  const n = $derived(survey.counts.submissions);
  const options = $derived(survey.projects.filter((p) => !p.withdrawn));
  const capacity = $derived(options.reduce((a, p) => a + p.capacity, 0));
  const state = $derived(survey.effectiveState);

  const act = new Action();
  const transition = (to: 'open' | 'closed') =>
    act.run(async () => {
      await api.post(`/api/admin/${survey.slug}/transition`, { to });
      await data.reloadAll();
    }, reasonMessage('transition'));

  const text = $derived(
    state === 'draft'
      ? options.length
        ? t('collect.draft')
        : t('collect.draftNoOptions')
      : state === 'open'
        ? t('collect.open', { n })
        : state === 'deadline_passed'
          ? t('collect.deadline', { n })
          : t('collect.closed', { n }),
  );
</script>

<div class="space-y-10">
  <StepIntro kicker={t('steps.stepN', { n: 2 })} title={t('steps.collect')} {text}>
    {#snippet actions()}
      {#if state === 'draft'}
        {#if options.length}
          <button class="btn-primary btn-lg" disabled={act.busy} onclick={() => transition('open')}>{t('overview.open')}</button>
          <a class="link" href={studentLink(window.location.origin, survey.slug, survey.studentLinkKey)} target="_blank" rel="noopener">{t('collect.preview')} ↗</a>
        {:else}
          <button class="btn-primary btn-lg" onclick={() => goto('options')}>{t('next.addProjects')}</button>
        {/if}
      {:else if state === 'open' || state === 'deadline_passed'}
        {#if n}<button class="btn-primary btn-lg" onclick={() => goto('allocate')}>{t('collect.toAllocate')}</button>{/if}
        <button class="btn-secondary" disabled={act.busy || survey.demo} onclick={() => transition('closed')}>{t('overview.close')}</button>
      {:else}
        <button class="btn-primary btn-lg" onclick={() => goto(state === 'published' ? 'publish' : 'allocate')}>{state === 'published' ? t('steps.publish') : t('collect.toAllocate')}</button>
        {#if state === 'closed'}<button class="link" disabled={act.busy} onclick={() => transition('open')}>{t('overview.reopen')}</button>{/if}
      {/if}
    {/snippet}
    {#if survey.closesAt && (state === 'open' || state === 'draft')}
      <p class="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{t('collect.deadlineAt', { date: formatDate(survey.closesAt, i18n.locale, survey.timezone) })}</p>
    {/if}
  </StepIntro>
  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}

  <section>
    <div class="section-head">
      <h3 class="section-title">{t('collect.shareTitle')}</h3>
    </div>
    <p class="mb-4 text-neutral-700 dark:text-neutral-300">{state === 'draft' ? t('collect.shareDraft') : t('collect.shareHint')}</p>
    <SharePanel {survey} reload={data.reloadSurvey} />
  </section>

  <section>
    <div class="section-head">
      <h3 class="section-title">{t('collect.answersTitle')} <span class="font-sans text-base font-normal text-neutral-500">({n})</span></h3>
    </div>
    {#if n > capacity && capacity > 0}<p class="alert-warn mb-4">{t('overview.capacityWarning', { n: n - capacity })}</p>{/if}
    <Submissions {data} />
  </section>
</div>
