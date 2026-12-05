<script lang="ts">
  import { extractMatching, parseMatching, ParseError, type AllocationDto, type InstanceDto, type PublicConfigDto } from '@matwa/shared';
  import { Action, reasonMessage } from '$lib/action.svelte';
  import type { AdminData } from '$lib/adminData.svelte';
  import { api, ApiError } from '$lib/api';
  import { copyText, downloadText, formatDate } from '$lib/format';
  import { checkInstance, runAlgorithm } from '$lib/matws';
  import { allocationLabels, allocationName } from '$lib/allocationNames';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import Modal from '../Modal.svelte';
  import InfoTip from '../InfoTip.svelte';
  import ProfileBar from '../ProfileBar.svelte';
  import AllocationView from './AllocationView.svelte';
  import StepIntro from './StepIntro.svelte';
  import type { Section } from './sections';

  let { data, config, goto }: { data: AdminData; config: PublicConfigDto; goto: (s: Section) => void } = $props();
  const survey = $derived(data.survey!);
  const subs = $derived(data.subs);
  const allocations = $derived(data.allocations.slice().reverse());
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const names = $derived(new Map(subs.map((s) => [s.id, s.name])));
  const titles = $derived(new Map(survey.projects.map((p) => [p.id, p.title])));
  const rankings = $derived(new Map(subs.map((s) => [s.id, s.ranking])));
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const surveyOpen = $derived(survey.effectiveState === 'open' || survey.effectiveState === 'draft');
  /** The demo survey shows stored MATWA results; nothing new can be saved. */
  const ro = $derived(survey.demo);
  const canCalculate = $derived(activeProjects.length > 0 && subs.length > 0 && !ro);

  /** MATWA/parse errors carry a readable message; API errors are translated. */
  const errorText = (e: unknown) => (e instanceof ApiError ? tError(e.code) : e instanceof Error ? e.message : String(e));
  const loadAll = () => Promise.all([data.reloadSubs(), data.reloadAllocations()]);

  // ------------------------------------------------------------------ calculating
  let inst = $state<InstanceDto | null>(null);
  let algs = $state<Record<string, string> | null>(null);
  let selected = $state<Record<string, boolean>>({});
  let runState = $state<Record<string, { status: 'running' | 'done' | 'error'; message?: string }>>({});
  let running = $state(false);
  let progress = $state<{ done: number; total: number } | null>(null);
  /** Ids of the results of the last calculation, marked as new. */
  let fresh = $state<Set<number>>(new Set());
  const calc = new Action();
  const advanced = new Action();
  const paste = new Action();

  async function buildInstance() {
    await loadAll();
    inst = await api.post<InstanceDto>(`/api/admin/${survey.slug}/instance`, {});
  }

  async function saveAllocation(source: 'matws' | 'paste', algorithm: string, text: string, stats: Record<string, string>, raw?: unknown) {
    if (!inst) throw new Error('no instance');
    const parsed = parseMatching(text, inst.studentMap, inst.projectMap);
    const assignments = Object.values(inst.studentMap).map((sid) => ({ submissionId: sid, projectId: parsed.assigned.get(sid) ?? null }));
    await api.post(`/api/admin/${survey.slug}/allocations`, {
      instanceHash: inst.instanceHash,
      seed: inst.seed,
      algorithm,
      source,
      assignments,
      matwaStats: stats,
      ...(raw !== undefined ? { rawResult: raw } : {}),
    });
  }

  /** Runs the algorithms one after another and stores each result; returns the error messages. */
  async function runAlgorithms(list: string[]): Promise<string[]> {
    const before = new Set(data.allocations.map((a) => a.id));
    const errors: string[] = [];
    running = true;
    progress = { done: 0, total: list.length };
    try {
      for (const [i, a] of list.entries()) {
        runState[a] = { status: 'running' };
        try {
          const raw = await runAlgorithm(config.matwsUrl, a, inst!.text);
          const { text, stats } = extractMatching(raw);
          await saveAllocation('matws', a, text, stats, raw);
          runState[a] = { status: 'done' };
        } catch (e) {
          runState[a] = { status: 'error', message: errorText(e) };
          errors.push(errorText(e));
        }
        progress = { done: i + 1, total: list.length };
      }
      await data.reloadAllocations();
      fresh = new Set(data.allocations.map((a) => a.id).filter((id) => !before.has(id)));
    } finally {
      running = false;
      progress = null;
    }
    return errors;
  }

  /** The one-button path: prepare the data, ask MATWA which methods fit, run all of them. */
  async function calculate() {
    advanced.error = null;
    runState = {};
    await calc.run(
      async () => {
        await buildInstance();
        algs = await checkInstance(config.matwsUrl, inst!.text);
        selected = Object.fromEntries(Object.keys(algs).map((k) => [k, true]));
        if (!Object.keys(algs).length) throw new Error(t('alloc.noMethod'));
        const errors = await runAlgorithms(Object.keys(algs));
        if (errors.length === Object.keys(algs).length) throw new Error(errors[0]);
      },
      (e) => reasonMessage('instance')(e) ?? (e instanceof ApiError ? null : t('alloc.calcError', { msg: errorText(e) })),
    );
    running = false;
    progress = null;
  }

  // Advanced (MATWA tools): the same steps, one at a time.
  const prepare = () =>
    advanced.run(async () => {
      algs = null;
      runState = {};
      await buildInstance();
    }, reasonMessage('instance'));
  const check = () =>
    advanced.run(async () => {
      algs = await checkInstance(config.matwsUrl, inst!.text);
      selected = Object.fromEntries(Object.keys(algs).map((k) => [k, true]));
    }, (e) => t('matching.matwsError', { msg: errorText(e) }));
  const runSelected = () => advanced.run(() => runAlgorithms(Object.keys(algs ?? {}).filter((a) => selected[a])));

  let showText = $state(false);
  let pasteOpen = $state(false);
  let pasteText = $state('');
  let pasteAlg = $state('');
  async function submitPaste() {
    const ok = await paste.run(
      () => saveAllocation('paste', pasteAlg.trim() || t('matching.pasted'), pasteText, {}),
      (e) => (e instanceof ParseError ? t('matching.parseError', { msg: e.message }) : null),
    );
    if (ok) {
      pasteOpen = false;
      pasteText = '';
    }
    await data.reloadAllocations();
  }
  const legend = $derived(
    inst
      ? [
          `# ${survey.title}`,
          '# Students (MATWA id -> name)',
          ...Object.entries(inst.studentMap).map(([k, v]) => `${k}\t${names.get(v) ?? v}`),
          '# Projects (MATWA id -> title)',
          ...Object.entries(inst.projectMap).map(([k, v]) => `${k}\t${titles.get(v) ?? v}`),
        ].join('\n')
      : '',
  );

  // ------------------------------------------------------------------ comparing
  /** Fewest people without a place, then most first choices, then most second choices, …, then lowest average. */
  function better(a: AllocationDto, b: AllocationDto): number {
    if (a.stats.unmatched !== b.stats.unmatched) return a.stats.unmatched - b.stats.unmatched;
    const n = Math.max(a.stats.profile.length, b.stats.profile.length);
    for (let i = 0; i < n; i++) {
      const d = (b.stats.profile[i] ?? 0) - (a.stats.profile[i] ?? 0);
      if (d) return d;
    }
    return (a.stats.averageRank ?? Infinity) - (b.stats.averageRank ?? Infinity) || b.id - a.id;
  }
  const recommended = $derived.by(() => {
    const pool = allocations.filter((a) => !a.stale);
    return (pool.length ? pool : allocations).slice().sort(better)[0] ?? null;
  });
  /** Shown at once: the recommended one, the published one and the teacher's own adjustments. Others are folded. */
  const featured = $derived(allocations.filter((a) => a === recommended || a.published || (a.source === 'manual' && !a.stale)));
  const others = $derived(allocations.filter((a) => !featured.includes(a)));
  let othersOpen = $state(false);

  /** Answers that were added or changed after the allocation was calculated. */
  const changedSince = (a: AllocationDto) => subs.filter((s) => s.updatedAt > a.createdAt).length;
  const time = (ms: number) => formatDate(ms, i18n.locale, survey.timezone);
  /** Alternatives are named by what they are good at; the MATWA algorithm is a muted detail. */
  const labels = $derived(allocationLabels(data.allocations));
  const nameOf = (a: AllocationDto): string => allocationName(a, labels, t);
  const explain = (a: AllocationDto): string | null => {
    const kind = labels.get(a.id)?.kind;
    return kind && kind !== 'other' && kind !== 'pasted' ? t(`alloc.kindText.${kind}`) : null;
  };
  const originText = (a: AllocationDto) => {
    if (a.source === 'manual') {
      const parent = data.allocations.find((p) => p.id === a.parentId);
      return parent ? t('alloc.origin.manual', { name: nameOf(parent) }) : t('alloc.kind.manual');
    }
    if (a.source === 'paste') return t('alloc.origin.paste') + (a.algorithm ? ` · ${a.algorithm}` : '');
    return `MATWA: ${a.algorithm}`;
  };

  // ------------------------------------------------------------------ actions
  const main = new Action();
  const act = (fn: () => Promise<unknown>) => main.run(async () => { await fn(); await data.reloadAll(); }, reasonMessage('transition'));
  function publish(a: AllocationDto) {
    const mustClose = survey.effectiveState === 'open' || survey.effectiveState === 'draft';
    if (!confirm(mustClose ? t('alloc.confirmClosePublish', { name: nameOf(a) }) : t('alloc.confirmPublish', { name: nameOf(a) }))) return;
    act(async () => {
      if (mustClose) await api.post(`/api/admin/${survey.slug}/transition`, { to: 'closed' });
      await api.post(`/api/admin/${survey.slug}/publish`, { allocationId: a.id });
    }).then((ok) => ok && goto('publish'));
  }
  function remove(a: AllocationDto) {
    if (confirm(t('matching.confirmDelete'))) act(() => api.del(`/api/admin/${survey.slug}/allocations/${a.id}`));
  }

  let detail = $state<AllocationDto | null>(null);
  let detailOpen = $state(false);

  // ------------------------------------------------------------------ adjust
  const edit = new Action();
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
</script>

<div class="space-y-10">
  <StepIntro kicker={t('steps.stepN', { n: 3 })} title={t('steps.allocate')} text={t('alloc.intro')}>
    {#if survey.effectiveState === 'open'}<p class="mt-2 max-w-3xl text-neutral-700 dark:text-neutral-300">{t('alloc.interim')}</p>{/if}
    {#snippet actions()}
      <button class="btn-primary btn-lg" onclick={calculate} disabled={calc.busy || running || !canCalculate}>
        {running || calc.busy ? t('alloc.calculating') : allocations.length ? t('alloc.recalculate') : t('alloc.calculate')}
      </button>
      {#if progress}<span class="text-sm text-neutral-600 dark:text-neutral-400" role="status">{t('alloc.progress', { done: progress.done, total: progress.total })}</span>{/if}
      {#if ro}<span class="max-w-md text-sm text-neutral-600 dark:text-neutral-400">{t('demo.calculated')}</span>
      {:else if !canCalculate}<span class="text-sm text-neutral-600 dark:text-neutral-400">{activeProjects.length ? t('alloc.needAnswers') : t('alloc.needOptions')}</span>{/if}
    {/snippet}
  </StepIntro>

  {#if ro}<p class="alert-info">{t('demo.compareHint')}</p>{/if}
  {#if calc.error}<p class="alert-error" role="alert">{calc.error}</p>{/if}
  {#if inst && inst.excluded.length}
    <p class="alert-warn">{t('matching.excludedHint', { names: inst.excluded.map((e) => names.get(e.submissionId) ?? e.submissionId).join(', ') })}</p>
  {/if}
  {#if inst && Object.keys(inst.studentMap).length > inst.totalCapacity}
    <p class="alert-warn">{t('overview.capacityWarning', { n: Object.keys(inst.studentMap).length - inst.totalCapacity })}</p>
  {/if}
  {#if main.error}<p class="alert-error" role="alert">{main.error}</p>{/if}

  <section>
    <div class="section-head">
      <h3 class="section-title flex items-center gap-2">{t('alloc.resultsTitle')} <InfoTip label={t('help.recommended')} text={t('help.recommendedText')} /></h3>
      {#if recommended && !recommended.stale && !recommended.published}<p class="text-sm text-neutral-600 dark:text-neutral-400">{t('alloc.resultsHint')}</p>{/if}
    </div>
    {#if allocations.length === 0}
      <p class="text-neutral-600 dark:text-neutral-400">{t('alloc.noResults')}</p>
    {:else}
      <ul class="sheet rows">
        {#each featured as a (a.id)}{@render row(a)}{/each}
      </ul>
      {#if others.length}
        <button class="link mt-3" aria-expanded={othersOpen} onclick={() => (othersOpen = !othersOpen)}>
          {othersOpen ? t('alloc.hideOthers') : t('alloc.showOthers', { n: others.length })}
        </button>
        {#if othersOpen}
          <ul class="sheet rows mt-3">
            {#each others as a (a.id)}{@render row(a)}{/each}
          </ul>
        {/if}
      {/if}
    {/if}
  </section>

  <details class="group">
    <summary class="cursor-pointer text-sm font-medium text-neutral-600 dark:text-neutral-400">{t('alloc.advanced')}</summary>
    <div class="mt-4 space-y-4 border-l-2 border-neutral-300 pl-4 text-sm dark:border-neutral-700">
      <p class="text-neutral-600 dark:text-neutral-400">{t('alloc.advancedHint')}</p>
      <div class="flex flex-wrap gap-2">
        <button class="btn-secondary btn-sm" onclick={prepare} disabled={advanced.busy || running || !activeProjects.length || !subs.length}>{inst ? t('matching.rebuild') : t('matching.build')}</button>
        {#if inst}
          <button class="btn-secondary btn-sm" onclick={() => (showText = !showText)}>{showText ? t('common.hide') : t('matching.showText')}</button>
          <button class="btn-secondary btn-sm" onclick={() => copyText(inst!.text)}>{t('matching.copyText')}</button>
          <button class="btn-secondary btn-sm" onclick={() => downloadText(`matwa-${survey.slug}.txt`, inst!.text)}>{t('matching.downloadText')}</button>
          <button class="btn-secondary btn-sm" onclick={() => downloadText(`matwa-${survey.slug}-legend.tsv`, legend)}>{t('matching.downloadLegend')}</button>
          {#if !ro}<button class="btn-secondary btn-sm" onclick={() => (pasteOpen = true)}>{t('matching.pasteManual')}</button>{/if}
        {/if}
        <a class="btn-ghost btn-sm" href="https://matwa.optimalmatching.com/" target="_blank" rel="noopener noreferrer">{t('matching.openMatwa')} ↗</a>
      </div>
      {#if inst && showText}
        <div class="grid gap-3 md:grid-cols-2">
          <pre class="max-h-72 min-w-0 overflow-auto rounded-md bg-neutral-100 p-3 text-xs dark:bg-neutral-800">{inst.text}</pre>
          <pre class="max-h-72 min-w-0 overflow-auto rounded-md bg-neutral-100 p-3 text-xs dark:bg-neutral-800">{legend}</pre>
        </div>
      {/if}
      {#if inst}
        {#if !algs}
          <button class="btn-secondary btn-sm" onclick={check} disabled={advanced.busy}>{t('matching.check')}</button>
        {:else}
          <fieldset class="space-y-2">
            <legend class="label">{t('matching.algorithms')}</legend>
            {#each Object.entries(algs) as [name, desc] (name)}
              <label class="flex items-start gap-2">
                <input type="checkbox" class="mt-1" bind:checked={selected[name]} disabled={running} />
                <span class="flex-1"><span class="font-medium">{name}</span><br /><span class="text-xs text-neutral-500">{desc}</span></span>
                {#if runState[name]}
                  <span class="text-xs {runState[name].status === 'error' ? 'text-red-600 dark:text-red-400' : runState[name].status === 'done' ? 'text-emerald-600 dark:text-emerald-400' : 'text-neutral-500'}">
                    {runState[name].status === 'running' ? t('matching.running') : runState[name].status === 'done' ? '✓ ' + t('matching.done') : '✕ ' + runState[name].message}
                  </span>
                {/if}
              </label>
            {/each}
          </fieldset>
          <button class="btn-secondary btn-sm" onclick={runSelected} disabled={running || ro || !Object.values(selected).some(Boolean)}>{running ? t('matching.running') : t('matching.run')}</button>
        {/if}
      {/if}
      {#if advanced.error}<p class="alert-error" role="alert">{advanced.error}</p>{/if}
      <p class="hint">{t('matching.privacy')}</p>
    </div>
  </details>
</div>

{#snippet row(a: AllocationDto)}
  {@const total = a.stats.matched + a.stats.unmatched}
  {@const changed = changedSince(a)}
  <li class="px-4 py-4 sm:px-5 {a.stale ? 'border-l-4 border-l-amber-500 bg-amber-50/50 dark:bg-amber-950/20' : a === recommended ? 'border-l-4 border-l-brand-700 dark:border-l-brand-400' : ''}">
    <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div class="min-w-0">
        <p class="flex flex-wrap items-center gap-2">
          <span class="font-semibold break-anywhere text-neutral-900 dark:text-white">{nameOf(a)}</span>
          {#if a === recommended && !a.stale}<span class="badge bg-brand-100 text-brand-800 dark:bg-brand-950 dark:text-brand-200">{t('alloc.recommended')}</span>{/if}
          {#if a.published}<span class="badge bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">{t('matching.published')}</span>{/if}
          {#if a.stale}<span class="badge bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-300">{t('matching.stale')}</span>{/if}
          {#if fresh.has(a.id)}<span class="badge bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">{t('alloc.new')}</span>{/if}
        </p>
        {#if explain(a)}<p class="text-sm text-neutral-700 dark:text-neutral-300">{explain(a)}</p>{/if}
        <p class="text-xs text-neutral-500" data-testid="alloc-origin">{originText(a)} · {time(a.createdAt)}</p>
        {#if labels.get(a.id)?.sameAs}<p class="text-xs text-neutral-500">{t('alloc.sameAs', { name: nameOf(labels.get(a.id)!.sameAs!) })}</p>{/if}
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button class="btn-secondary btn-sm" onclick={() => { detail = a; detailOpen = true; }}>{t('alloc.showList')}</button>
        {#if !a.published}
          <button class="{a === recommended && !a.stale ? 'btn-primary' : 'btn-secondary'} btn-sm" disabled={main.busy || a.stale || ro} onclick={() => publish(a)}>
            {surveyOpen ? t('alloc.closeAndPublish') : t('matching.publish')}
          </button>
        {/if}
        <button class="link" disabled={a.stale || main.busy} onclick={() => openEdit(a)}>{t('matching.adjust')}</button>
        {#if !a.published && !ro}<button class="link !text-red-700 dark:!text-red-400" disabled={main.busy} onclick={() => remove(a)}>{t('common.delete')}</button>{/if}
      </div>
    </div>
    <p class="mt-2 text-neutral-800 dark:text-neutral-200">
      {t('alloc.summary', { n: a.stats.profile[0] ?? 0, total })}{#if a.stats.unmatched}<span class="text-red-700 dark:text-red-400">{' · '}{t('alloc.summaryUnmatched', { n: a.stats.unmatched })}</span>{/if}
    </p>
    <div class="mt-2 max-w-xl"><ProfileBar profile={a.stats.profile} unmatched={a.stats.unmatched} unranked={a.stats.unranked} {total} /></div>
    {#if a.stale}
      <p class="mt-2 text-sm text-amber-900 dark:text-amber-300">
        {changed ? t('alloc.staleChanged', { n: changed }) : t('alloc.staleOther')}
        <button class="link ml-1" disabled={running || calc.busy || !canCalculate} onclick={calculate}>{t('alloc.recalculate')}</button>
      </p>
    {/if}
  </li>
{/snippet}

<Modal bind:open={detailOpen} title={detail ? nameOf(detail) : ''} wide>
  {#if detail}
    <AllocationView allocation={detail} {subs} projects={survey.projects} title={survey.title} />
    <details class="mt-6 text-xs">
      <summary class="cursor-pointer text-neutral-500">{t('alloc.technical')}</summary>
      <dl class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        <div><dt class="text-neutral-500">{t('matching.algorithmName')}</dt><dd>{detail.algorithm}</dd></div>
        <div><dt class="text-neutral-500">{t('matching.avgRank')}</dt><dd class="tabular-nums">{detail.stats.averageRank?.toFixed(2) ?? '–'}</dd></div>
        <div class="min-w-0"><dt class="text-neutral-500">Seed</dt><dd class="font-mono break-all">{detail.seed}</dd></div>
        {#each Object.entries(detail.stats.matwa) as [k, v] (k)}<div class="min-w-0"><dt class="text-neutral-500 break-all">{k}</dt><dd class="font-mono break-all">{v}</dd></div>{/each}
      </dl>
    </details>
  {/if}
</Modal>

<Modal bind:open={editOpen} title={t('matching.adjustTitle')} wide>
  <div class="sticky -top-4 z-10 -mx-4 -mt-4 mb-3 border-b border-neutral-200 bg-white px-4 pt-4 pb-3 sm:-mx-5 sm:px-5 dark:border-neutral-800 dark:bg-neutral-900">
    <p class="mb-2 text-sm text-neutral-600 dark:text-neutral-400">{t('matching.adjustHint')}</p>
    <ul class="mb-3 grid max-h-28 gap-x-6 overflow-y-auto text-sm sm:grid-cols-2 lg:grid-cols-3" aria-label={t('matching.capacityBar')}>
      {#each activeProjects as p (p.id)}
        {@const load = editLoad.get(p.id) ?? 0}
        <li class="flex justify-between gap-2 border-b border-neutral-100 py-0.5 dark:border-neutral-800">
          <span class="truncate" title={p.title}>{p.title}</span>
          <span class="shrink-0 tabular-nums {load > p.capacity ? 'font-semibold text-red-700 dark:text-red-400' : load === p.capacity ? 'text-emerald-700 dark:text-emerald-400' : 'text-neutral-500'}">{load}/{p.capacity}</span>
        </li>
      {/each}
    </ul>
    <div class="flex flex-wrap items-center gap-3">
      <input class="input py-1 sm:max-w-xs" type="search" bind:value={editQuery} placeholder={t('matching.searchName')} aria-label={t('matching.searchName')} />
      <label class="flex items-center gap-2 text-sm"><input type="checkbox" checked={editOnlyIssues} onchange={(e) => setOnlyIssues((e.target as HTMLInputElement).checked)} /> {t('matching.onlyIssues')}</label>
    </div>
  </div>
  <!-- Phones: name and rank on one line, the full-width choice below. -->
  <table class="w-full text-left text-sm max-sm:block">
    <tbody class="max-sm:block">
      {#each editRows as sid (sid)}
        {@const r = rankOf(sid, editAssign[sid] ?? null)}
        <tr class="border-t border-neutral-100 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-baseline max-sm:gap-x-2 max-sm:py-2 dark:border-neutral-800">
          <td class="py-1.5 pr-2 break-anywhere max-sm:p-0 max-sm:font-medium">{names.get(sid)}</td>
          <td class="w-24 text-xs max-sm:w-auto max-sm:text-right {r === 1 ? 'text-emerald-700 dark:text-emerald-400' : r === null ? 'text-red-600 dark:text-red-400' : 'text-neutral-500'}">{r === null ? '—' : t('matching.choiceN', { n: r })}</td>
          <td class="py-1.5 max-sm:col-span-2 max-sm:pt-1 max-sm:pb-0">
            <select class="input py-1 max-sm:py-2" bind:value={editAssign[sid]} aria-label={names.get(sid)}>
              <option value={null}>— {t('alloc.withoutPlace')} —</option>
              {#each activeProjects as p (p.id)}
                {@const pr = rankOf(sid, p.id)}
                <option value={p.id}>{pr !== null ? `${pr}. · ` : ''}{p.title} ({editLoad.get(p.id) ?? 0}/{p.capacity})</option>
              {/each}
            </select>
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
  {#if editOver}<p class="alert-warn mt-3">{t('matching.overCapacity')}</p>{/if}
  {#if ro}<p class="alert-info mt-3">{t('demo.adjustReadonly')}</p>{/if}
  {#if edit.error}<p class="alert-error mt-3">{edit.error}</p>{/if}
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={editOver || edit.busy || ro} onclick={saveEdit}>{t('matching.saveAsNew')}</button>
  {/snippet}
</Modal>

<Modal bind:open={pasteOpen} title={t('matching.pasteTitle')} wide>
  <div class="space-y-3">
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('matching.pasteHint')}</p>
    <div>
      <label class="label" for="palg">{t('matching.algorithmName')}</label>
      <input id="palg" class="input" bind:value={pasteAlg} placeholder="Greedy (1-sided preferences)" />
    </div>
    <textarea class="input min-h-48 font-mono text-xs" bind:value={pasteText} placeholder="Student 1 matched with project 2, supervised by Lecturer 1"></textarea>
    {#if paste.error}<p class="alert-error">{paste.error}</p>{/if}
  </div>
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (pasteOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={!pasteText.trim()} onclick={submitPaste}>{t('common.save')}</button>
  {/snippet}
</Modal>
