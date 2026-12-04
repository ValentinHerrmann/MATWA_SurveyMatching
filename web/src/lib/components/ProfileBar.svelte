<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';
  let { profile, unmatched, unranked, total }: { profile: number[]; unmatched: number; unranked: number; total: number } = $props();
  const colors = ['bg-emerald-500', 'bg-lime-500', 'bg-yellow-400', 'bg-amber-500', 'bg-orange-500', 'bg-red-400'];
  const segments = $derived([
    ...profile.map((n, i) => ({ n, cls: colors[Math.min(i, colors.length - 1)]!, label: t('matching.choiceN', { n: i + 1 }) })),
    { n: unranked, cls: 'bg-fuchsia-400', label: t('matching.unranked') },
    { n: unmatched, cls: 'bg-slate-400', label: t('matching.unmatched') },
  ].filter((s) => s.n > 0));
</script>

<div class="w-full">
  <div class="flex h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="img" aria-label={segments.map((s) => `${s.label}: ${s.n}`).join(', ')}>
    {#each segments as s, i (i)}
      <div class={s.cls} style="width: {total ? (s.n / total) * 100 : 0}%" title="{s.label}: {s.n}"></div>
    {/each}
  </div>
  <div class="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
    {#each segments as s, i (i)}
      <span class="inline-flex items-center gap-1"><span class="inline-block h-2 w-2 rounded-full {s.cls}"></span>{s.label}: {s.n}</span>
    {/each}
  </div>
</div>
