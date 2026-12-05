<script lang="ts">
  import type { AllocationDto, ProjectDto, SubmissionDto } from '@matwa/shared';
  import {
    allocationByProjectTable,
    allocationGroups,
    allocationLines,
    allocationTable,
    allocationText,
    fileStem,
    mimeOf,
    toDelimited,
  } from '$lib/exporters';
  import { copyText, downloadText } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import ExportMenu from '../ExportMenu.svelte';

  /** One allocation, seen from both sides: who got which option, and who is in each option. */
  let {
    allocation,
    subs,
    projects,
    title,
    print = false,
  }: { allocation: AllocationDto; subs: SubmissionDto[]; projects: ProjectDto[]; title: string; print?: boolean } = $props();

  let view = $state<'option' | 'student'>('option');
  let query = $state('');
  let sort = $state<'name' | 'option' | 'rank'>('name');
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

  const lines = $derived(allocationLines(allocation, subs, projects));
  const q = $derived(query.trim().toLowerCase());
  const hit = (s: string | null) => !q || (s ?? '').toLowerCase().includes(q);

  const studentRows = $derived.by(() => {
    const l = lines.filter((x) => hit(x.name) || hit(x.project));
    if (sort === 'option') l.sort((a, b) => collator.compare(a.project ?? '￿', b.project ?? '￿') || collator.compare(a.name, b.name));
    if (sort === 'rank') l.sort((a, b) => (b.rank ?? 99) - (a.rank ?? 99) || collator.compare(a.name, b.name));
    return l;
  });
  const groups = $derived(
    allocationGroups(lines, projects)
      .map((g) => ({ ...g, shown: hit(g.title) ? g.people : g.people.filter((p) => hit(p.name)) }))
      .filter((g) => !q || g.shown.length),
  );

  const choice = (rank: number | null, assigned: boolean) => (!assigned ? '—' : rank === null ? t('alloc.notChosen') : t('matching.choiceN', { n: rank }));

  const stem = $derived(`${fileStem(title)}-${allocation.id}`);
  const exportItems = $derived([
    { label: t('export.allocProjectCsv'), onclick: () => downloadText(`${stem}-options.csv`, toDelimited(allocationByProjectTable(lines, projects, t), 'csv'), mimeOf('csv')) },
    { label: t('export.allocCsv'), onclick: () => downloadText(`${stem}.csv`, toDelimited(allocationTable(lines, t), 'csv'), mimeOf('csv')) },
    { label: t('export.allocTsv'), onclick: () => downloadText(`${stem}.tsv`, toDelimited(allocationTable(lines, t), 'tsv'), mimeOf('tsv')) },
    { label: t('export.allocTxt'), onclick: () => downloadText(`${stem}.txt`, allocationText(title, lines, projects, t), mimeOf('txt')) },
    { label: t('export.allocCopy'), onclick: () => void copyText(allocationText(title, lines, projects, t)) },
  ]);

  const seg = (on: boolean) =>
    `px-3 py-1.5 text-sm font-medium ${on ? 'bg-brand-700 text-white dark:bg-brand-500' : 'bg-white text-neutral-700 hover:bg-neutral-50 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800'}`;
</script>

<div class="space-y-4">
  <div class="no-print flex flex-wrap items-center gap-3">
    <div class="inline-flex overflow-hidden rounded border max-sm:w-full max-sm:[&>button]:flex-1 border-neutral-300 dark:border-neutral-700" role="group" aria-label={t('alloc.view')}>
      <button type="button" class={seg(view === 'option')} aria-pressed={view === 'option'} onclick={() => (view = 'option')}>{t('alloc.byOption')}</button>
      <button type="button" class="{seg(view === 'student')} border-l border-neutral-300 dark:border-neutral-700" aria-pressed={view === 'student'} onclick={() => (view = 'student')}>
        {t('alloc.byStudent')}
      </button>
    </div>
    <input class="input min-w-0 flex-1 sm:max-w-60 sm:flex-none" type="search" bind:value={query} placeholder={t('matching.searchName')} aria-label={t('matching.searchName')} />
    <div class="ml-auto flex items-center gap-3">
      {#if print}<button type="button" class="link" onclick={() => window.print()}>{t('student.print')}</button>{/if}
      <ExportMenu items={exportItems} size="sm" />
    </div>
  </div>

  {#if view === 'option'}
    <ul class="grid gap-x-8 gap-y-5 md:grid-cols-2">
      {#each groups as g (g.projectId ?? 'none')}
        {@const over = g.capacity !== null && g.people.length > g.capacity}
        <li class="break-inside-avoid">
          <div class="flex items-baseline justify-between gap-3 border-b border-neutral-300 pb-1 dark:border-neutral-700">
            <h4 class="min-w-0 font-semibold break-anywhere {g.projectId === null ? 'text-red-700 dark:text-red-400' : 'text-neutral-900 dark:text-white'}">{g.title ?? t('alloc.withoutPlace')}</h4>
            {#if g.capacity !== null}
              <span class="shrink-0 text-sm tabular-nums {over ? 'font-semibold text-red-700 dark:text-red-400' : 'text-neutral-500'}">{t('alloc.places', { n: g.people.length, max: g.capacity })}</span>
            {:else}
              <span class="shrink-0 text-sm text-neutral-500 tabular-nums">{g.people.length}</span>
            {/if}
          </div>
          {#if g.shown.length}
            <ol class="mt-1 text-sm">
              {#each g.shown as p, i (i)}
                <li class="flex justify-between gap-3 py-0.5">
                  <span class="min-w-0 break-anywhere">{p.name}</span>
                  {#if g.projectId !== null}
                    <span class="shrink-0 text-xs tabular-nums {p.rank === 1 ? 'text-neutral-400' : p.rank === null ? 'text-amber-700 dark:text-amber-400' : 'text-neutral-500'}">{choice(p.rank, true)}</span>
                  {/if}
                </li>
              {/each}
            </ol>
          {:else}
            <p class="mt-1 text-sm text-neutral-500 italic">{t('results.noStudents')}</p>
          {/if}
        </li>
      {:else}
        <li class="text-sm text-neutral-500">{t('subs.noMatch')}</li>
      {/each}
    </ul>
  {:else}
    <table class="w-full text-left text-sm">
      <thead class="border-b border-neutral-300 text-xs text-neutral-500 dark:border-neutral-700">
        <tr>
          <th class="py-1.5 pr-3 font-medium"><button class="hover:underline" onclick={() => (sort = 'name')}>{t('student.name')}{sort === 'name' ? ' ↑' : ''}</button></th>
          <th class="py-1.5 pr-3 font-medium"><button class="hover:underline" onclick={() => (sort = 'option')}>{t('matching.project')}{sort === 'option' ? ' ↑' : ''}</button></th>
          <th class="py-1.5 font-medium"><button class="hover:underline" onclick={() => (sort = 'rank')}>{t('alloc.choice')}{sort === 'rank' ? ' ↓' : ''}</button></th>
        </tr>
      </thead>
      <tbody class="rows">
        {#each studentRows as x, i (i)}
          <tr>
            <td class="py-1.5 pr-3 break-anywhere">{x.name}</td>
            <td class="py-1.5 pr-3 break-anywhere {x.project === null ? 'text-red-700 dark:text-red-400' : ''}">{x.project ?? t('alloc.withoutPlace')}</td>
            <td class="py-1.5 text-neutral-600 dark:text-neutral-400">{choice(x.rank, x.project !== null)}</td>
          </tr>
        {:else}
          <tr><td colspan="3" class="py-4 text-neutral-500">{t('subs.noMatch')}</td></tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>
