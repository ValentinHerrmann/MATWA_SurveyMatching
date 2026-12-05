<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import type { PublicConfigDto } from '@matwa/shared';
  import { api } from '$lib/api';
  import { t } from '$lib/i18n/index.svelte';

  /** Whether the server offers the read-only demo survey. */
  let demo = $state(false);
  onMount(() => {
    api.get<PublicConfigDto>('/api/config').then((c) => (demo = c.demo), () => {});
  });

  let link = $state('');
  let linkError = $state(false);
  function openLink(e: SubmitEvent) {
    e.preventDefault();
    try {
      const u = new URL(link.trim(), window.location.origin);
      if (u.origin !== window.location.origin || !/^\/(s|r|a)\/[a-z0-9]+$/.test(u.pathname)) throw new Error();
      if (u.pathname.startsWith('/a/')) window.location.href = u.pathname + u.hash;
      else goto(u.pathname);
    } catch {
      linkError = true;
    }
  }
</script>

<svelte:head><title>{t('app.name')}</title></svelte:head>

<div class="grid gap-5 sm:gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
  <section class="card">
    <h1 class="text-2xl font-semibold text-neutral-900 sm:text-4xl dark:text-white">{t('home.title')}</h1>
    <p class="mt-4 max-w-prose text-base text-neutral-600 dark:text-neutral-400">{t('home.subtitle')}</p>
    <div class="mt-6 flex flex-wrap items-center gap-3">
      <a href="/new" class="btn-primary px-5 py-2.5 text-base max-sm:w-full">{t('home.create')}</a>
      {#if demo}<a href="/demo" class="btn-secondary px-5 py-2.5 text-base max-sm:w-full" data-testid="home-demo">{t('home.demo')}</a>{/if}
    </div>
    {#if demo}<p class="mt-2 text-sm text-neutral-600 dark:text-neutral-400">{t('home.demoHint')}</p>{/if}

    <ol class="mt-10 grid border-t border-neutral-200 sm:grid-cols-3 dark:border-neutral-800">
      {#each ['home.step1', 'home.step2', 'home.step3'] as const as key, i (key)}
        <li class="border-neutral-200 py-4 sm:pr-6 sm:not-first:border-l sm:not-first:pl-6 dark:border-neutral-800">
          <span class="font-serif text-2xl font-semibold text-brand-700 dark:text-brand-300">{i + 1}</span>
          <p class="mt-1 text-sm text-neutral-700 dark:text-neutral-300">{t(key)}</p>
        </li>
      {/each}
    </ol>
  </section>

  <section class="card self-start">
    <h2 class="text-lg font-semibold">{t('home.haveLink')}</h2>
    <form class="mt-3 flex gap-2" onsubmit={openLink}>
      <input class="input min-w-0 flex-1" bind:value={link} placeholder="https://…/s/abc123" aria-label={t('home.haveLink')} oninput={() => (linkError = false)} />
      <button class="btn-secondary">{t('home.open')}</button>
    </form>
    {#if linkError}<p class="mt-2 text-sm text-red-700 dark:text-red-400">{t('home.badLink')}</p>{/if}
  </section>
</div>
