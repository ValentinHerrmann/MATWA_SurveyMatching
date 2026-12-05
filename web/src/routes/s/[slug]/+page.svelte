<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import type { StudentSurveyDto, StudentSurveyInfoDto, SubmissionReceiptDto } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { formatDate, localTz } from '$lib/format';
  import { linkKeyFromHash, linkKeyHeaders } from '$lib/links';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import CodeForm from '$components/CodeForm.svelte';
  import DemoBanner from '$components/DemoBanner.svelte';
  import FileList from '$components/FileList.svelte';
  import { withoutEmbedded } from '$lib/markdownImages';
  import Markdown from '$components/Markdown.svelte';
  import Modal from '$components/Modal.svelte';
  import RankingEditor from '$components/RankingEditor.svelte';
  import StateBadge from '$components/StateBadge.svelte';

  const slug = $derived(page.params.slug ?? '');
  let info = $state<(StudentSurveyInfoDto & { unlocked: boolean }) | null>(null);
  let survey = $state<StudentSurveyDto | null>(null);
  // Images embedded in the descriptions are shown there, not again as downloads.
  const surveyFiles = $derived(survey ? withoutEmbedded(survey.files, survey.descriptionMd, ...survey.projects.map((p) => p.descriptionMd)) : []);
  let notFound = $state(false);
  let busy = $state(false);
  let name = $state('');
  let ranking = $state<number[]>([]);
  let comment = $state('');
  let confirmOpen = $state(false);
  let submitError = $state<string | null>(null);
  let receipt = $state<SubmissionReceiptDto | null>(null);

  const draftKey = $derived(`draft:${slug}`);
  // Secret part of the link (#k=...); sent as a header, never as part of a URL.
  let linkKey = $state<string | null>(null);
  const keyHeaders = $derived(linkKeyHeaders(linkKey));
  const resultsHref = $derived(`/r/${slug}${info?.resultsLinkKey ? `#k=${info.resultsLinkKey}` : ''}`);

  async function load() {
    linkKey = linkKeyFromHash();
    try {
      const i = await api.get<StudentSurveyInfoDto & { unlocked: boolean }>(`/api/s/${slug}`, linkKeyHeaders(linkKey));
      info = i;
      if (i.unlocked) await loadSurvey();
    } catch (e) {
      if ((e as ApiError).status === 404) notFound = true;
    }
  }

  async function loadSurvey() {
    survey = await api.get(`/api/s/${slug}/survey`);
    try {
      const d = JSON.parse(localStorage.getItem(draftKey) ?? 'null') as { name: string; ranking: number[]; comment: string } | null;
      if (d) {
        name = d.name ?? '';
        ranking = (d.ranking ?? []).filter((id) => survey!.projects.some((p) => p.id === id));
        comment = d.comment ?? '';
      }
    } catch {
      /* ignore */
    }
  }

  $effect(() => {
    if (!survey || receipt) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ name, ranking, comment }));
    } catch {
      /* ignore */
    }
  });

  onMount(() => {
    load();
    // A corrected link (#k=...) pasted into the same tab only changes the hash: start over with the new key.
    const onHash = () => window.location.reload();
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  });

  const canSubmit = $derived(
    !!survey && survey.effectiveState === 'open' && name.trim().length > 0 && ranking.length >= survey.minRank && ranking.length <= survey.maxRank,
  );

  async function submit() {
    busy = true;
    submitError = null;
    // The demo saves nothing: show what a student would see after sending.
    if (survey?.demo) {
      receipt = { name: name.trim(), ranking: ranking.map((id) => ({ id, title: titleOf(id) })), comment: survey.commentEnabled ? comment.trim() || null : null, submittedAt: Date.now() };
      confirmOpen = false;
      busy = false;
      localStorage.removeItem(draftKey);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    try {
      receipt = await api.post(`/api/s/${slug}/submissions`, { name, ranking, comment: survey?.commentEnabled ? comment : null });
      confirmOpen = false;
      localStorage.removeItem(draftKey);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const ae = err as ApiError;
      submitError = ae.code === 'NAME_TAKEN' ? t('student.nameTaken') : tError(ae.code);
    } finally {
      busy = false;
    }
  }

  const tz = localTz();
  const titleOf = (id: number) => survey?.projects.find((p) => p.id === id)?.title ?? '';
</script>

<svelte:head><title>{survey?.title ?? info?.title ?? t('app.name')}</title></svelte:head>

{#if notFound}
  <div class="card mx-auto max-w-lg text-center">
    <h1 class="text-lg font-semibold">{t('student.notFound')}</h1>
    <p class="mt-2 text-sm text-neutral-500">{t('student.notFoundHint')}</p>
  </div>
{:else if !info}
  <p class="text-center text-neutral-500">{t('common.loading')}</p>
{:else if !survey && info.linkStatus === 'invalid' && !info.unlocked}
  <div class="card mx-auto max-w-lg text-center">
    <h1 class="text-lg font-semibold">{t('student.linkInvalid')}</h1>
    <p class="mt-2 text-sm text-neutral-500">{t('student.linkInvalidHint')}</p>
  </div>
{:else if !survey}
  {#if info.demo}<div class="mx-auto mb-6 max-w-3xl"><DemoBanner view="student" accessCode={info.demo.accessCode} /></div>{/if}
  <div class="card mx-auto max-w-md">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h1 class="min-w-0 text-xl font-semibold">{info.title ?? t('student.protectedTitle')}</h1>
      <StateBadge state={info.effectiveState} />
    </div>
    <!-- Reload the info after unlocking: the results link (with its key) is only handed out to unlocked students. -->
    <CodeForm endpoint="/api/s/{slug}/unlock" headers={keyHeaders} label={t('student.enterCode')} submit={t('student.unlock')} onunlocked={load} initial={info.demo?.accessCode ?? ''} />
  </div>
{:else if receipt}
  <div class="space-y-4">
    {#if survey.demo}<DemoBanner view="student" />{/if}
    <div class="alert-success" role="status">
      <h1 class="text-lg font-semibold">{t('student.thanks', { name: receipt.name })}</h1>
      {#if survey.demo}<p class="mt-1" data-testid="demo-not-saved">{t('demo.notSaved')}</p>{:else}<p class="mt-1">{t('student.thanksText')}</p>{/if}
    </div>
    <div class="card">
      <h2 class="font-semibold">{survey.title}</h2>
      <p class="text-sm text-neutral-500">{t('student.receiptAt', { date: formatDate(receipt.submittedAt, i18n.locale) })}</p>
      <ol class="mt-3 space-y-1">
        {#each receipt.ranking as r, i (r.id)}
          <li class="flex gap-3 text-sm"><span class="w-6 shrink-0 font-semibold text-brand-700 dark:text-brand-300">{i + 1}.</span><span class="min-w-0 break-anywhere">{r.title}</span></li>
        {/each}
      </ol>
      {#if receipt.comment}<p class="mt-3 text-sm text-neutral-600 italic">„{receipt.comment}“</p>{/if}
      <button class="btn-secondary no-print mt-4" onclick={() => window.print()}>{t('student.print')}</button>
      {#if survey.demo}<button class="btn-ghost no-print mt-4 ml-2" onclick={() => (receipt = null)}>{t('demo.again')}</button>{/if}
    </div>
  </div>
{:else}
  <div class="space-y-6">
    {#if survey.demo}<DemoBanner view="student" />{/if}
    <header class="space-y-2">
      <div class="flex flex-wrap items-center gap-3">
        <h1 class="text-2xl font-semibold text-neutral-900 sm:text-3xl dark:text-white">{survey.title}</h1>
        <StateBadge state={survey.effectiveState} />
      </div>
      {#if survey.closesAt}
        <p class="text-sm text-neutral-600 dark:text-neutral-400">
          {t('student.deadline')}: <strong>{formatDate(survey.closesAt, i18n.locale)}</strong>
          {#if tz !== survey.timezone}<span class="text-neutral-500"> ({formatDate(survey.closesAt, i18n.locale, survey.timezone)} {survey.timezone})</span>{/if}
        </p>
      {/if}
    </header>

    {#if survey.descriptionMd || surveyFiles.length}
      <section class="grid items-start gap-6 xl:grid-cols-[minmax(0,210mm)_minmax(0,1fr)]">
        {#if survey.descriptionMd}<Markdown source={survey.descriptionMd} />{/if}
        {#if surveyFiles.length}<div class="card"><FileList files={surveyFiles} /></div>{/if}
      </section>
    {/if}

    {#if survey.effectiveState !== 'open'}
      <div class="alert-info">
        {#if survey.effectiveState === 'draft'}{t('student.notOpenYet')}{:else if survey.effectiveState === 'published'}
          {t('student.published')} <a class="underline" href={resultsHref}>{t('student.toResults')}</a>
        {:else}{t('student.closed')}{/if}
      </div>
    {:else}
      <section class="card space-y-5">
        <div>
          <h2 class="text-lg font-semibold">1. {t('student.step1')}</h2>
          <label class="label mt-3" for="name">{t('student.name')}</label>
          <input id="name" class="input max-w-md" bind:value={name} maxlength="100" autocomplete="name" required />
          <p class="hint">{t('student.nameHint')}</p>
        </div>
        <div>
          <h2 class="text-lg font-semibold">2. {t('student.step2')}</h2>
          <p class="mb-4 text-sm text-neutral-600 dark:text-neutral-400">
            {survey.minRank === survey.maxRank
              ? t('student.rankExact', { n: survey.minRank })
              : t('student.rankRange', { min: survey.minRank, max: survey.maxRank })}
            {t('student.rankHow')}
          </p>
          <RankingEditor projects={survey.projects} bind:ranking min={survey.minRank} max={survey.maxRank} />
        </div>
        {#if survey.commentEnabled}
          <div>
            <label class="label" for="comment">{t('student.comment')}</label>
            <textarea id="comment" class="input" rows="3" maxlength="2000" bind:value={comment}></textarea>
          </div>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
          <p class="max-w-prose text-xs text-neutral-500">
            {t('student.draftSaved')}
            {t('legal.studentHint')}
            <a class="underline underline-offset-2" href="/datenschutz" target="_blank" rel="noopener">{t('legal.privacy')}</a>
          </p>
          <button class="btn-primary px-6 py-2.5 max-sm:w-full" disabled={!canSubmit} onclick={() => (confirmOpen = true)}>{t('student.review')}</button>
        </div>
      </section>
    {/if}
  </div>

  <Modal bind:open={confirmOpen} title={t('student.confirmTitle')}>
    <p class="text-sm">{t('student.confirmName')}: <strong>{name}</strong></p>
    <ol class="mt-3 space-y-1">
      {#each ranking as id, i (id)}
        <li class="flex gap-3 text-sm"><span class="w-6 shrink-0 font-semibold text-brand-700 dark:text-brand-300">{i + 1}.</span><span class="min-w-0 break-anywhere">{titleOf(id)}</span></li>
      {/each}
    </ol>
    <p class="alert-warn mt-4">{t('student.confirmFinal')}</p>
    {#if submitError}<p class="alert-error mt-3" role="alert">{submitError}</p>{/if}
    {#snippet footer()}
      <button class="btn-secondary" onclick={() => (confirmOpen = false)}>{t('common.back')}</button>
      <button class="btn-primary" disabled={busy} onclick={submit}>{busy ? t('common.saving') : t('student.submit')}</button>
    {/snippet}
  </Modal>
{/if}
