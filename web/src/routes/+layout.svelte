<script lang="ts">
  import '../app.css';
  import { onMount, type Snippet } from 'svelte';
  import { i18n, initLocale, setLocale, t } from '$lib/i18n/index.svelte';
  import { initTheme, theme, toggleTheme } from '$lib/theme.svelte';

  let { children }: { children: Snippet } = $props();
  let ready = $state(false);
  onMount(() => {
    initLocale();
    initTheme();
    ready = true;
  });
</script>

<div class="flex min-h-screen flex-col">
  <header class="no-print border-t-4 border-b border-t-brand-700 border-b-neutral-200 dark:border-t-brand-500 bg-white dark:border-b-neutral-800 dark:bg-neutral-900">
    <div class="flex w-full items-center justify-between gap-2 px-safe [--pad-x:0.75rem] sm:[--pad-x:1.5rem] lg:[--pad-x:2rem] pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:gap-4 sm:pt-[max(0.75rem,env(safe-area-inset-top))] sm:pb-3">
      <a href="/" class="flex min-w-0 items-center gap-2 text-neutral-900 sm:gap-3 dark:text-white">
        <img src="/favicon.svg" alt="" class="h-7 w-7 shrink-0" />
        <span class="truncate font-serif text-lg font-semibold">{t('app.name')}</span>
      </a>
      <div class="flex shrink-0 items-center gap-1 sm:gap-4">
      <button
        class="flex h-10 w-10 items-center justify-center rounded sm:h-auto sm:w-auto sm:p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-white"
        onclick={toggleTheme}
        aria-label={theme.dark ? t('app.toLight') : t('app.toDark')}
        title={theme.dark ? t('app.toLight') : t('app.toDark')}
      >
        {#if theme.dark}
          <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></svg>
        {:else}
          <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>
        {/if}
      </button>
      <div class="flex items-center text-sm" role="group" aria-label={t('app.language')}>
        {#each ['de', 'en'] as const as l, i (l)}
          {#if i > 0}<span class="px-1 text-neutral-300 dark:text-neutral-600" aria-hidden="true">|</span>{/if}
          <button
            class="min-h-10 px-2 py-0.5 font-medium sm:min-h-0 sm:px-1 {i18n.locale === l
              ? 'text-brand-700 underline decoration-2 underline-offset-4 dark:text-brand-300'
              : 'text-neutral-500 hover:text-neutral-900 dark:hover:text-white'}"
            aria-pressed={i18n.locale === l}
            onclick={() => setLocale(l)}>{l.toUpperCase()}</button
          >
        {/each}
      </div>
      </div>
    </div>
  </header>
  <main class="w-full min-w-0 flex-1 px-safe [--pad-x:0.75rem] sm:[--pad-x:1.5rem] lg:[--pad-x:2rem] py-5 sm:py-8">
    {#if ready}
      {@render children()}
    {/if}
  </main>
  <footer class="no-print border-t border-neutral-200 bg-white text-xs text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900">
    <div class="flex w-full flex-wrap items-center justify-between gap-2 px-safe [--pad-x:0.75rem] sm:[--pad-x:1.5rem] lg:[--pad-x:2rem] pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <span>{t('app.footer')}</span>
      <nav class="flex flex-wrap gap-x-4 gap-y-2" aria-label={t('legal.imprint')}>
        <a class="underline underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-200" href="/impressum">{t('legal.imprint')}</a>
        <a class="underline underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-200" href="/datenschutz">{t('legal.privacy')}</a>
        <a class="underline underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-200" href="https://matwa.optimalmatching.com/" target="_blank" rel="noopener noreferrer">MATWA</a>
      </nav>
    </div>
  </footer>
</div>
