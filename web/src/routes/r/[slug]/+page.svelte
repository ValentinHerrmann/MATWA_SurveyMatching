<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { normalizeName, type FileKind } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import FileList from '$components/FileList.svelte';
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
  let meta = $state<{ title: string; published: boolean; needsCode: boolean } | null>(null);
  let results = $state<Results | null>(null);
  let notFound = $state(false);
  let code = $state('');
  let codeError = $state<string | null>(null);
  let busy = $state(false);
  let query = $state('');

  async function load() {
    try {
      const m = await api.get<{ title: string; published: boolean; needsCode: boolean }>(`/api/r/${slug}`);
      meta = m;
      if (m.published && !m.needsCode) results = await api.get(`/api/r/${slug}/results`);
    } catch (e) {
      if ((e as ApiError).status === 404) notFound = true;
    }
  }
  onMount(load);

  async function unlock(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    codeError = null;
    try {
      await api.post(`/api/r/${slug}/unlock`, { code });
      results = await api.get(`/api/r/${slug}/results`);
    } catch (err) {
      codeError = tError((err as ApiError).code);
    } finally {
      busy = false;
    }
  }

  const q = $derived(normalizeName(query));
  const hit = (n: string) => q.length > 0 && normalizeName(n).includes(q);
  const myProjects = $derived(results && q ? results.projects.filter((p) => p.students.some(hit)) : []);
  const meUnmatched = $derived(results && q ? results.unmatched.some(hit) : false);
</script>

<svelte:head><title>{meta?.title ?? t('app.name')} · {t('results.title')}</title></svelte:head>

{#if notFound}
  <div class="card mx-auto max-w-lg text-center"><h1 class="text-lg font-semibold">{t('student.notFound')}</h1></div>
{:else if !meta}
  <p class="text-center text-slate-500">{t('common.loading')}</p>
{:else if !meta.published}
  <div class="card mx-auto max-w-lg text-center">
    <h1 class="text-xl font-semibold">{meta.title}</h1>
    <p class="mt-2 text-slate-500">{t('results.notYet')}</p>
  </div>
{:else if !results}
  <div class="card mx-auto max-w-md">
    <h1 class="mb-3 text-xl font-semibold">{meta.title}</h1>
    <form class="space-y-3" onsubmit={unlock}>
      <label class="label" for="rcode">{t('results.enterCode')}</label>
      <input id="rcode" class="input font-mono tracking-wider" bind:value={code} autocomplete="off" required />
      {#if codeError}<p class="alert-error" role="alert">{codeError}</p>{/if}
      <button class="btn-primary w-full" disabled={busy}>{t('results.show')}</button>
    </form>
  </div>
{:else}
  <div class="space-y-6">
    <header>
      <p class="text-sm font-semibold tracking-wide text-brand-600 uppercase">{t('results.title')}</p>
      <h1 class="text-2xl font-bold text-slate-900 dark:text-white">{results.title}</h1>
      <p class="text-sm text-slate-500">{t('results.publishedAt', { date: formatDate(results.publishedAt, i18n.locale) })}</p>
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
            <p class="text-sm text-slate-500">{t('results.noHit')}</p>
          {/if}
        </div>
      {/if}
    </div>

    {#if results.files.length}
      <section class="card space-y-3">
        <h2 class="font-semibold">{t('results.files')}</h2>
        <FileList files={results.files} />
      </section>
    {/if}

    <section class="grid gap-4 md:grid-cols-2">
      {#each results.projects as p (p.projectId)}
        <article class="card space-y-3 {q && p.students.some(hit) ? 'ring-2 ring-brand-500' : ''}">
          <div class="flex items-start justify-between gap-2">
            <h2 class="font-semibold">{p.title}</h2>
            <span class="badge shrink-0 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">{p.students.length}/{p.capacity}</span>
          </div>
          {#if p.students.length}
            <ul class="flex flex-wrap gap-1.5">
              {#each p.students as s, i (i)}
                <li class="rounded-lg px-2 py-1 text-sm {hit(s) ? 'bg-brand-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}">{s}</li>
              {/each}
            </ul>
          {:else}
            <p class="text-sm text-slate-500">{t('results.noStudents')}</p>
          {/if}
          {#if p.descriptionMd}
            <details class="text-sm"><summary class="cursor-pointer text-slate-500">{t('common.details')}</summary><Markdown source={p.descriptionMd} class="mt-2" /></details>
          {/if}
          <FileList files={p.files} />
        </article>
      {/each}
    </section>

    {#if results.unmatched.length}
      <section class="card">
        <h2 class="font-semibold">{t('results.unmatched')}</h2>
        <p class="mb-2 text-sm text-slate-500">{t('results.unmatchedHint')}</p>
        <ul class="flex flex-wrap gap-1.5">
          {#each results.unmatched as s, i (i)}
            <li class="rounded-lg px-2 py-1 text-sm {hit(s) ? 'bg-amber-500 text-white' : 'bg-slate-100 dark:bg-slate-800'}">{s}</li>
          {/each}
        </ul>
      </section>
    {/if}
  </div>
{/if}
