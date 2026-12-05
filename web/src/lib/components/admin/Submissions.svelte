<script lang="ts">
  import type { SubmissionDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import type { AdminData } from '$lib/adminData.svelte';
  import { api, ApiError } from '$lib/api';
  import { answersTable, answersText, demandStats, demandTable, fileStem, mimeOf, toDelimited, type TableFormat } from '$lib/exporters';
  import { downloadText, formatDate, runPool } from '$lib/format';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import AnswerImportDialog from '../AnswerImportDialog.svelte';
  import ExportMenu from '../ExportMenu.svelte';
  import Modal from '../Modal.svelte';
  import InfoTip from '../InfoTip.svelte';
  import RankingEditor from '../RankingEditor.svelte';
  import DemandTable from './DemandTable.svelte';

  let { data }: { data: AdminData } = $props();
  const survey = $derived(data.survey!);
  const subs = $derived(data.subs);
  /** The demo survey: answers can be opened, filtered and exported, not changed. */
  const ro = $derived(survey.demo);

  type Filter = 'all' | 'unlocked' | 'admin' | 'comment';
  type SortKey = 'name' | 'first' | 'count' | 'date';
  const PAGE = 200;
  let query = $state('');
  let filter = $state<Filter>('all');
  let sortKey = $state<SortKey>('name');
  let sortDir = $state<1 | -1>(1);
  let limit = $state(PAGE);
  let selected = $state<Set<number>>(new Set());
  let progress = $state<string | null>(null);
  let importOpen = $state(false);
  let editOpen = $state(false);
  let editing = $state<{ id: number | null; name: string; ranking: number[]; comment: string; locked: boolean }>({ id: null, name: '', ranking: [], comment: '', locked: true });

  const titles = $derived(new Map(survey.projects.map((p) => [p.id, p.title])));
  const withdrawn = $derived(new Set(survey.projects.filter((p) => p.withdrawn).map((p) => p.id)));
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const position = $derived(new Map(survey.projects.map((p, i) => [p.id, i])));
  const cols = $derived(Math.max(1, Math.min(3, subs.reduce((m, s) => Math.max(m, s.ranking.length), 0))));
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return subs.filter((s) => {
      if (filter === 'unlocked' && s.locked) return false;
      if (filter === 'admin' && s.source !== 'admin') return false;
      if (filter === 'comment' && !s.comment) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || (s.comment ?? '').toLowerCase().includes(q) || s.ranking.some((id) => (titles.get(id) ?? '').toLowerCase().includes(q));
    });
  });
  const sorted = $derived.by(() => {
    const cmp: Record<SortKey, (a: SubmissionDto, b: SubmissionDto) => number> = {
      name: (a, b) => collator.compare(a.name, b.name),
      first: (a, b) => (position.get(a.ranking[0]!) ?? 1e9) - (position.get(b.ranking[0]!) ?? 1e9) || collator.compare(a.name, b.name),
      count: (a, b) => a.ranking.length - b.ranking.length,
      date: (a, b) => a.updatedAt - b.updatedAt,
    };
    return filtered.slice().sort((a, b) => cmp[sortKey](a, b) * sortDir);
  });
  const shown = $derived(sorted.slice(0, limit));
  /** Selected rows that pass the current search and filter: bulk actions never touch rows the teacher cannot see. */
  const picked = $derived(filtered.filter((s) => selected.has(s.id)));
  const allShownSelected = $derived(shown.length > 0 && shown.every((s) => selected.has(s.id)));

  function sortBy(k: SortKey) {
    if (sortKey === k) sortDir = sortDir === 1 ? -1 : 1;
    else {
      sortKey = k;
      sortDir = k === 'date' ? -1 : 1;
    }
  }
  const ariaSort = (k: SortKey) => (sortKey === k ? (sortDir === 1 ? 'ascending' : 'descending') : 'none');

  function toggle(id: number) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selected = next;
  }
  function toggleAll() {
    selected = allShownSelected ? new Set() : new Set(shown.map((s) => s.id));
  }

  const act = new Action();
  const refresh = () => Promise.all([data.reloadSubs(), data.reloadSurvey(), data.reloadAllocations()]);
  const nameTakenMsg = (e: unknown) => (e instanceof ApiError && e.code === 'NAME_TAKEN' ? t('student.nameTaken') : null);

  async function bulk(kind: 'lock' | 'unlock' | 'delete') {
    const ids = picked.map((s) => s.id);
    if (!ids.length) return;
    if (kind === 'delete' && !confirm(t('subs.confirmBulkDelete', { n: ids.length }))) return;
    await act.run(async () => {
      try {
        await runPool(
          ids,
          (id) =>
            kind === 'delete'
              ? api.del(`/api/admin/${survey.slug}/submissions/${id}`)
              : api.patch(`/api/admin/${survey.slug}/submissions/${id}`, { locked: kind === 'lock' }),
          (done) => (progress = t('subs.bulkProgress', { done, total: ids.length })),
        );
        if (kind === 'delete') selected = new Set([...selected].filter((id) => !ids.includes(id)));
      } finally {
        progress = null;
        await refresh();
      }
    });
  }

  function openNew() {
    editing = { id: null, name: '', ranking: [], comment: '', locked: true };
    act.error = null;
    editOpen = true;
  }
  function openEdit(s: SubmissionDto) {
    editing = { id: s.id, name: s.name, ranking: s.ranking.filter((id) => !withdrawn.has(id)), comment: s.comment ?? '', locked: s.locked };
    act.error = null;
    editOpen = true;
  }
  async function save() {
    const body = { name: editing.name, ranking: editing.ranking, comment: editing.comment || null };
    const id = editing.id;
    const ok = await act.run(async () => {
      if (id === null) await api.post(`/api/admin/${survey.slug}/submissions`, body);
      else await api.patch(`/api/admin/${survey.slug}/submissions/${id}`, { ...body, locked: editing.locked });
      await refresh();
    }, nameTakenMsg);
    if (ok) editOpen = false;
  }
  async function removeOne() {
    if (editing.id === null || !confirm(t('subs.confirmDelete', { name: editing.name }))) return;
    const id = editing.id;
    if (await act.run(async () => { await api.del(`/api/admin/${survey.slug}/submissions/${id}`); await refresh(); })) editOpen = false;
  }

  function exportAs(format: TableFormat | 'txt', onlySelected: boolean) {
    const list = onlySelected ? picked : subs;
    const stem = `${fileStem(survey.title)}-submissions`;
    if (format === 'txt') downloadText(`${stem}.txt`, answersText(survey.title, list, survey.projects, t), mimeOf('txt'));
    else
      downloadText(
        `${stem}.${format}`,
        toDelimited(answersTable(list, survey.projects, t, (ms) => formatDate(ms, i18n.locale, survey.timezone)), format),
        mimeOf(format),
      );
  }
  const exportItems = $derived([
    { label: t('export.answersCsv'), onclick: () => exportAs('csv', false) },
    { label: t('export.answersTsv'), onclick: () => exportAs('tsv', false) },
    { label: t('export.answersTxt'), onclick: () => exportAs('txt', false) },
    ...(picked.length ? [{ label: t('export.selectedOnly', { n: picked.length }), onclick: () => exportAs('csv', true) }] : []),
    {
      label: t('export.demandCsv'),
      onclick: () =>
        downloadText(`${fileStem(survey.title)}-demand.csv`, toDelimited(demandTable(demandStats(subs, activeProjects), t, survey.maxRank), 'csv'), mimeOf('csv')),
    },
  ]);

  const th = 'px-3 py-2.5 font-medium whitespace-nowrap';
</script>

<div class="space-y-4">
  <div class="flex flex-wrap items-center gap-2">
    <input class="input w-full sm:max-w-64" type="search" placeholder={t('subs.filter')} bind:value={query} aria-label={t('subs.filter')} oninput={() => (limit = PAGE)} />
    <select class="input w-auto max-sm:flex-1" bind:value={filter} aria-label={t('subs.filterLabel')}>
      <option value="all">{t('subs.filter.all')}</option>
      <option value="unlocked">{t('subs.filter.unlocked')}</option>
      <option value="admin">{t('subs.filter.admin')}</option>
      <option value="comment">{t('subs.filter.comment')}</option>
    </select>
    <span class="text-sm text-neutral-500 tabular-nums">{filtered.length === subs.length ? t('admin.submissionsCount', { n: subs.length }) : t('subs.showing', { shown: filtered.length, total: subs.length })}</span>
    <div class="flex flex-wrap gap-2 max-sm:w-full sm:ml-auto">
      {#if !ro}<button class="btn-secondary" onclick={() => (importOpen = true)} disabled={activeProjects.length === 0}>{t('subs.import')}</button>{/if}
      <ExportMenu items={exportItems} />
      {#if !ro}<button class="btn-primary" onclick={openNew} disabled={activeProjects.length === 0}>+ {t('subs.add')}</button>{/if}
    </div>
  </div>

  {#if picked.length}
    <div class="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-md border border-brand-300 bg-brand-50 px-3 py-2 text-sm shadow-sm dark:border-brand-800 dark:bg-brand-950">
      <span class="font-medium">{t('subs.selected', { n: picked.length })}</span>
      {#if !ro}
        <button class="btn-secondary btn-sm" disabled={act.busy} onclick={() => bulk('lock')}>{t('subs.lock')}</button>
        <button class="btn-secondary btn-sm" disabled={act.busy} onclick={() => bulk('unlock')}>{t('subs.unlock')}</button>
        <button class="btn-secondary btn-sm text-red-700 dark:text-red-400" disabled={act.busy} onclick={() => bulk('delete')}>{t('common.delete')}</button>
      {/if}
      {#if progress}<span role="status" class="text-neutral-600 dark:text-neutral-300">{progress}</span>{/if}
      <button class="btn-ghost btn-sm ml-auto" onclick={() => (selected = new Set())}>{t('subs.clearSelection')}</button>
    </div>
  {/if}
  {#if act.error && !editOpen}<p class="alert-error" role="alert">{act.error}</p>{/if}

  <div class="sheet scroll-x">
    <table class="w-full text-left text-sm">
      <thead class="border-b border-neutral-200 bg-neutral-50 text-xs text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900/60">
        <tr>
          <th class="w-8 px-3 py-2.5"><input type="checkbox" checked={allShownSelected} onchange={toggleAll} aria-label={t('subs.selectAll')} /></th>
          <th class={th} aria-sort={ariaSort('name')}><button class="hover:underline" onclick={() => sortBy('name')}>{t('student.name')} {sortKey === 'name' ? (sortDir === 1 ? '↑' : '↓') : ''}</button></th>
          {#each Array(cols) as _, i (i)}
            <th class={th} aria-sort={i === 0 ? ariaSort('first') : undefined}>
              {#if i === 0}<button class="hover:underline" onclick={() => sortBy('first')}>{t('matching.choiceN', { n: 1 })} {sortKey === 'first' ? (sortDir === 1 ? '↑' : '↓') : ''}</button>{:else}{t('matching.choiceN', { n: i + 1 })}{/if}
            </th>
          {/each}
          <th class="{th} text-right" aria-sort={ariaSort('count')}><button class="hover:underline" onclick={() => sortBy('count')} title={t('subs.count')}># {sortKey === 'count' ? (sortDir === 1 ? '↑' : '↓') : ''}</button></th>
          <th class={th}>{t('subs.status')}</th>
          <th class={th} aria-sort={ariaSort('date')}><button class="hover:underline" onclick={() => sortBy('date')}>{t('subs.submitted')} {sortKey === 'date' ? (sortDir === 1 ? '↑' : '↓') : ''}</button></th>
        </tr>
      </thead>
      <tbody>
        {#each shown as s (s.id)}
          <tr class="border-b border-neutral-100 last:border-0 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-800/40 {selected.has(s.id) ? 'bg-brand-50/60 dark:bg-brand-950/30' : ''}">
            <td class="px-3 py-1.5"><input type="checkbox" checked={selected.has(s.id)} onchange={() => toggle(s.id)} aria-label={t('subs.select', { name: s.name })} /></td>
            <td class="max-w-56 px-3 py-1.5">
              <button class="block max-w-full truncate text-left font-medium text-brand-800 hover:underline dark:text-brand-200" onclick={() => openEdit(s)} title={t('subs.openRow', { name: s.name })}>{s.name}</button>
              {#if s.comment}<span class="block max-w-full truncate text-xs text-neutral-500 italic" title={s.comment}>„{s.comment}“</span>{/if}
            </td>
            {#each Array(cols) as _, i (i)}
              {@const pid = s.ranking[i]}
              <td class="max-w-48 truncate px-3 py-1.5 {pid !== undefined && withdrawn.has(pid) ? 'line-through opacity-60' : ''}" title={pid !== undefined ? titles.get(pid) : ''}>{pid !== undefined ? titles.get(pid) : ''}</td>
            {/each}
            <td class="px-3 py-1.5 text-right tabular-nums">{s.ranking.length}</td>
            <td class="px-3 py-1.5 whitespace-nowrap">
              {#if !s.locked}<span class="badge bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{t('subs.unlocked')}</span>{/if}
              {#if s.source === 'admin'}<span class="badge bg-neutral-100 text-neutral-600 dark:bg-neutral-800">{t('subs.byAdmin')}</span>{/if}
            </td>
            <td class="px-3 py-1.5 whitespace-nowrap text-neutral-500">{formatDate(s.updatedAt, i18n.locale, survey.timezone)}</td>
          </tr>
        {:else}
          <tr><td colspan={cols + 5} class="px-4 py-8 text-center text-neutral-500">{subs.length ? t('subs.noMatch') : t('subs.empty')}</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if sorted.length > shown.length}
    <div class="text-center">
      <button class="btn-secondary" onclick={() => (limit += PAGE)}>{t('subs.showMore')} ({t('subs.showing', { shown: shown.length, total: sorted.length })})</button>
    </div>
  {/if}
  <p class="hint flex items-center gap-1.5">{t('subs.lockHint')} <InfoTip label={t('help.locked')} text={t('help.lockedText')} /></p>

  {#if subs.length}
    <details class="mt-4">
      <summary class="link cursor-pointer no-underline">{t('demand.title')}</summary>
      <p class="hint mb-3">{t('demand.hint')}</p>
      <DemandTable {subs} projects={survey.projects} ranks={Math.min(survey.maxRank, 5)} />
    </details>
  {/if}
</div>

<Modal bind:open={editOpen} title={editing.id === null ? t('subs.add') : ro ? editing.name : t('subs.edit')} wide>
  <fieldset class="space-y-4" disabled={ro}>
    <div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <div>
        <label class="label" for="sn">{t('student.name')}</label>
        <input id="sn" class="input" bind:value={editing.name} maxlength="100" />
      </div>
      {#if editing.id !== null}
        <label class="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" bind:checked={editing.locked} /> {t('subs.locked')}</label>
      {/if}
    </div>
    <RankingEditor projects={activeProjects} bind:ranking={editing.ranking} min={1} max={activeProjects.length} showDetails={false} disabled={ro} />
    <div>
      <label class="label" for="sc">{t('student.comment')}</label>
      <textarea id="sc" class="input" rows="2" bind:value={editing.comment} maxlength="2000"></textarea>
    </div>
    {#if act.error}<p class="alert-error">{act.error}</p>{/if}
  </fieldset>
  {#snippet footer()}
    {#if editing.id !== null && !ro}<button class="btn-ghost mr-auto text-red-600 dark:text-red-400" disabled={act.busy} onclick={removeOne}>{t('common.delete')}</button>{/if}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{ro ? t('common.close') : t('common.cancel')}</button>
    {#if !ro}<button class="btn-primary" disabled={act.busy || !editing.name.trim() || editing.ranking.length === 0} onclick={save}>{t('common.save')}</button>{/if}
  {/snippet}
</Modal>

<AnswerImportDialog bind:open={importOpen} {survey} {subs} onimported={refresh} />
