<script lang="ts">
  import type { AdminSurveyDto, AllocationDto, SubmissionDto } from '@matwa/shared';
  import { t, type MessageKey } from '$lib/i18n/index.svelte';
  import type { Section } from './sections';

  let {
    survey,
    subs,
    allocations,
    current,
    goto,
  }: { survey: AdminSurveyDto; subs: SubmissionDto[]; allocations: AllocationDto[]; current: Section; goto: (s: Section) => void } = $props();

  const active = $derived(survey.projects.filter((p) => !p.withdrawn).length);
  const unlocked = $derived(subs.filter((s) => !s.locked).length);
  const collecting = $derived(survey.effectiveState === 'open' || survey.effectiveState === 'draft');

  interface Item {
    id: Section;
    count?: number | string;
    done?: boolean;
    dot?: string;
  }
  interface Group {
    label: MessageKey | null;
    done?: boolean;
    items: Item[];
  }
  const groups = $derived<Group[]>([
    { label: null, items: [{ id: 'overview' }] },
    {
      label: 'nav.prepare',
      done: active > 0,
      items: [
        { id: 'projects', count: active },
        { id: 'files', count: survey.counts.files },
      ],
    },
    {
      label: 'nav.collect',
      done: survey.counts.submissions > 0 && !collecting,
      items: [{ id: 'submissions', count: survey.counts.submissions, dot: unlocked ? t('nav.unlocked', { n: unlocked }) : undefined }],
    },
    {
      label: 'nav.match',
      done: survey.status === 'published',
      items: [
        { id: 'matching', count: allocations.length || undefined },
        { id: 'results', done: survey.status === 'published', dot: survey.publishedStale ? t('next.hint.stale') : undefined },
      ],
    },
    { label: null, items: [{ id: 'settings' }] },
  ]);
</script>

<nav aria-label={t('admin.sections')} class="no-print">
  <!-- Mobile: one scrollable row. Desktop: grouped vertical list. -->
  <ul class="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:gap-0 lg:overflow-visible lg:pb-0">
    {#each groups as g, gi (gi)}
      {#if g.label}
        <li class="hidden items-center justify-between px-3 pt-4 pb-1 text-[11px] font-semibold tracking-wider text-neutral-500 uppercase lg:flex">
          <span>{t(g.label)}</span>
          {#if g.done}<span class="text-brand-700 dark:text-brand-300" title={t('nav.done')}>✓</span>{/if}
        </li>
      {/if}
      {#each g.items as it (it.id)}
        <li class="shrink-0">
          <a
            href="?tab={it.id}"
            aria-current={current === it.id ? 'page' : undefined}
            class="flex items-center gap-2 rounded px-3 py-2 text-sm whitespace-nowrap {current === it.id
              ? 'bg-brand-50 font-semibold text-brand-800 dark:bg-brand-950/50 dark:text-white'
              : 'text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800'}"
            onclick={(e) => {
              e.preventDefault();
              goto(it.id);
            }}
          >
            <span class="flex-1">{t(`admin.tab.${it.id}` as MessageKey)}</span>
            {#if it.dot}<span class="h-2 w-2 rounded-full bg-amber-500" title={it.dot}><span class="sr-only">{it.dot}</span></span>{/if}
            {#if it.done}<span class="text-brand-700 dark:text-brand-300" aria-label={t('nav.done')}>✓</span>{/if}
            {#if it.count !== undefined}
              <span class="rounded-sm bg-neutral-200/70 px-1.5 text-xs tabular-nums text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">{it.count}</span>
            {/if}
          </a>
        </li>
      {/each}
    {/each}
  </ul>
</nav>
