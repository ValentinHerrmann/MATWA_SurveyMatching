<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';
  let { profile, unmatched, unranked, total }: { profile: number[]; unmatched: number; unranked: number; total: number } = $props();
  // Sequential: darker = better choice.
  const colors = [
    'bg-brand-800 dark:bg-brand-200',
    'bg-brand-600 dark:bg-brand-300',
    'bg-brand-400 dark:bg-brand-400',
    'bg-brand-300 dark:bg-brand-500',
    'bg-brand-200 dark:bg-brand-600',
    'bg-brand-100 dark:bg-brand-700',
  ];
  const segments = $derived([
    ...profile.map((n, i) => ({ n, cls: colors[Math.min(i, colors.length - 1)]!, label: t('matching.choiceN', { n: i + 1 }) })),
    { n: unranked, cls: 'bg-amber-500', label: t('matching.unranked') },
    { n: unmatched, cls: 'bg-neutral-400 dark:bg-neutral-600', label: t('matching.unmatched') },
  ].filter((s) => s.n > 0));
</script>

<div class="w-full">
  <div class="flex h-3 w-full overflow-hidden rounded-sm bg-neutral-100 dark:bg-neutral-800" role="img" aria-label={segments.map((s) => `${s.label}: ${s.n}`).join(', ')}>
    {#each segments as s, i (i)}
      <div class={s.cls} style="width: {total ? (s.n / total) * 100 : 0}%" title="{s.label}: {s.n}"></div>
    {/each}
  </div>
  <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-neutral-500">
    {#each segments as s, i (i)}
      <span class="inline-flex items-center gap-1"><span class="inline-block h-2 w-2 rounded-sm {s.cls}"></span>{s.label}: {s.n}</span>
    {/each}
  </div>
</div>
