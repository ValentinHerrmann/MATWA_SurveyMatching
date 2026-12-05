<script lang="ts">
  import type { AdminSurveyDto, AllocationDto } from '@matwa/shared';
  import { t, type MessageKey } from '$lib/i18n/index.svelte';
  import { STEPS, type Section, type Step } from './sections';

  let {
    survey,
    allocations,
    current,
    due,
    goto,
  }: { survey: AdminSurveyDto; allocations: AllocationDto[]; current: Section; due: Step; goto: (s: Section) => void } = $props();

  const options = $derived(survey.projects.filter((p) => !p.withdrawn).length);
  const answers = $derived(survey.counts.submissions);
  const fresh = $derived(allocations.filter((a) => !a.stale).length);

  const info = $derived.by((): Record<Step, { done: boolean; status: string; warn?: boolean }> => {
    const s = survey.effectiveState;
    const collectStatus: Record<typeof s, MessageKey> = {
      draft: 'steps.collect.notStarted',
      open: 'steps.collect.running',
      deadline_passed: 'steps.collect.deadline',
      closed: 'steps.collect.closed',
      published: 'steps.collect.closed',
    };
    return {
      options: { done: options > 0, status: options ? t('steps.options.count', { n: options }) : t('steps.none') },
      collect: { done: (s === 'closed' || s === 'published') && answers > 0, status: t(collectStatus[s], { n: answers }) },
      allocate: {
        done: fresh > 0,
        status: allocations.length ? (fresh ? t('steps.allocate.count', { n: allocations.length }) : t('steps.allocate.outdated')) : t('steps.allocate.none'),
        warn: allocations.length > 0 && !fresh,
      },
      publish: {
        done: survey.status === 'published' && !survey.publishedStale,
        status: survey.status === 'published' ? (survey.publishedStale ? t('steps.publish.stale') : t('steps.publish.done')) : t('steps.publish.notYet'),
        warn: survey.publishedStale,
      },
    };
  });
</script>

<nav aria-label={t('admin.sections')} class="no-print">
  <ol class="sheet grid grid-cols-2 overflow-hidden sm:grid-cols-4">
    {#each STEPS as step, i (step)}
      {@const it = info[step]}
      {@const active = current === step}
      <li class="border-neutral-200 not-first:border-l max-sm:nth-3:border-l-0 max-sm:nth-[n+3]:border-t dark:border-neutral-800">
        <a
          href="?tab={step}"
          aria-current={active ? 'step' : undefined}
          class="flex h-full items-start gap-2 border-b-[3px] px-2.5 py-2.5 sm:gap-3 sm:px-4 sm:py-3 {active
            ? 'border-b-brand-700 bg-brand-50/60 dark:border-b-brand-400 dark:bg-brand-950/40'
            : 'border-b-transparent hover:bg-neutral-50 dark:hover:bg-neutral-800/50'}"
          onclick={(e) => {
            e.preventDefault();
            goto(step);
          }}
        >
          <span
            class="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 font-serif text-xs sm:h-7 sm:w-7 sm:text-sm font-semibold {it.done
              ? 'border-brand-700 bg-brand-700 text-white dark:border-brand-400 dark:bg-brand-400 dark:text-neutral-950'
              : active
                ? 'border-brand-700 text-brand-800 dark:border-brand-300 dark:text-brand-200'
                : 'border-neutral-300 text-neutral-500 dark:border-neutral-600 dark:text-neutral-400'}"
            aria-hidden="true">{it.done ? '✓' : i + 1}</span
          >
          <span class="min-w-0 flex-1">
            <span class="block text-sm leading-snug font-semibold break-anywhere hyphens-auto sm:text-base {active ? 'text-neutral-900 dark:text-white' : 'text-neutral-700 dark:text-neutral-300'}">
              <span class="sr-only">{t('steps.stepN', { n: i + 1 })}:</span>
              {t(`steps.${step}`)}
            </span>
            <span class="block text-xs break-anywhere hyphens-auto {it.warn ? 'text-amber-700 dark:text-amber-400' : 'text-neutral-500 dark:text-neutral-400'}">
              {it.status}{#if it.done}<span class="sr-only"> ({t('nav.done')})</span>{/if}
            </span>
            {#if due === step && !active && i > STEPS.indexOf(current as Step)}
              <span class="mt-1 inline-block text-xs font-semibold text-brand-700 dark:text-brand-300">→ {t('steps.dueNow')}</span>
            {/if}
          </span>
        </a>
      </li>
    {/each}
  </ol>
</nav>
