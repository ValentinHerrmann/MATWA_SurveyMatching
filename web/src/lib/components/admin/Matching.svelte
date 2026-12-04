<script lang="ts">
  import { extractMatching, parseMatching, ParseError, type InstanceDto, type PublicConfigDto } from '@matwa/shared';
  import { Action, reasonMessage } from '$lib/action.svelte';
  import type { AdminData } from '$lib/adminData.svelte';
  import { api, ApiError } from '$lib/api';
  import { copyText, downloadText } from '$lib/format';
  import { checkInstance, runAlgorithm } from '$lib/matws';
  import { t, tError } from '$lib/i18n/index.svelte';
  import Modal from '../Modal.svelte';
  import type { Section } from './sections';

  let { data, config, goto }: { data: AdminData; config: PublicConfigDto; goto: (s: Section) => void } = $props();
  const survey = $derived(data.survey!);
  const subs = $derived(data.subs);

  let inst = $state<InstanceDto | null>(null);
  let algs = $state<Record<string, string> | null>(null);
  let selected = $state<Record<string, boolean>>({});
  let runState = $state<Record<string, { status: 'running' | 'done' | 'error'; message?: string }>>({});
  let running = $state(false);
  let showText = $state(false);
  let pasteOpen = $state(false);
  let pasteText = $state('');
  let pasteAlg = $state('');
  const main = new Action(); // instance building
  const matws = new Action();
  const paste = new Action();
  let runCount = $state(0);

  const names = $derived(new Map(subs.map((s) => [s.id, s.name])));
  const titles = $derived(new Map(survey.projects.map((p) => [p.id, p.title])));
  const loadAll = () => Promise.all([data.reloadSubs(), data.reloadAllocations()]);

  /** MATWA/parse errors carry a readable message; API errors are translated. */
  const errorText = (e: unknown) => (e instanceof ApiError ? tError(e.code) : e instanceof Error ? e.message : String(e));
  const refreshAllocations = async () => {
    await data.reloadAllocations();
    runCount++;
  };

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

  {#if data.allocations.length}
    <div class="card flex flex-wrap items-center justify-between gap-3 {runCount ? 'border-brand-400' : ''}">
      <p class="text-sm">{t('matching.storedCount', { n: data.allocations.length })}</p>
      <button class="btn-primary" onclick={() => goto('results')}>{t('matching.toResults')} →</button>
    </div>
  {/if}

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

