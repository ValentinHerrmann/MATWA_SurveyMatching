<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';

  /**
   * Marks the read-only demo survey on every page of it, so nobody mistakes it for a real survey or wonders why changes
   * are not saved. `studentHref` (teacher view) links to the student view; `accessCode` is shown to try it out.
   */
  let { view, studentHref = null, accessCode = null }: { view: 'admin' | 'student'; studentHref?: string | null; accessCode?: string | null } = $props();
</script>

<aside
  class="no-print flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-amber-300 border-l-4 border-l-amber-500 bg-amber-50 px-4 py-3 text-amber-950 dark:border-amber-900 dark:border-l-amber-500 dark:bg-amber-950/30 dark:text-amber-100"
  aria-label={t('demo.badge')}
  data-testid="demo-banner"
>
  <div class="min-w-0 flex-1">
    <p class="flex flex-wrap items-center gap-2 font-semibold">
      <span class="badge bg-amber-500 text-white dark:bg-amber-600">{t('demo.badge')}</span>
      {view === 'admin' ? t('demo.adminTitle') : t('demo.studentTitle')}
    </p>
    <p class="mt-1 text-sm">{view === 'admin' ? t('demo.adminText') : t('demo.studentText')}</p>
    {#if accessCode}<p class="mt-1 text-sm">{t('demo.accessCode')}: <strong class="font-mono tracking-wider">{accessCode}</strong></p>{/if}
  </div>
  <div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-medium">
    {#if view === 'admin' && studentHref}
      <a class="underline underline-offset-4" href={studentHref} target="_blank" rel="noopener">{t('demo.toStudent')} ↗</a>
    {:else if view === 'student'}
      <a class="underline underline-offset-4" href="/demo">{t('demo.toAdmin')}</a>
    {/if}
    <a class="btn-primary btn-sm no-underline" href="/new">{t('demo.createOwn')}</a>
  </div>
</aside>
