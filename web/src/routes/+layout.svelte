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
  <header class="no-print border-b border-slate-200 bg-white/80 backdrop-blur dark:border-slate-800 dark:bg-slate-900/80">
    <div class="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
      <a href="/" class="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
        <img src="/favicon.svg" alt="" class="h-7 w-7" />
        <span>{t('app.name')}</span>
      </a>
      <div class="flex items-center gap-1 text-sm" role="group" aria-label={t('app.language')}>
        {#each ['de', 'en'] as const as l (l)}
          <button
            class="rounded-lg px-2 py-1 font-medium {i18n.locale === l
              ? 'bg-brand-100 text-brand-800 dark:bg-brand-900 dark:text-brand-100'
              : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'}"
            aria-pressed={i18n.locale === l}
            onclick={() => setLocale(l)}>{l.toUpperCase()}</button
          >
        {/each}
      </div>
    </div>
  </header>
  <main class="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:py-10">
    {#if ready}
      {@render children()}
    {/if}
  </main>
  <footer class="no-print border-t border-slate-200 py-4 text-center text-xs text-slate-500 dark:border-slate-800">
    {t('app.footer')}
    <a class="underline" href="https://matwa.optimalmatching.com/" target="_blank" rel="noopener noreferrer">MATWA</a>
  </footer>
</div>
