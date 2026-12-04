<script lang="ts">
  import { onMount } from 'svelte';
  import {
    extractMatching,
    parseMatching,
    ParseError,
    type AdminSurveyDto,
    type AllocationDto,
    type InstanceDto,
    type PublicConfigDto,
    type SubmissionDto,
  } from '@matwa/shared';
  import { Action, reasonMessage } from '$lib/action.svelte';
  import { api, ApiError } from '$lib/api';
  import { copyText, downloadText, formatDate } from '$lib/format';
  import { checkInstance, runAlgorithm } from '$lib/matws';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import Modal from '../Modal.svelte';
  import ProfileBar from '../ProfileBar.svelte';

  let { survey, reload, config }: { survey: AdminSurveyDto; reload: () => Promise<void>; config: PublicConfigDto } = $props();

  let inst = $state<InstanceDto | null>(null);
  let subs = $state<SubmissionDto[]>([]);
  let allocations = $state<AllocationDto[]>([]);
  let algs = $state<Record<string, string> | null>(null);
  let selected = $state<Record<string, boolean>>({});
  let runState = $state<Record<string, { status: 'running' | 'done' | 'error'; message?: string }>>({});
  let running = $state(false);
  let showText = $state(false);
  let pasteOpen = $state(false);
  let pasteText = $state('');
  let pasteAlg = $state('');
  let detail = $state<AllocationDto | null>(null);
  let detailOpen = $state(false);
  let editOpen = $state(false);
  let editBase = $state<AllocationDto | null>(null);
  let editInst = $state<InstanceDto | null>(null);
  let editAssign = $state<Record<number, number | null>>({});
  const main = new Action(); // instance building, publish/unpublish/delete
  const matws = new Action();
  const paste = new Action();
  const edit = new Action();

  const names = $derived(new Map(subs.map((s) => [s.id, s.name])));
  const rankings = $derived(new Map(subs.map((s) => [s.id, s.ranking])));
  const titles = $derived(new Map(survey.projects.map((p) => [p.id, p.title])));
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const canPublishState = $derived(['closed', 'deadline_passed', 'published'].includes(survey.effectiveState));

  async function loadAll() {
    [subs, allocations] = await Promise.all([
      api.get<SubmissionDto[]>(`/api/admin/${survey.slug}/submissions`),
      api.get<AllocationDto[]>(`/api/admin/${survey.slug}/allocations`),
    ]);
  }
  onMount(loadAll);

  /** MATWA/parse errors carry a readable message; API errors are translated. */
  const errorText = (e: unknown) => (e instanceof ApiError ? tError(e.code) : e instanceof Error ? e.message : String(e));
  const refreshAllocations = async () => (allocations = await api.get(`/api/admin/${survey.slug}/allocations`));

  async function prepare() {
    matws.error = null;
    algs = null;
    runState = {};
    await main.run(async () => {
      await loadAll();
      inst = await api.post<InstanceDto>(`/api/admin/${survey.slug}/instance`, {});
    }, reasonMessage('instance'));
  }

  async function check() {
    if (!inst) return;
    await matws.run(async () => {
      algs = await checkInstance(config.matwsUrl, inst!.text);
      selected = Object.fromEntries(Object.keys(algs).map((k) => [k, true]));
    }, (e) => t('matching.matwsError', { msg: errorText(e) }));
  }

  async function saveAllocation(source: 'matws' | 'paste', algorithm: string, text: string, stats: Record<string, string>, raw?: unknown) {
    if (!inst) throw new Error('no instance');
    const parsed = parseMatching(text, inst.studentMap, inst.projectMap);
    const included = Object.values(inst.studentMap);
    const assignments = included.map((sid) => ({ submissionId: sid, projectId: parsed.assigned.get(sid) ?? null }));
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

  async function runSelected() {
    if (!inst || !algs) return;
    running = true;
    const list = Object.keys(algs).filter((a) => selected[a]);
    for (const a of list) {
      runState[a] = { status: 'running' };
      try {
        const raw = await runAlgorithm(config.matwsUrl, a, inst.text);
        const { text, stats } = extractMatching(raw);
        await saveAllocation('matws', a, text, stats, raw);
        runState[a] = { status: 'done' };
      } catch (e) {
        runState[a] = { status: 'error', message: errorText(e) };
      }
      await refreshAllocations();
    }
    running = false;
  }

  async function submitPaste() {
    const ok = await paste.run(
      () => saveAllocation('paste', pasteAlg.trim() || t('matching.pasted'), pasteText, {}),
      (e) => (e instanceof ParseError ? t('matching.parseError', { msg: e.message }) : null),
    );
    if (ok) {
      pasteOpen = false;
      pasteText = '';
    }
    await refreshAllocations();
  }

  const act = (fn: () => Promise<unknown>) => main.run(async () => { await fn(); await Promise.all([reload(), loadAll()]); });

  function publish(a: AllocationDto) {
    if (!confirm(t('matching.confirmPublish'))) return;
    act(() => api.post(`/api/admin/${survey.slug}/publish`, { allocationId: a.id }));
  }
  function remove(a: AllocationDto) {
    if (!confirm(t('matching.confirmDelete'))) return;
    act(() => api.del(`/api/admin/${survey.slug}/allocations/${a.id}`));
  }

  async function openEdit(a: AllocationDto) {
    edit.error = null;
    editBase = a;
    if (!(await main.run(async () => (editInst = await api.post<InstanceDto>(`/api/admin/${survey.slug}/instance`, { seed: a.seed }))))) return;
    const included = new Set(Object.values(editInst!.studentMap));
    editAssign = Object.fromEntries(a.assignments.filter((x) => included.has(x.submissionId)).map((x) => [x.submissionId, x.projectId]));
    for (const sid of included) if (!(sid in editAssign)) editAssign[sid] = null;
    editOpen = true;
  }
  const editLoad = $derived.by(() => {
    const m = new Map<number, number>();
    for (const v of Object.values(editAssign)) if (v !== null) m.set(v, (m.get(v) ?? 0) + 1);
    return m;
  });
  const editOver = $derived(activeProjects.some((p) => (editLoad.get(p.id) ?? 0) > p.capacity));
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
    await refreshAllocations();
  }

  const rankOf = (sid: number, pid: number | null) => {
    if (pid === null) return null;
    const i = (rankings.get(sid) ?? []).indexOf(pid);
    return i < 0 ? '–' : i + 1;
  };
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
</script>

<div class="space-y-6">
  {#if survey.effectiveState === 'open' || survey.effectiveState === 'draft'}
    <p class="alert-info">{t('matching.stillOpen')}</p>
  {/if}

  <section class="card space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="font-semibold">1. {t('matching.step1')}</h2>
        <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('matching.step1Hint')}</p>
      </div>
      <button class="btn-primary" onclick={prepare} disabled={main.busy || running}>{inst ? t('matching.rebuild') : t('matching.build')}</button>
    </div>
    {#if main.error}<p class="alert-error" role="alert">{main.error}</p>{/if}
    {#if inst}
      <dl class="grid gap-3 text-sm sm:grid-cols-4">
        <div><dt class="text-neutral-500">{t('overview.submissions')}</dt><dd class="text-lg font-semibold">{Object.keys(inst.studentMap).length}</dd></div>
        <div><dt class="text-neutral-500">{t('overview.projects')}</dt><dd class="text-lg font-semibold">{Object.keys(inst.projectMap).length}</dd></div>
        <div><dt class="text-neutral-500">{t('overview.capacity')}</dt><dd class="text-lg font-semibold">{inst.totalCapacity}</dd></div>
        <div><dt class="text-neutral-500">{t('matching.excluded')}</dt><dd class="text-lg font-semibold">{inst.excluded.length}</dd></div>
      </dl>
      {#if Object.keys(inst.studentMap).length > inst.totalCapacity}
        <p class="alert-warn">{t('overview.capacityWarning', { n: Object.keys(inst.studentMap).length - inst.totalCapacity })}</p>
      {/if}
      {#if inst.excluded.length}
        <p class="alert-warn">{t('matching.excludedHint', { names: inst.excluded.map((e) => names.get(e.submissionId) ?? e.submissionId).join(', ') })}</p>
      {/if}
      <div class="flex flex-wrap gap-2">
        <button class="btn-secondary btn-sm" onclick={() => (showText = !showText)}>{showText ? t('common.hide') : t('matching.showText')}</button>
        <button class="btn-secondary btn-sm" onclick={() => copyText(inst!.text)}>{t('matching.copyText')}</button>
        <button class="btn-secondary btn-sm" onclick={() => downloadText(`matwa-${survey.slug}.txt`, inst!.text)}>{t('matching.downloadText')}</button>
        <button class="btn-secondary btn-sm" onclick={() => downloadText(`matwa-${survey.slug}-legend.tsv`, legend)}>{t('matching.downloadLegend')}</button>
        <a class="btn-ghost btn-sm" href="https://matwa.optimalmatching.com/" target="_blank" rel="noopener noreferrer">{t('matching.openMatwa')} ↗</a>
      </div>
      {#if showText}
        <div class="grid gap-3 md:grid-cols-2">
          <pre class="max-h-72 overflow-auto rounded-md bg-neutral-100 p-3 text-xs dark:bg-neutral-800">{inst.text}</pre>
          <pre class="max-h-72 overflow-auto rounded-md bg-neutral-100 p-3 text-xs dark:bg-neutral-800">{legend}</pre>
        </div>
      {/if}
    {/if}
  </section>

  {#if inst}
    <section class="card space-y-4">
      <div>
        <h2 class="font-semibold">2. {t('matching.step2')}</h2>
        <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('matching.step2Hint')}</p>
      </div>
      {#if !algs}
        <div class="flex flex-wrap gap-2">
          <button class="btn-primary" onclick={check} disabled={matws.busy}>{t('matching.check')}</button>
          <button class="btn-secondary" onclick={() => (pasteOpen = true)}>{t('matching.pasteManual')}</button>
        </div>
      {:else}
        <fieldset class="space-y-2">
          <legend class="label">{t('matching.algorithms')}</legend>
          {#each Object.entries(algs) as [name, desc] (name)}
            <label class="flex items-start gap-2 text-sm">
              <input type="checkbox" class="mt-1" bind:checked={selected[name]} disabled={running} />
              <span class="flex-1"><span class="font-medium">{name}</span><br /><span class="text-xs text-neutral-500">{desc}</span></span>
              {#if runState[name]}
                <span class="text-xs {runState[name].status === 'error' ? 'text-red-600 dark:text-red-400' : runState[name].status === 'done' ? 'text-emerald-600 dark:text-emerald-400' : 'text-neutral-500'}">
                  {runState[name].status === 'running' ? t('matching.running') + ' …' : runState[name].status === 'done' ? '✓ ' + t('matching.done') : '✕ ' + runState[name].message}
                </span>
              {/if}
            </label>
          {/each}
        </fieldset>
        <div class="flex flex-wrap gap-2">
          <button class="btn-primary" onclick={runSelected} disabled={running || !Object.values(selected).some(Boolean)}>{running ? t('matching.running') : t('matching.run')}</button>
          <button class="btn-secondary" onclick={() => (pasteOpen = true)}>{t('matching.pasteManual')}</button>
        </div>
      {/if}
      {#if matws.error}<p class="alert-error" role="alert">{matws.error}</p>{/if}
      <p class="hint">{t('matching.privacy')}</p>
    </section>
  {/if}

  <section class="card space-y-4">
    <div>
      <h2 class="font-semibold">3. {t('matching.step3')}</h2>
      <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('matching.step3Hint')}</p>
    </div>
    {#if survey.status === 'published'}
      <div class="alert-success flex flex-wrap items-center justify-between gap-2">
        <span>{t('matching.isPublished', { date: formatDate(survey.publishedAt ?? 0, i18n.locale) })}</span>
        <span class="flex gap-2">
          <a class="btn-secondary btn-sm" href="/r/{survey.slug}#k={survey.resultsLinkKey}" target="_blank" rel="noopener">{t('overview.viewResults')}</a>
          <button class="btn-secondary btn-sm" disabled={main.busy} onclick={() => act(() => api.post(`/api/admin/${survey.slug}/unpublish`))}>{t('matching.unpublish')}</button>
        </span>
      </div>
    {/if}
    {#if !canPublishState}
      <p class="alert-warn">{t('matching.closeFirst')}</p>
    {/if}
    {#if allocations.length === 0}
      <p class="text-sm text-neutral-500">{t('matching.noAllocations')}</p>
    {/if}
    <div class="grid gap-3 lg:grid-cols-2">
      {#each allocations.slice().reverse() as a (a.id)}
        <article class="rounded-md border p-4 {a.published ? 'border-brand-400 ring-2 ring-brand-200 dark:ring-brand-900' : 'border-neutral-200 dark:border-neutral-800'}">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="font-semibold break-words">#{a.id} · {a.algorithm}</p>
              <p class="text-xs text-neutral-500">{t(`matching.source.${a.source}`)} · {formatDate(a.createdAt, i18n.locale)}{a.label ? ` · ${a.label}` : ''}</p>
            </div>
            <div class="flex gap-1">
              {#if a.published}<span class="badge bg-brand-100 dark:bg-brand-950/40 text-brand-800 dark:text-brand-300">{t('state.published')}</span>{/if}
              {#if a.stale}<span class="badge bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300" title={t('matching.staleHint')}>{t('matching.stale')}</span>{/if}
            </div>
          </div>
          <dl class="my-3 grid grid-cols-4 gap-2 text-center text-xs">
            <div><dt class="text-neutral-500">{t('matching.matched')}</dt><dd class="text-base font-semibold">{a.stats.matched}</dd></div>
            <div><dt class="text-neutral-500">{t('matching.unmatched')}</dt><dd class="text-base font-semibold {a.stats.unmatched ? 'text-red-600 dark:text-red-400' : ''}">{a.stats.unmatched}</dd></div>
            <div><dt class="text-neutral-500">{t('matching.firstChoice')}</dt><dd class="text-base font-semibold">{a.stats.profile[0] ?? 0}</dd></div>
            <div><dt class="text-neutral-500">{t('matching.avgRank')}</dt><dd class="text-base font-semibold">{a.stats.averageRank?.toFixed(2) ?? '–'}</dd></div>
          </dl>
          <ProfileBar profile={a.stats.profile} unmatched={a.stats.unmatched} unranked={a.stats.unranked} total={a.stats.matched + a.stats.unmatched} />
          <div class="mt-3 flex flex-wrap gap-1">
            <button class="btn-secondary btn-sm" onclick={() => { detail = a; detailOpen = true; }}>{t('common.details')}</button>
            <button class="btn-secondary btn-sm" disabled={a.stale} onclick={() => openEdit(a)}>{t('matching.adjust')}</button>
            <button class="btn-primary btn-sm" disabled={main.busy || a.stale || !canPublishState || a.published} onclick={() => publish(a)}>{t('matching.publish')}</button>
            <button class="btn-ghost btn-sm text-red-600 dark:text-red-400" disabled={main.busy || a.published} onclick={() => remove(a)}>{t('common.delete')}</button>
          </div>
        </article>
      {/each}
    </div>
  </section>
</div>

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

<Modal bind:open={detailOpen} title={detail ? `#${detail.id} · ${detail.algorithm}` : ''} wide>
  {#if detail}
    {#if Object.keys(detail.stats.matwa).length}
      <dl class="mb-4 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
        {#each Object.entries(detail.stats.matwa) as [k, v] (k)}<div><dt class="text-neutral-500">{k}</dt><dd class="font-mono">{v}</dd></div>{/each}
      </dl>
    {/if}
    <table class="w-full text-left text-sm">
      <thead class="text-xs text-neutral-500 uppercase"><tr><th class="py-1">{t('student.name')}</th><th>{t('matching.project')}</th><th>{t('matching.rank')}</th></tr></thead>
      <tbody>
        {#each detail.assignments.slice().sort((x, y) => (names.get(x.submissionId) ?? '').localeCompare(names.get(y.submissionId) ?? '')) as x (x.submissionId)}
          <tr class="border-t border-neutral-100 dark:border-neutral-800">
            <td class="py-1">{names.get(x.submissionId) ?? x.submissionId}</td>
            <td>{x.projectId === null ? '—' : titles.get(x.projectId)}</td>
            <td>{rankOf(x.submissionId, x.projectId) ?? '—'}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</Modal>

<Modal bind:open={editOpen} title={t('matching.adjustTitle')} wide>
  <p class="mb-3 text-sm text-neutral-600 dark:text-neutral-400">{t('matching.adjustHint')}</p>
  <div class="mb-3 flex flex-wrap gap-2 text-xs">
    {#each activeProjects as p (p.id)}
      <span class="badge normal-case {(editLoad.get(p.id) ?? 0) > p.capacity ? 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400' : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'}">{p.title}: {editLoad.get(p.id) ?? 0}/{p.capacity}</span>
    {/each}
  </div>
  <table class="w-full text-left text-sm">
    <tbody>
      {#each Object.keys(editAssign).map(Number).sort((x, y) => (names.get(x) ?? '').localeCompare(names.get(y) ?? '')) as sid (sid)}
        <tr class="border-t border-neutral-100 dark:border-neutral-800">
          <td class="py-1.5 pr-2">{names.get(sid)}</td>
          <td class="py-1.5">
            <select class="input py-1" bind:value={editAssign[sid]} aria-label={names.get(sid)}>
              <option value={null}>— {t('matching.unmatched')} —</option>
              {#each activeProjects as p (p.id)}
                <option value={p.id}>{p.title}{rankOf(sid, p.id) !== '–' ? ` (#${rankOf(sid, p.id)})` : ''}</option>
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
    <button class="btn-primary" disabled={editOver} onclick={saveEdit}>{t('matching.saveAsNew')}</button>
  {/snippet}
</Modal>
