<script lang="ts">
  import { guessKindByName, type FileVisibility, type PublicConfigDto } from '@matwa/shared';
  import { downloadText, formatBytes } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { ImportError, readImport, TEMPLATE_CSV, TEMPLATE_JSON, validatePlan, type Existing, type ImportPlan, type Msg } from '$lib/importer';
  import Modal from './Modal.svelte';

  let {
    open = $bindable(false),
    limits,
    existing = { projects: 0, files: 0, bytes: 0 },
    busy = false,
    onapply,
  }: {
    open?: boolean;
    limits: PublicConfigDto['limits'];
    existing?: Existing;
    busy?: boolean;
    onapply: (plan: ImportPlan) => void | Promise<void>;
  } = $props();

  let plan = $state<ImportPlan | null>(null);
  let reading = $state(false);
  let error = $state<Msg | null>(null);
  let capacityAll = $state<number | null>(null);
  let input: HTMLInputElement | undefined = $state();

  const check = $derived(plan ? validatePlan(plan, limits, existing) : null);
  const msg = (m: Msg) => t(m.key, m.params);

  $effect(() => {
    if (!open) {
      plan = null;
      error = null;
      capacityAll = null;
      if (input) input.value = '';
    }
  });

  async function onPick(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    reading = true;
    error = null;
    plan = null;
    try {
      plan = await readImport(file);
    } catch (err) {
      error = err instanceof ImportError ? err.msg : { key: 'import.err.badZip' };
    } finally {
      reading = false;
    }
  }

  function setCapacityAll() {
    if (!plan || !capacityAll || capacityAll < 1) return;
    for (const o of plan.options) o.capacity = Math.min(1000, Math.floor(capacityAll));
  }

  function setAll(include: boolean) {
    if (!plan) return;
    for (const o of plan.options) o.include = include;
  }

  const kindBadge = (name: string) => guessKindByName(name);
</script>

<Modal bind:open title={t('import.title')} wide>
  <div class="space-y-4">
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('import.intro')}</p>
    <ul class="list-disc space-y-1 pl-5 text-sm text-neutral-600 dark:text-neutral-400">
      <li>{t('import.help.folders')}</li>
      <li>{t('import.help.flat')}</li>
      <li>{t('import.help.manifest')}</li>
    </ul>
    <p class="text-sm">
      {t('import.template')}
      <button type="button" class="btn-ghost btn-sm" onclick={() => downloadText('survey.json', TEMPLATE_JSON, 'application/json')}>survey.json</button>
      <button type="button" class="btn-ghost btn-sm" onclick={() => downloadText('options.csv', '﻿' + TEMPLATE_CSV, 'text/csv')}>options.csv</button>
    </p>
    <input bind:this={input} type="file" accept=".zip,.json,.csv,application/zip" class="input" onchange={onPick} aria-label={t('import.choose')} disabled={busy} />
    {#if reading}<p class="text-sm">{t('import.reading')}</p>{/if}
    {#if error}<p class="alert-error" role="alert">{msg(error)}</p>{/if}

    {#if plan && check}
      <p class="text-sm font-medium">{t(`import.source.${plan.source}`)}</p>
      {#each check.errors as m, i (i)}<p class="alert-error" role="alert">{msg(m)}</p>{/each}
      {#if check.warnings.length}
        <div class="alert-warn space-y-1 text-sm">{#each check.warnings as m, i (i)}<p>{msg(m)}</p>{/each}</div>
      {/if}

      <div class="flex flex-wrap items-end gap-3">
        <label class="text-sm">
          <span class="label">{t('import.capacityAll')}</span>
          <span class="flex gap-2">
            <input type="number" class="input w-24" min="1" max="1000" bind:value={capacityAll} />
            <button type="button" class="btn-secondary" disabled={!capacityAll} onclick={setCapacityAll}>{t('import.apply')}</button>
          </span>
        </label>
        <label class="text-sm">
          <span class="label">{t('files.visibility')}</span>
          <select class="input w-auto" bind:value={plan.visibility}>
            {#each ['both', 'survey_page', 'results'] as FileVisibility[] as v (v)}<option value={v}>{t(`files.vis.${v}`)}</option>{/each}
          </select>
        </label>
        <span class="ml-auto flex gap-1">
          <button type="button" class="btn-ghost btn-sm" onclick={() => setAll(true)}>✓ {t('import.include')}</button>
          <button type="button" class="btn-ghost btn-sm" onclick={() => setAll(false)}>✕ {t('import.include')}</button>
        </span>
      </div>

      <ul class="space-y-2">
        {#each plan.options as o, i (i)}
          <li class="rounded border border-neutral-200 p-3 dark:border-neutral-800 {o.include ? '' : 'opacity-60'}">
            <div class="flex flex-wrap items-center gap-2">
              <input type="checkbox" class="h-4 w-4" bind:checked={o.include} aria-label={t('import.include')} />
              <input class="input min-w-48 flex-1" bind:value={o.title} maxlength="200" aria-label={t('field.projectTitle')} />
              <label class="flex items-center gap-2 text-sm">
                {t('field.capacity')}
                <input type="number" class="input w-20" min="1" max="1000" bind:value={o.capacity} />
              </label>
            </div>
            {#if o.descriptionMd}<p class="mt-1 line-clamp-2 text-xs text-neutral-500">{o.descriptionMd}</p>{/if}
            {#if o.files.length}
              <ul class="mt-2 space-y-1 pl-6 text-sm">
                {#each o.files as f, j (j)}
                  <li class="flex items-center gap-2">
                    <input type="checkbox" class="h-4 w-4" bind:checked={f.include} disabled={!o.include} aria-label={t('import.include')} />
                    <span class="min-w-0 flex-1 truncate" title={f.path}>{f.path}</span>
                    {#if kindBadge(f.name) === 'other'}<span class="badge bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">{t('files.unusual')}</span>{/if}
                    <span class="text-xs text-neutral-500">{formatBytes(f.data.byteLength)}</span>
                  </li>
                {/each}
              </ul>
            {:else if plan.source !== 'csv'}
              <p class="mt-1 pl-6 text-xs text-neutral-500">{t('import.noFiles')}</p>
            {/if}
          </li>
        {/each}
      </ul>

      {#if plan.surveyFiles.length}
        <div>
          <h3 class="text-sm font-semibold">{t('import.surveyFiles')}</h3>
          <ul class="mt-1 space-y-1 text-sm">
            {#each plan.surveyFiles as f, j (j)}
              <li class="flex items-center gap-2">
                <input type="checkbox" class="h-4 w-4" bind:checked={f.include} aria-label={t('import.include')} />
                <span class="min-w-0 flex-1 truncate" title={f.path}>{f.path}</span>
                <span class="text-xs text-neutral-500">{formatBytes(f.data.byteLength)}</span>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}
  </div>
  {#snippet footer()}
    {#if check}<span class="mr-auto self-center text-sm text-neutral-500">{t('import.summary', { options: check.options, files: check.files, size: formatBytes(check.bytes) })}</span>{/if}
    <button type="button" class="btn-secondary" disabled={busy} onclick={() => (open = false)}>{t('common.cancel')}</button>
    <button type="button" class="btn-primary" disabled={busy || !plan || !check || check.errors.length > 0} onclick={() => plan && onapply(plan)}>
      {t('import.applyCount', { n: check?.options ?? 0 })}
    </button>
  {/snippet}
</Modal>
