<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { normalizeName, type AdminSurveyDto, type BulkSubmissionResultDto, type SubmissionDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api } from '$lib/api';
  import { buildRows, cellKey, guessColumns, parseTable, TEMPLATE_ANSWERS_CSV, unknownValues, type AnswerRow, type ColumnMap, type Issue, type Resolutions } from '$lib/answerImport';
  import { downloadText } from '$lib/format';
  import { decodeText } from '$lib/importer';
  import { t, type MessageKey } from '$lib/i18n/index.svelte';
  import Modal from './Modal.svelte';
  import InfoTip from './InfoTip.svelte';

  let {
    open = $bindable(false),
    survey,
    subs,
    onimported,
  }: { open?: boolean; survey: AdminSurveyDto; subs: SubmissionDto[]; onimported: () => Promise<unknown> } = $props();

  let text = $state('');
  let map = $state<ColumnMap | null>(null);
  let overwrite = $state(false);
  let resolutions = $state<Resolutions>({});
  let onlyProblems = $state(false);
  let done = $state<string | null>(null);
  let fileInput: HTMLInputElement | undefined = $state();
  const act = new Action();

  const projects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const titles = $derived(new Map(projects.map((p) => [p.id, p.title])));
  const table = $derived(text.trim() ? parseTable(text).rows : []);
  const width = $derived(table.reduce((m, r) => Math.max(m, r.length), 0));
  const existing = $derived(new Set(subs.map((s) => normalizeName(s.name))));

  // Different columns (header row or width changed): guess the mapping again and forget earlier decisions. Editing a
  // cell in the pasted text keeps the column choices and the project mappings.
  const shape = $derived(table.length ? `${width}\u0001${table[0]!.join('\u0001')}` : '');
  $effect(() => {
    void shape;
    const rows = untrack(() => table);
    map = rows.length ? guessColumns(rows) : null;
    resolutions = {};
  });
  // Any new input hides the message of the previous import.
  $effect(() => {
    void text;
    done = null;
  });

  const rows = $derived<AnswerRow[]>(
    map ? buildRows(table, map, { projects, existing, overwrite, minRank: survey.minRank, maxRank: survey.maxRank, resolutions }) : [],
  );
  const unknown = $derived(unknownValues(buildRows(table, map ?? guessColumns([[]]), { projects, existing, overwrite, minRank: 1, maxRank: 1e9 })));
  const counts = $derived({
    ok: rows.filter((r) => r.status === 'ok' || r.status === 'warn').length,
    skip: rows.filter((r) => r.status === 'skip').length,
    error: rows.filter((r) => r.status === 'error').length,
  });
  const anyExisting = $derived(rows.some((r) => r.issues.some((i) => i.code === 'exists')));
  const visible = $derived((onlyProblems ? rows.filter((r) => r.issues.length) : rows).slice(0, 500));

  const colLabel = (i: number) => {
    const head = map?.hasHeader ? table[0]?.[i] : '';
    const sample = table[map?.hasHeader ? 1 : 0]?.[i] ?? '';
    return `${t('aimport.column', { n: i + 1 })}${head ? `: ${head}` : sample ? ` (${sample.slice(0, 20)})` : ''}`;
  };

  function toggleChoice(i: number) {
    if (!map) return;
    map.choices = map.choices.includes(i) ? map.choices.filter((c) => c !== i) : [...map.choices, i].sort((a, b) => a - b);
  }

  async function pickFile(e: Event) {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    text = decodeText(new Uint8Array(await f.arrayBuffer()));
    if (fileInput) fileInput.value = '';
  }

  const issueText = (i: Issue) => t(`aimport.issue.${i.code}` as MessageKey, i as unknown as Record<string, string | number>);
  const statusCls: Record<AnswerRow['status'], string> = {
    ok: 'text-emerald-700 dark:text-emerald-400',
    warn: 'text-amber-700 dark:text-amber-400',
    skip: 'text-neutral-500',
    error: 'text-red-700 dark:text-red-400',
  };

  async function apply() {
    const items = rows.filter((r) => r.status === 'ok' || r.status === 'warn').map((r) => ({ name: r.name, ranking: r.ranking, comment: r.comment }));
    if (!items.length) return;
    const skippedHere = counts.skip; // read now: after the import, every name counts as existing
    let total: BulkSubmissionResultDto = { created: 0, updated: 0, skipped: [] };
    // One request, one transaction on the server: either every row is written or none is.
    const ok = await act.run(async () => {
      try {
        total = await api.post<BulkSubmissionResultDto>(`/api/admin/${survey.slug}/submissions/bulk`, {
          items,
          onConflict: overwrite ? 'overwrite' : 'skip',
        });
      } finally {
        await onimported();
      }
    });
    if (ok) {
      const msg = t('aimport.done', { created: total.created, updated: total.updated, skipped: total.skipped.length + skippedHere });
      text = '';
      await tick(); // let the input reset run first, it clears `done`
      done = msg;
    }
  }
</script>

<Modal bind:open title={t('aimport.title')} wide>
  <div class="space-y-4">
    {#if done}<p class="alert-success" role="status">{done}</p>{/if}
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('aimport.intro')} <InfoTip label={t('help.importAnswers')} text={t('help.importAnswersText')} example={t('help.importAnswersExample')} /></p>
    <div class="flex flex-wrap items-center gap-2">
      <input bind:this={fileInput} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values" class="hidden" onchange={pickFile} />
      <button class="btn-secondary" onclick={() => fileInput?.click()}>{t('aimport.file')}</button>
      <button class="btn-ghost btn-sm" onclick={() => downloadText('submissions-template.csv', '﻿' + TEMPLATE_ANSWERS_CSV + '\r\n', 'text/csv')}>{t('aimport.template')} (CSV)</button>
    </div>
    <textarea class="input min-h-28 font-mono text-xs" bind:value={text} placeholder={t('aimport.paste')} aria-label={t('aimport.paste')}></textarea>

    {#if map && table.length}
      <fieldset class="space-y-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
        <legend class="px-1 text-sm font-semibold">{t('aimport.columns')}</legend>
        <label class="flex items-center gap-2 text-sm"><input type="checkbox" bind:checked={map.hasHeader} /> {t('aimport.hasHeader')}</label>
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="label" for="ai-name">{t('aimport.nameCol')}</label>
            <select id="ai-name" class="input" bind:value={map.name}>
              {#if map.firstName >= 0 && map.lastName >= 0}<option value={-1}>{t('aimport.firstLast')}</option>{/if}
              {#each Array(width) as _, i (i)}<option value={i}>{colLabel(i)}</option>{/each}
            </select>
          </div>
          <div>
            <label class="label" for="ai-comment">{t('aimport.commentCol')}</label>
            <select id="ai-comment" class="input" bind:value={map.comment}>
              <option value={-1}>{t('aimport.none')}</option>
              {#each Array(width) as _, i (i)}<option value={i}>{colLabel(i)}</option>{/each}
            </select>
          </div>
        </div>
        <div>
          <span class="label">{t('aimport.choiceCols')}</span>
          <div class="flex flex-wrap gap-1.5">
            {#each Array(width) as _, i (i)}
              {@const k = map.choices.indexOf(i)}
              <button
                type="button"
                class="rounded border px-2 py-1 text-xs {k >= 0 ? 'border-brand-600 bg-brand-600 text-white dark:border-brand-400 dark:bg-brand-500' : 'border-neutral-300 dark:border-neutral-700'}"
                aria-pressed={k >= 0}
                onclick={() => toggleChoice(i)}>{k >= 0 ? `${k + 1}. ` : ''}{colLabel(i)}</button
              >
            {/each}
          </div>
        </div>
      </fieldset>

      {#if unknown.length}
        <fieldset class="space-y-2 rounded-md border border-amber-300 p-3 dark:border-amber-800">
          <legend class="px-1 text-sm font-semibold">{t('aimport.unknown')}</legend>
          <p class="hint !mt-0">{t('aimport.unknownHint')}</p>
          {#each unknown as u (u)}
            <div class="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <span class="truncate font-mono text-sm" title={u}>{u}</span>
              <select
                class="input py-1"
                aria-label={u}
                value={cellKey(u) in resolutions ? String(resolutions[cellKey(u)]) : ''}
                onchange={(e) => {
                  const v = (e.target as HTMLSelectElement).value;
                  const next = { ...resolutions };
                  if (v === '') delete next[cellKey(u)];
                  else next[cellKey(u)] = v === 'null' ? null : Number(v);
                  resolutions = next;
                }}
              >
                <option value="">{t('aimport.choose')}</option>
                <option value="null">{t('aimport.ignore')}</option>
                {#each projects as p (p.id)}<option value={String(p.id)}>{p.title}</option>{/each}
              </select>
            </div>
          {/each}
        </fieldset>
      {/if}

      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <p class="font-medium" role="status">{t('aimport.summary', counts)}</p>
        {#if anyExisting}
          <label class="flex items-center gap-2">
            {t('aimport.existing')}:
            <select class="input w-auto py-1" bind:value={overwrite}>
              <option value={false}>{t('aimport.skipExisting')}</option>
              <option value={true}>{t('aimport.overwrite')}</option>
            </select>
          </label>
        {/if}
        <label class="ml-auto flex items-center gap-2"><input type="checkbox" bind:checked={onlyProblems} /> {t('aimport.onlyProblems')}</label>
      </div>

      <div class="scroll-x max-h-96 overflow-auto rounded-md border border-neutral-200 dark:border-neutral-800">
        <table class="w-full text-left text-xs">
          <thead class="sticky top-0 bg-neutral-50 text-neutral-500 dark:bg-neutral-900">
            <tr>
              <th class="px-2 py-1.5">{t('aimport.line')}</th>
              <th class="px-2 py-1.5">{t('student.name')}</th>
              <th class="px-2 py-1.5">{t('subs.ranking')}</th>
              <th class="px-2 py-1.5">{t('aimport.notes')}</th>
              <th class="px-2 py-1.5">{t('subs.status')}</th>
            </tr>
          </thead>
          <tbody>
            {#each visible as r (r.line)}
              <tr class="border-t border-neutral-100 align-top dark:border-neutral-800">
                <td class="px-2 py-1 tabular-nums text-neutral-500">{r.line}</td>
                <td class="px-2 py-1">{r.name || '—'}</td>
                <td class="px-2 py-1">{r.ranking.map((id) => titles.get(id)).join(' › ')}</td>
                <td class="px-2 py-1 text-neutral-600 dark:text-neutral-400">{r.issues.map(issueText).join(' · ')}</td>
                <td class="px-2 py-1 font-medium whitespace-nowrap {statusCls[r.status]}">{t(`aimport.status.${r.status}`)}</td>
              </tr>
            {:else}
              <tr><td colspan="5" class="px-2 py-4 text-center text-neutral-500">{t('aimport.empty')}</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
      <p class="hint">{t('aimport.lockedHint')}</p>
    {/if}
    {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
  </div>
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (open = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={act.busy || counts.ok === 0} onclick={apply}>{act.busy ? t('aimport.importing') : t('aimport.apply', { n: counts.ok })}</button>
  {/snippet}
</Modal>
