<script lang="ts">
  import type { EffectiveState } from '@matwa/shared';
  import { t } from '$lib/i18n/index.svelte';
  let { state }: { state: EffectiveState } = $props();
  const styles: Record<EffectiveState, string> = {
    draft: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
    open: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
    deadline_passed: 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
    closed: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
    published: 'bg-brand-50 text-brand-800 dark:bg-brand-950/40 dark:text-brand-200',
  };
</script>

<span class="badge {styles[state]}">{t(`state.${state}`)}</span>
