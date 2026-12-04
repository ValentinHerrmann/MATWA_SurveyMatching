<script lang="ts">
  import type { AdminData } from '$lib/adminData.svelte';
  import { demandStats, demandTable, fileStem, mimeOf, toDelimited } from '$lib/exporters';
  import { downloadText, formatDate } from '$lib/format';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import DemandTable from './DemandTable.svelte';
  import SharePanel from './SharePanel.svelte';
  import type { Section } from './sections';

  let { data, goto }: { data: AdminData; goto: (s: Section) => void } = $props();
  const survey = $derived(data.survey!);
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const capacity = $derived(activeProjects.reduce((a, p) => a + p.capacity, 0));
  const expiresSoon = $derived(survey.expiresAt - Date.now() < 14 * 86_400_000);
  const unlocked = $derived(data.subs.filter((s) => !s.locked).length);
  const n = $derived(survey.counts.submissions);

  function exportDemand() {
    const rows = demandTable(demandStats(data.subs, activeProjects), t, survey.maxRank);
    downloadText(`${fileStem(survey.title)}-demand.csv`, toDelimited(rows, 'csv'), mimeOf('csv'));
  }

  const tiles = $derived([
    { label: t('overview.projects'), value: String(activeProjects.length), go: 'projects' as Section },
    { label: t('overview.capacity'), value: String(capacity), go: 'projects' as Section },
    { label: t('overview.submissions'), value: String(n), sub: capacity ? `${Math.round((n / capacity) * 100)} %` : '', go: 'submissions' as Section },
    { label: t('student.deadline'), value: survey.closesAt ? formatDate(survey.closesAt, i18n.locale, survey.timezone) : t('overview.noDeadline'), go: 'settings' as Section, small: true },
    { label: t('overview.expires'), value: formatDate(survey.expiresAt, i18n.locale, survey.timezone), go: 'settings' as Section, small: true },
  ]);
</script>

<div class="space-y-6">
  {#if expiresSoon}<p class="alert-warn">{t('overview.expiresSoon', { date: formatDate(survey.expiresAt, i18n.locale, survey.timezone) })}</p>{/if}
  {#if survey.publishedStale}<p class="alert-warn">{t('overview.publishedStale')}</p>{/if}
  {#if n > capacity && capacity > 0}<p class="alert-warn">{t('overview.capacityWarning', { n: n - capacity })}</p>{/if}
  {#if unlocked}
    <p class="alert-info flex flex-wrap items-center justify-between gap-2">
      <span>{t('nav.unlocked', { n: unlocked })} – {t('subs.lockHint')}</span>
      <button class="btn-secondary btn-sm" onclick={() => goto('submissions')}>{t('admin.tab.submissions')}</button>
    </p>
  {/if}

  <dl class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
    {#each tiles as tile (tile.label)}
      <button class="card !p-4 text-left hover:border-brand-400 dark:hover:border-brand-600" onclick={() => goto(tile.go)}>
        <dt class="text-xs text-neutral-500">{tile.label}</dt>
        <dd class="mt-1 {tile.small ? 'text-sm' : 'text-2xl'} font-semibold text-neutral-900 tabular-nums dark:text-white">
          {tile.value}
          {#if tile.sub}<span class="ml-1 text-sm font-normal text-neutral-500">{tile.sub}</span>{/if}
        </dd>
      </button>
    {/each}
  </dl>

  <section class="card space-y-3">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="font-semibold">{t('demand.title')}</h2>
        <p class="hint">{t('demand.hint')}</p>
      </div>
      {#if data.subs.length}<button class="btn-secondary btn-sm" onclick={exportDemand}>{t('export.demandCsv')}</button>{/if}
    </div>
    <DemandTable subs={data.subs} projects={survey.projects} ranks={Math.min(survey.maxRank, 5)} />
  </section>

  <section class="card space-y-3">
    <h2 class="font-semibold">{t('overview.share')}</h2>
    <SharePanel {survey} reload={data.reloadSurvey} />
  </section>
</div>
