<script lang="ts">
  import { Action } from '$lib/action.svelte';
  import type { AdminData } from '$lib/adminData.svelte';
  import { api } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import { resultsLink } from '$lib/links';
  import { allocationKind } from '$lib/allocationNames';
  import AllocationView from './AllocationView.svelte';
  import SharePanel from './SharePanel.svelte';
  import StepIntro from './StepIntro.svelte';
  import type { Section } from './sections';

  let { data, goto }: { data: AdminData; goto: (s: Section) => void } = $props();
  const survey = $derived(data.survey!);
  const published = $derived(data.allocations.find((a) => a.published) ?? null);
  const isPublished = $derived(survey.status === 'published');

  const act = new Action();
  function unpublish() {
    if (!confirm(t('publish.confirmUnpublish'))) return;
    act.run(async () => {
      await api.post(`/api/admin/${survey.slug}/unpublish`);
      await data.reloadAll();
    });
  }
</script>

<div class="space-y-10">
  <StepIntro
    kicker={t('steps.stepN', { n: 4 })}
    title={t('steps.publish')}
    text={isPublished ? t('publish.done', { date: formatDate(survey.publishedAt ?? 0, i18n.locale, survey.timezone) }) : t('publish.notYet')}
  >
    {#snippet actions()}
      {#if isPublished}
        <a class="btn-primary btn-lg" href={resultsLink(window.location.origin, survey.slug, survey.resultsLinkKey)} target="_blank" rel="noopener">{t('overview.viewResults')} ↗</a>
        <button class="link" disabled={act.busy} onclick={unpublish}>{t('matching.unpublish')}</button>
      {:else}
        <button class="btn-primary btn-lg" onclick={() => goto('allocate')}>{t('publish.toAllocate')}</button>
      {/if}
    {/snippet}
  </StepIntro>
  {#if survey.publishedStale}
    <p class="alert-warn flex flex-wrap items-center justify-between gap-2">
      <span>{t('overview.publishedStale')}</span>
      <button class="btn-secondary btn-sm" onclick={() => goto('allocate')}>{t('next.republish')}</button>
    </p>
  {/if}
  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}

  <section>
    <div class="section-head"><h3 class="section-title">{t('publish.shareTitle')}</h3></div>
    <p class="mb-4 text-neutral-700 dark:text-neutral-300">{isPublished ? t('publish.shareHint') : t('publish.shareBefore')}</p>
    <SharePanel {survey} reload={data.reloadSurvey} which="results" />
  </section>

  {#if published}
    <section>
      <div class="section-head">
        <h3 class="section-title">{t('publish.listTitle')}</h3>
        <span class="text-sm text-neutral-500">{allocationKind(published) === 'other' ? published.algorithm : t(`alloc.kind.${allocationKind(published)}`)}</span>
      </div>
      <AllocationView allocation={published} subs={data.subs} projects={survey.projects} title={survey.title} print />
    </section>
  {/if}
</div>
