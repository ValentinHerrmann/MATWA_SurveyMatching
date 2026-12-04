<script lang="ts">
  import type { AllocationDto, InstanceDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import type { AdminData } from '$lib/adminData.svelte';
  import { api } from '$lib/api';
  import {
    allocationByProjectTable,
    allocationLines,
    allocationTable,
    allocationText,
    fileStem,
    mimeOf,
    toDelimited,
    type AllocationLine,
  } from '$lib/exporters';
  import { copyText, downloadText, formatDate } from '$lib/format';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import { resultsLink } from '$lib/links';
  import ExportMenu from '../ExportMenu.svelte';
  import Modal from '../Modal.svelte';
  import ProfileBar from '../ProfileBar.svelte';
  import type { Section } from './sections';

  let { data, goto }: { data: AdminData; goto: (s: Section) => void } = $props();
  const survey = $derived(data.survey!);
  const subs = $derived(data.subs);
  const allocations = $derived(data.allocations.slice().reverse());

  const names = $derived(new Map(subs.map((s) => [s.id, s.name])));
  const rankings = $derived(new Map(subs.map((s) => [s.id, s.ranking])));
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const canPublishState = $derived(['closed', 'deadline_passed', 'published'].includes(survey.effectiveState));
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

  const main = new Action();
  const edit = new Action();
  const act = (fn: () => Promise<unknown>) => main.run(async () => { await fn(); await data.reloadAll(); });
  function publish(a: AllocationDto) {
    if (confirm(t('matching.confirmPublish'))) act(() => api.post(`/api/admin/${survey.slug}/publish`, { allocationId: a.id }));
  }
  function remove(a: AllocationDto) {
    if (confirm(t('matching.confirmDelete'))) act(() => api.del(`/api/admin/${survey.slug}/allocations/${a.id}`));
  }

  // ------------------------------------------------------------------ exports
  const label = (a: AllocationDto) => `#${a.id} · ${a.algorithm}`;
  function exportAlloc(a: AllocationDto, kind: 'csv' | 'tsv' | 'project' | 'txt' | 'copy') {
    const lines = allocationLines(a, subs, survey.projects);
    const stem = `${fileStem(survey.title)}-allocation-${a.id}`;
    const title = `${survey.title} – ${label(a)}`;
    if (kind === 'copy') return void copyText(allocationText(title, lines, survey.projects, t));
    if (kind === 'txt') return downloadText(`${stem}.txt`, allocationText(title, lines, survey.projects, t), mimeOf('txt'));
    if (kind === 'project') return downloadText(`${stem}-projects.csv`, toDelimited(allocationByProjectTable(lines, survey.projects, t), 'csv'), mimeOf('csv'));
    downloadText(`${stem}.${kind}`, toDelimited(allocationTable(lines, t), kind), mimeOf(kind));
  }
  const exportItems = (a: AllocationDto) => [
    { label: t('export.allocCsv'), onclick: () => exportAlloc(a, 'csv') },
    { label: t('export.allocTsv'), onclick: () => exportAlloc(a, 'tsv') },
    { label: t('export.allocProjectCsv'), onclick: () => exportAlloc(a, 'project') },
    { label: t('export.allocTxt'), onclick: () => exportAlloc(a, 'txt') },
    { label: t('export.allocCopy'), onclick: () => exportAlloc(a, 'copy') },
  ];

  // ------------------------------------------------------------------ details
  let detail = $state<AllocationDto | null>(null);
  let detailOpen = $state(false);
  let detailQuery = $state('');
  let detailSort = $state<'name' | 'project' | 'rank'>('name');
  const detailLines = $derived.by(() => {
    if (!detail) return [] as AllocationLine[];
    const q = detailQuery.trim().toLowerCase();
    const l = allocationLines(detail, subs, survey.projects).filter((x) => !q || x.name.toLowerCase().includes(q) || (x.project ?? '').toLowerCase().includes(q));
    if (detailSort === 'project') l.sort((a, b) => collator.compare(a.project ?? '￿', b.project ?? '￿') || collator.compare(a.name, b.name));
    if (detailSort === 'rank') l.sort((a, b) => (b.rank ?? 99) - (a.rank ?? 99) || collator.compare(a.name, b.name));
    return l;
  });

  // ------------------------------------------------------------------ adjust
  let editOpen = $state(false);
  let editBase = $state<AllocationDto | null>(null);
  let editInst = $state<InstanceDto | null>(null);
  let editAssign = $state<Record<number, number | null>>({});
  let editQuery = $state('');
  let editOnlyIssues = $state(false);
  /** Rows matched by "only issues", fixed when the filter is switched on, so a row does not vanish while it is edited. */
  let issueIds = $state<Set<number>>(new Set());
  function setOnlyIssues(on: boolean) {
    issueIds = on ? new Set(Object.keys(editAssign).map(Number).filter((sid) => rankOf(sid, editAssign[sid] ?? null) !== 1)) : new Set();
    editOnlyIssues = on;
  }
  async function openEdit(a: AllocationDto) {
    edit.error = null;
    editBase = a;
    editQuery = '';
    setOnlyIssues(false);
    if (!(await main.run(async () => (editInst = await api.post<InstanceDto>(`/api/admin/${survey.slug}/instance`, { seed: a.seed }))))) return;
    const included = new Set(Object.values(editInst!.studentMap));
    editAssign = Object.fromEntries(a.assignments.filter((x) => included.has(x.submissionId)).map((x) => [x.submissionId, x.projectId]));
    for (const sid of included) if (!(sid in editAssign)) editAssign[sid] = null;
    editOpen = true;
  }
  const rankOf = (sid: number, pid: number | null) => {
    if (pid === null) return null;
    const i = (rankings.get(sid) ?? []).indexOf(pid);
    return i < 0 ? null : i + 1;
  };
  const editLoad = $derived.by(() => {
    const m = new Map<number, number>();
    for (const v of Object.values(editAssign)) if (v !== null) m.set(v, (m.get(v) ?? 0) + 1);
    return m;
  });
  const editOver = $derived(activeProjects.some((p) => (editLoad.get(p.id) ?? 0) > p.capacity));
  const editRows = $derived.by(() => {
    const q = editQuery.trim().toLowerCase();
    return Object.keys(editAssign)
      .map(Number)
      .filter((sid) => !q || (names.get(sid) ?? '').toLowerCase().includes(q))
      .filter((sid) => !editOnlyIssues || issueIds.has(sid))
      .sort((x, y) => collator.compare(names.get(x) ?? '', names.get(y) ?? ''));
  });
  async function saveEdit() {
    if (!editInst || !editBase) return;
    const [base, ei] = [editBase, editInst];
    const ok = await edit.run(() =>
      api.post(`/api/admin/${survey.slug}/allocations`, {
        instanceHash: ei.instanceHash,
        seed: ei.seed,
        algorithm: t('matching.manual'),
        source: 'manual',
        parentId: base.id,
        label: `${t('matching.basedOn')} #${base.id}`,
        assignments: Object.entries(editAssign).map(([sid, pid]) => ({ submissionId: Number(sid), projectId: pid })),
      }),
    );
    if (ok) editOpen = false;
    await data.reloadAllocations();
  }

  const best = $derived({
    unmatched: Math.min(...allocations.map((a) => a.stats.unmatched)),
    first: Math.max(...allocations.map((a) => a.stats.profile[0] ?? 0)),
    avg: Math.min(...allocations.map((a) => a.stats.averageRank ?? Infinity)),
  });
</script>

<div class="space-y-5">
  {#if survey.status === 'published'}
    <div class="alert-success flex flex-wrap items-center justify-between gap-2">
      <span>{t('matching.isPublished', { date: formatDate(survey.publishedAt ?? 0, i18n.locale, survey.timezone) })}</span>
      <span class="flex gap-2">
        <a class="btn-secondary btn-sm" href={resultsLink(window.location.origin, survey.slug, survey.resultsLinkKey)} target="_blank" rel="noopener">{t('overview.viewResults')} ↗</a>
        <button class="btn-secondary btn-sm" disabled={main.busy} onclick={() => act(() => api.post(`/api/admin/${survey.slug}/unpublish`))}>{t('matching.unpublish')}</button>
      </span>
    </div>
  {/if}
  {#if survey.publishedStale}<p class="alert-warn">{t('overview.publishedStale')}</p>{/if}
  {#if !canPublishState && allocations.length}<p class="alert-warn">{t('matching.closeFirst')}</p>{/if}
  {#if main.error}<p class="alert-error" role="alert">{main.error}</p>{/if}

  <section class="space-y-2">
    <div>
      <h2 class="font-semibold">{t('matching.step3')}</h2>
      <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('matching.step3Hint')}</p>
    </div>
    {#if allocations.length === 0}
      <div class="card flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm text-neutral-500">{t('matching.noAllocations')}</p>
        <button class="btn-primary" onclick={() => goto('matching')}>{t('matching.toMatching')}</button>
      </div>
    {:else}
      <div class="card overflow-x-auto !p-0">
        <table class="w-full text-left text-sm">
          <thead class="border-b border-neutral-200 bg-neutral-50 text-xs text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900/60">
            <tr>
              <th class="px-3 py-2.5 font-medium">{t('matching.allocation')}</th>
              <th class="px-3 py-2.5 text-right font-medium">{t('matching.matched')}</th>
              <th class="px-3 py-2.5 text-right font-medium">{t('matching.unmatched')}</th>
              <th class="px-3 py-2.5 text-right font-medium">{t('matching.firstChoice')}</th>
              <th class="px-3 py-2.5 text-right font-medium">{t('matching.avgRank')}</th>
              <th class="min-w-56 px-3 py-2.5 font-medium">{t('matching.rank')}</th>
              <th class="px-3 py-2.5"><span class="sr-only">{t('subs.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {#each allocations as a (a.id)}
              <tr class="border-b border-neutral-100 align-top last:border-0 dark:border-neutral-800 {a.published ? 'bg-brand-50/70 dark:bg-brand-950/30' : ''}">
                <td class="px-3 py-3">
                  <p class="font-semibold break-words">{label(a)}</p>
                  <p class="text-xs text-neutral-500">{t(`matching.source.${a.source}`)} · {formatDate(a.createdAt, i18n.locale, survey.timezone)}{a.label ? ` · ${a.label}` : ''}</p>
                  <p class="mt-1 flex gap-1">
                    {#if a.published}<span class="badge bg-brand-100 text-brand-800 dark:bg-brand-950/40 dark:text-brand-300">{t('state.published')}</span>{/if}
                    {#if a.stale}<span class="badge bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" title={t('matching.staleHint')}>{t('matching.stale')}</span>{/if}
                  </p>
                </td>
                <td class="px-3 py-3 text-right tabular-nums">{a.stats.matched}</td>
                <td class="px-3 py-3 text-right tabular-nums {a.stats.unmatched ? 'text-red-600 dark:text-red-400' : ''} {a.stats.unmatched === best.unmatched && allocations.length > 1 ? 'font-semibold' : ''}">{a.stats.unmatched}</td>
                <td class="px-3 py-3 text-right tabular-nums {(a.stats.profile[0] ?? 0) === best.first && allocations.length > 1 ? 'font-semibold' : ''}">{a.stats.profile[0] ?? 0}</td>
                <td class="px-3 py-3 text-right tabular-nums {a.stats.averageRank === best.avg && allocations.length > 1 ? 'font-semibold' : ''}">{a.stats.averageRank?.toFixed(2) ?? '–'}</td>
                <td class="px-3 py-3"><ProfileBar profile={a.stats.profile} unmatched={a.stats.unmatched} unranked={a.stats.unranked} total={a.stats.matched + a.stats.unmatched} /></td>
                <td class="px-3 py-3">
                  <div class="flex flex-wrap justify-end gap-1">
                    <button class="btn-primary btn-sm" disabled={main.busy || a.stale || !canPublishState || a.published} onclick={() => publish(a)}>{t('matching.publish')}</button>
                    <button class="btn-secondary btn-sm" onclick={() => { detail = a; detailQuery = ''; detailOpen = true; }}>{t('common.details')}</button>
                    <button class="btn-secondary btn-sm" disabled={a.stale || main.busy} onclick={() => openEdit(a)}>{t('matching.adjust')}</button>
                    <ExportMenu items={exportItems(a)} size="sm" />
                    <button class="btn-ghost btn-sm text-red-600 dark:text-red-400" disabled={main.busy || a.published} onclick={() => remove(a)}>{t('common.delete')}</button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
</div>

<Modal bind:open={detailOpen} title={detail ? label(detail) : ''} wide>
  {#if detail}
    {#if Object.keys(detail.stats.matwa).length}
      <details class="mb-4 text-xs">
        <summary class="cursor-pointer text-neutral-500">MATWA</summary>
        <dl class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
          {#each Object.entries(detail.stats.matwa) as [k, v] (k)}<div><dt class="text-neutral-500">{k}</dt><dd class="font-mono">{v}</dd></div>{/each}
        </dl>
      </details>
    {/if}
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <input class="input max-w-xs" type="search" bind:value={detailQuery} placeholder={t('matching.searchName')} aria-label={t('matching.searchName')} />
      <span class="text-xs text-neutral-500">{detailLines.length}</span>
      <div class="ml-auto"><ExportMenu items={exportItems(detail)} size="sm" /></div>
    </div>
    <table class="w-full text-left text-sm">
      <thead class="text-xs text-neutral-500">
        <tr>
          <th class="py-1"><button class="hover:underline" onclick={() => (detailSort = 'name')}>{t('student.name')}{detailSort === 'name' ? ' ↑' : ''}</button></th>
          <th><button class="hover:underline" onclick={() => (detailSort = 'project')}>{t('matching.project')}{detailSort === 'project' ? ' ↑' : ''}</button></th>
          <th><button class="hover:underline" onclick={() => (detailSort = 'rank')}>{t('matching.rank')}{detailSort === 'rank' ? ' ↓' : ''}</button></th>
        </tr>
      </thead>
      <tbody>
        {#each detailLines as x, i (i)}
          <tr class="border-t border-neutral-100 dark:border-neutral-800">
            <td class="py-1">{x.name}</td>
            <td class={x.project === null ? 'text-red-600 dark:text-red-400' : ''}>{x.project ?? '—'}</td>
            <td class="tabular-nums">{x.rank ?? '—'}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</Modal>

<Modal bind:open={editOpen} title={t('matching.adjustTitle')} wide>
  <div class="sticky -top-4 z-10 -mx-5 -mt-4 mb-3 border-b border-neutral-200 bg-white px-5 pt-4 pb-3 dark:border-neutral-800 dark:bg-neutral-900">
    <p class="mb-2 text-sm text-neutral-600 dark:text-neutral-400">{t('matching.adjustHint')}</p>
    <div class="mb-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto text-xs" aria-label={t('matching.capacityBar')}>
      {#each activeProjects as p (p.id)}
        {@const load = editLoad.get(p.id) ?? 0}
        <span class="badge normal-case {load > p.capacity ? 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400' : load === p.capacity ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'}">{p.title}: {load}/{p.capacity}</span>
      {/each}
    </div>
    <div class="flex flex-wrap items-center gap-3">
      <input class="input max-w-xs py-1" type="search" bind:value={editQuery} placeholder={t('matching.searchName')} aria-label={t('matching.searchName')} />
      <label class="flex items-center gap-2 text-sm"><input type="checkbox" checked={editOnlyIssues} onchange={(e) => setOnlyIssues((e.target as HTMLInputElement).checked)} /> {t('matching.onlyIssues')}</label>
    </div>
  </div>
  <table class="w-full text-left text-sm">
    <tbody>
      {#each editRows as sid (sid)}
        {@const r = rankOf(sid, editAssign[sid] ?? null)}
        <tr class="border-t border-neutral-100 dark:border-neutral-800">
          <td class="py-1.5 pr-2">{names.get(sid)}</td>
          <td class="w-12 text-center text-xs tabular-nums {r === 1 ? 'text-emerald-700 dark:text-emerald-400' : r === null ? 'text-red-600 dark:text-red-400' : 'text-neutral-500'}">{r === null ? '—' : `#${r}`}</td>
          <td class="py-1.5">
            <select class="input py-1" bind:value={editAssign[sid]} aria-label={names.get(sid)}>
              <option value={null}>— {t('matching.unmatched')} —</option>
              {#each activeProjects as p (p.id)}
                {@const pr = rankOf(sid, p.id)}
                <option value={p.id}>{pr !== null ? `#${pr} · ` : ''}{p.title} ({editLoad.get(p.id) ?? 0}/{p.capacity})</option>
              {/each}
            </select>
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
  {#if editOver}<p class="alert-warn mt-3">{t('matching.overCapacity')}</p>{/if}
  {#if edit.error}<p class="alert-error mt-3">{edit.error}</p>{/if}
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={editOver || edit.busy} onclick={saveEdit}>{t('matching.saveAsNew')}</button>
  {/snippet}
</Modal>
