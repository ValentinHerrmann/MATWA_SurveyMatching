<script lang="ts">
  import type { EffectiveState } from '@matwa/shared';
  import { t } from '$lib/i18n/index.svelte';
  let { state }: { state: EffectiveState } = $props();
  const styles: Record<EffectiveState, string> = {
    draft: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    open: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200',
    deadline_passed: 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200',
    closed: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    published: 'bg-brand-100 text-brand-800 dark:bg-brand-900/60 dark:text-brand-200',
  };
</script>

<span class="badge {styles[state]}">{t(`state.${state}`)}</span>
