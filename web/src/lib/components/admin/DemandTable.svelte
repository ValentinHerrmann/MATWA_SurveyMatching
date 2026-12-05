<script lang="ts">
  import type { ProjectDto, SubmissionDto } from '@matwa/shared';
  import { demandStats } from '$lib/exporters';
  import { t } from '$lib/i18n/index.svelte';

  let { subs, projects, ranks = 3 }: { subs: SubmissionDto[]; projects: ProjectDto[]; ranks?: number } = $props();
  type SortKey = 'order' | 'first' | 'any' | 'ratio';
  let sort = $state<SortKey>('order');
  const rows = $derived(demandStats(subs, projects.filter((p) => !p.withdrawn)));
  const n = $derived(Math.max(1, Math.min(ranks, rows[0]?.byRank.length ?? 0)));
  const sorted = $derived.by(() => {
    const r = rows.slice();
    if (sort === 'first') r.sort((a, b) => (b.byRank[0] ?? 0) - (a.byRank[0] ?? 0));
    if (sort === 'any') r.sort((a, b) => b.any - a.any);
    if (sort === 'ratio') r.sort((a, b) => (b.byRank[0] ?? 0) / b.capacity - (a.byRank[0] ?? 0) / a.capacity);
    return r;
  });
  const max = $derived(Math.max(1, ...rows.map((r) => r.any)));
</script>

{#if subs.length === 0}
  <p class="text-sm text-neutral-500">{t('demand.empty')}</p>
{:else}
  <div class="scroll-x">
    <table class="w-full text-left text-sm">
      <thead class="text-xs text-neutral-500">
        <tr class="border-b border-neutral-200 dark:border-neutral-800">
          <th class="py-2 pr-3 font-medium"><button class="hover:underline" onclick={() => (sort = 'order')} aria-pressed={sort === 'order'}>{t('matching.project')}</button></th>
          <th class="px-2 py-2 text-right font-medium"><button class="hover:underline" onclick={() => (sort = 'ratio')} aria-pressed={sort === 'ratio'}>{t('field.capacity')}</button></th>
          {#each Array(n) as _, i (i)}
            <th class="px-2 py-2 text-right font-medium">
              {#if i === 0}<button class="hover:underline" onclick={() => (sort = 'first')} aria-pressed={sort === 'first'}>{t('matching.choiceN', { n: 1 })}</button>{:else}{t('matching.choiceN', { n: i + 1 })}{/if}
            </th>
          {/each}
          <th class="px-2 py-2 font-medium"><button class="hover:underline" onclick={() => (sort = 'any')} aria-pressed={sort === 'any'}>{t('demand.any')}</button></th>
        </tr>
      </thead>
      <tbody>
        {#each sorted as r (r.projectId)}
          {@const first = r.byRank[0] ?? 0}
          <tr class="border-b border-neutral-100 last:border-0 dark:border-neutral-800 {r.any === 0 ? 'text-neutral-400' : ''}">
            <td class="max-w-64 truncate py-1.5 pr-3 max-sm:max-w-[40vw]" title={r.title}>{r.title}</td>
            <td class="px-2 py-1.5 text-right tabular-nums">{r.capacity}</td>
            {#each Array(n) as _, i (i)}
              <td class="px-2 py-1.5 text-right tabular-nums {i === 0 && first > r.capacity ? 'font-semibold text-red-700 dark:text-red-400' : ''}">{r.byRank[i] ?? 0}</td>
            {/each}
            <td class="w-40 px-2 py-1.5">
              <div class="flex items-center gap-2">
                <div class="h-2 flex-1 overflow-hidden rounded-sm bg-neutral-100 dark:bg-neutral-800">
                  <div class="h-full bg-brand-600 dark:bg-brand-400" style="width: {(r.any / max) * 100}%"></div>
                </div>
                <span class="w-8 text-right tabular-nums">{r.any}</span>
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
