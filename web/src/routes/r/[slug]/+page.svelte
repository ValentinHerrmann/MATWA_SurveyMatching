<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { normalizeName, type FileKind, type ResultsInfoDto } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { linkKeyFromHash, linkKeyHeaders } from '$lib/links';
  import { formatDate } from '$lib/format';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import CodeForm from '$components/CodeForm.svelte';
  import FileList from '$components/FileList.svelte';
  import { withoutEmbedded } from '$lib/markdownImages';
  import Markdown from '$components/Markdown.svelte';

  type RFile = { uuid: string; filename: string; size: number; mime: string; kind: FileKind; missing: boolean };
  interface Results {
    title: string;
    descriptionMd: string;
    publishedAt: number;
    projects: { projectId: number; title: string; descriptionMd: string; capacity: number; students: string[]; files: RFile[] }[];
    unmatched: string[];
    files: RFile[];
  }

  const slug = $derived(page.params.slug ?? '');
  let meta = $state<ResultsInfoDto | null>(null);
  let results = $state<Results | null>(null);
  // Images embedded in the descriptions are shown there, not again as downloads.
  const generalFiles = $derived(results ? withoutEmbedded(results.files, results.descriptionMd, ...results.projects.map((p) => p.descriptionMd)) : []);
  let notFound = $state(false);
  let unlockError = $state<string | null>(null);
  let query = $state('');
  // Secret part of the link (#k=...); sent as a header, never as part of a URL.
  let keyHeaders = $state<Record<string, string>>({});

  async function load() {
    keyHeaders = linkKeyHeaders(linkKeyFromHash());
    try {
      const m = await api.get<ResultsInfoDto>(`/api/r/${slug}`, keyHeaders);
      meta = m;
      if (!m.published) return;
      if (m.unlocked) await loadResults();
      else if (!m.needsCode && m.linkStatus !== 'invalid') {
        // Public results: the link key alone opens them; this starts a session so files can be opened too.
        try {
          await api.post(`/api/r/${slug}/unlock`, {}, keyHeaders);
        } catch (e) {
          // Only a rejected key means the link is wrong; anything else (e.g. too many attempts) is shown as it is.
          if ((e as ApiError).status === 401) meta = { ...m, linkStatus: 'invalid' };
          else unlockError = tError((e as ApiError).code);
          return;
        }
        await loadResults();
      }
    } catch (e) {
      if ((e as ApiError).status === 404) notFound = true;
    }
  }
  onMount(() => {
    load();
    // A corrected link (#k=...) pasted into the same tab only changes the hash: start over with the new key.
    const onHash = () => window.location.reload();
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  });

  const loadResults = async () => {
    results = await api.get(`/api/r/${slug}/results`);
  };

  const q = $derived(normalizeName(query));
  const hit = (n: string) => q.length > 0 && normalizeName(n).includes(q);
  const myProjects = $derived(results && q ? results.projects.filter((p) => p.students.some(hit)) : []);
  const meUnmatched = $derived(results && q ? results.unmatched.some(hit) : false);
</script>

<svelte:head><title>{results?.title ?? meta?.title ?? t('app.name')} · {t('results.title')}</title></svelte:head>

{#if notFound}
  <div class="card mx-auto max-w-lg text-center"><h1 class="text-lg font-semibold">{t('student.notFound')}</h1></div>
{:else if !meta}
  <p class="text-center text-neutral-500">{t('common.loading')}</p>
{:else if !meta.unlocked && meta.linkStatus === 'invalid'}
  <div class="card mx-auto max-w-lg text-center">
    <h1 class="text-lg font-semibold">{t('student.linkInvalid')}</h1>
    <p class="mt-2 text-sm text-neutral-500">{t('student.linkInvalidHint')}</p>
  </div>
{:else if !meta.published}
  <div class="card mx-auto max-w-lg text-center">
    <h1 class="text-xl font-semibold">{meta.title ?? t('results.title')}</h1>
    <p class="mt-2 text-neutral-500">{t('results.notYet')}</p>
  </div>
{:else if !results && meta.needsCode}
  <div class="card mx-auto max-w-md">
    <h1 class="mb-3 text-xl font-semibold">{meta.title ?? t('results.title')}</h1>
    <CodeForm endpoint="/api/r/{slug}/unlock" headers={keyHeaders} label={t('results.enterCode')} submit={t('results.show')} onunlocked={loadResults} />
  </div>
{:else if !results && unlockError}
  <div class="card mx-auto max-w-lg text-center"><p class="alert-error" role="alert">{unlockError}</p></div>
{:else if !results}
  <p class="text-center text-neutral-500">{t('common.loading')}</p>
{:else}
  <div class="space-y-6">
    <header>
      <p class="text-sm font-semibold tracking-wide text-brand-600 dark:text-brand-300 uppercase">{t('results.title')}</p>
      <h1 class="text-2xl font-bold text-neutral-900 dark:text-white">{results.title}</h1>
      <p class="text-sm text-neutral-500">{t('results.publishedAt', { date: formatDate(results.publishedAt, i18n.locale) })}</p>
    </header>

    <div class="card">
      <label class="label" for="search">{t('results.search')}</label>
      <input id="search" class="input max-w-md" bind:value={query} placeholder={t('results.searchPlaceholder')} />
      {#if q}
        <div class="mt-3" aria-live="polite">
          {#if myProjects.length}
            {#each myProjects as p (p.projectId)}
              <p class="alert-success">{t('results.foundIn', { project: p.title })}</p>
            {/each}
          {:else if meUnmatched}
            <p class="alert-warn">{t('results.foundUnmatched')}</p>
          {:else}
            <p class="text-sm text-neutral-500">{t('results.noHit')}</p>
          {/if}
        </div>
      {/if}
    </div>

    {#if generalFiles.length}
      <section class="card space-y-3">
        <h2 class="font-semibold">{t('results.files')}</h2>
        <FileList files={generalFiles} />
      </section>
    {/if}

    <section class="grid gap-4 md:grid-cols-2 2xl:grid-cols-3 [&>*]:min-w-0">
      {#each results.projects as p (p.projectId)}
        <article class="card space-y-3 {q && p.students.some(hit) ? 'ring-2 ring-brand-600' : ''}">
          <div class="flex items-start justify-between gap-2">
            <h2 class="min-w-0 font-semibold">{p.title}</h2>
            <span class="badge shrink-0 bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">{p.students.length}/{p.capacity}</span>
          </div>
          {#if p.students.length}
            <ul class="flex flex-wrap gap-1.5">
              {#each p.students as s, i (i)}
                <li class="rounded px-2 py-1 text-sm {hit(s) ? 'bg-brand-600 dark:bg-brand-500 text-white' : 'bg-neutral-100 dark:bg-neutral-800'}">{s}</li>
              {/each}
            </ul>
          {:else}
            <p class="text-sm text-neutral-500">{t('results.noStudents')}</p>
          {/if}
          {#if p.descriptionMd}
            <details class="text-sm"><summary class="cursor-pointer text-neutral-500">{t('common.details')}</summary><Markdown source={p.descriptionMd} class="mt-2" /></details>
          {/if}
          <FileList files={withoutEmbedded(p.files, p.descriptionMd)} />
        </article>
      {/each}
    </section>

    {#if results.unmatched.length}
      <section class="card">
        <h2 class="font-semibold">{t('results.unmatched')}</h2>
        <p class="mb-2 text-sm text-neutral-500">{t('results.unmatchedHint')}</p>
        <ul class="flex flex-wrap gap-1.5">
          {#each results.unmatched as s, i (i)}
            <li class="rounded px-2 py-1 text-sm {hit(s) ? 'bg-amber-500 text-white' : 'bg-neutral-100 dark:bg-neutral-800'}">{s}</li>
          {/each}
        </ul>
      </section>
    {/if}
  </div>
{/if}
