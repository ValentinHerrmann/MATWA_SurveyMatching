<script lang="ts">
  import '../app.css';
  import { onMount, type Snippet } from 'svelte';
  import { i18n, initLocale, setLocale, t } from '$lib/i18n/index.svelte';

  let { children }: { children: Snippet } = $props();
  let ready = $state(false);
  onMount(() => {
    initLocale();
    ready = true;
  });
</script>

<div class="flex min-h-screen flex-col">
  <header class="no-print border-t-4 border-b border-t-brand-700 border-b-neutral-200 bg-white dark:border-b-neutral-800 dark:bg-neutral-900">
    <div class="flex w-full items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
      <a href="/" class="flex items-center gap-3 text-neutral-900 dark:text-white">
        <img src="/favicon.svg" alt="" class="h-7 w-7" />
        <span class="font-serif text-lg font-semibold">{t('app.name')}</span>
      </a>
      <div class="flex items-center text-sm" role="group" aria-label={t('app.language')}>
        {#each ['de', 'en'] as const as l, i (l)}
          {#if i > 0}<span class="px-1 text-neutral-300 dark:text-neutral-600" aria-hidden="true">|</span>{/if}
          <button
            class="px-1 py-0.5 font-medium {i18n.locale === l
              ? 'text-brand-700 underline decoration-2 underline-offset-4 dark:text-brand-300'
              : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-white'}"
            aria-pressed={i18n.locale === l}
            onclick={() => setLocale(l)}>{l.toUpperCase()}</button
          >
        {/each}
      </div>
    </div>
  </header>
  <main class="w-full flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
    {#if ready}
      {@render children()}
    {/if}
  </main>
  <footer class="no-print border-t border-neutral-200 bg-white text-xs text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900">
    <div class="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-6 lg:px-8">
      <span>{t('app.footer')}</span>
      <a class="underline underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-200" href="https://matwa.optimalmatching.com/" target="_blank" rel="noopener noreferrer">MATWA</a>
    </div>
  </footer>
</div>
