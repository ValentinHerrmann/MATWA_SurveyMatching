<script lang="ts">
  import { guessKindByName, type AdminSurveyDto, type FileDto, type FileVisibility, type PublicConfigDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api, ApiError, uploadFile } from '$lib/api';
  import { formatBytes } from '$lib/format';
  import { t, tError } from '$lib/i18n/index.svelte';
  import FileViewer from '../FileViewer.svelte';
  import InfoTip from '../InfoTip.svelte';

  let { survey, reload, config }: { survey: AdminSurveyDto; reload: () => Promise<void>; config: PublicConfigDto } = $props();
  let visibility = $state<FileVisibility>('both');
  let projectId = $state<number | null>(null);
  let queue = $state<{ name: string; size: number; progress: number; error: string | null; warnings: string[] }[]>([]);
  let input: HTMLInputElement | undefined = $state();

  const used = $derived(survey.counts.fileBytes);

  let dragging = $state(false);
  let openPreview = $state<string | null>(null);
  const onPick = (e: Event) => upload(Array.from((e.target as HTMLInputElement).files ?? []));
  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragging = false;
    upload(Array.from(e.dataTransfer?.files ?? []));
  }
  const projectTitle = $derived(new Map(survey.projects.map((p) => [p.id, p.title])));
  /** Survey-wide files first, then by project order, then by name. */
  const groups = $derived.by(() => {
    const order = [null, ...survey.projects.map((p) => p.id)];
    return order
      .map((pid) => ({ pid, files: survey.files.filter((f) => f.projectId === pid).sort((a, b) => a.filename.localeCompare(b.filename)) }))
      .filter((g) => g.files.length);
  });

  async function upload(files: File[]) {
    if (!files.length) return;
    let total = used;
    const entries = files.map((f) => {
      const warnings: string[] = [];
      if (guessKindByName(f.name) === 'other') warnings.push(t('files.warnType', { name: f.name }));
      if (f.size > config.limits.fileWarnBytes) warnings.push(t('files.warnSize', { size: formatBytes(config.limits.fileWarnBytes) }));
      total += f.size;
      if (total > config.limits.surveyWarnBytes) warnings.push(t('files.warnTotal', { size: formatBytes(config.limits.surveyWarnBytes) }));
      return { file: f, warnings };
    });
    const warned = entries.filter((x) => x.warnings.length);
    if (warned.length && !confirm(warned.map((w) => `${w.file.name}:\n- ${w.warnings.join('\n- ')}`).join('\n\n') + '\n\n' + t('files.confirmUpload'))) {
      if (input) input.value = '';
      return;
    }
    for (const { file, warnings } of entries) {
      const item = { name: file.name, size: file.size, progress: 0, error: null as string | null, warnings };
      queue.push(item);
      const idx = queue.length - 1;
      if (file.size > config.limits.fileMaxBytes) {
        queue[idx]!.error = t('files.tooLarge', { size: formatBytes(config.limits.fileMaxBytes) });
        continue;
      }
      try {
        await uploadFile(survey.slug, file, { visibility, projectId }, (p) => (queue[idx]!.progress = p));
        queue[idx]!.progress = 1;
      } catch (err) {
        queue[idx]!.error = tError((err as ApiError).code);
      }
    }
    if (input) input.value = '';
    await reload();
    queue = queue.filter((q) => q.error);
  }

  const act = new Action();
  const patch = (f: FileDto, body: Record<string, unknown>) =>
    act.run(async () => { await api.patch(`/api/admin/${survey.slug}/files/${f.uuid}`, body); await reload(); });
  function remove(f: FileDto) {
    if (confirm(t('files.confirmDelete', { name: f.filename }))) act.run(async () => { await api.del(`/api/admin/${survey.slug}/files/${f.uuid}`); await reload(); });
  }
  function rename(f: FileDto) {
    const n = prompt(t('files.rename'), f.filename);
    if (n && n.trim() && n !== f.filename) patch(f, { filename: n.trim() });
  }
</script>

<div class="space-y-8">
  <section class="space-y-4">
    <div class="section-head"><h2 class="section-title">{t('files.upload')}</h2></div>
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('files.intro')}</p>
    {#if survey.demo}<p class="alert-info">{t('demo.filesReadonly')}</p>{:else}
    <div class="grid gap-3 sm:grid-cols-2">
      <div>
        <span class="mb-1 flex items-center gap-1.5"><label class="label !mb-0" for="vis">{t('files.visibility')}</label><InfoTip label={t('help.visibility')} text={t('help.visibilityText')} /></span>
        <select id="vis" class="input" bind:value={visibility}>
          <option value="both">{t('files.vis.both')}</option>
          <option value="survey_page">{t('files.vis.survey_page')}</option>
          <option value="results">{t('files.vis.results')}</option>
        </select>
      </div>
      <div>
        <label class="label" for="proj">{t('files.attachTo')}</label>
        <select id="proj" class="input" bind:value={projectId}>
          <option value={null}>{t('files.wholeSurvey')}</option>
          {#each survey.projects as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
        </select>
      </div>
    </div>
    <div
      role="region"
      aria-label={t('files.upload')}
      class="flex flex-wrap items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 py-6 text-sm text-neutral-600 dark:text-neutral-400 {dragging
        ? 'border-brand-500 bg-brand-50 dark:bg-brand-950/30'
        : 'border-neutral-300 dark:border-neutral-700'}"
      ondragover={(e) => { e.preventDefault(); dragging = true; }}
      ondragleave={() => (dragging = false)}
      ondrop={onDrop}
    >
      <span>{t('files.drop')}</span>
      <button type="button" class="btn-secondary btn-sm" onclick={() => input?.click()}>{t('files.choose')}</button>
      <input bind:this={input} type="file" multiple class="hidden" onchange={onPick} aria-label={t('files.upload')} />
    </div>
    {/if}
    <p class="hint">{t('files.usage', { used: formatBytes(used), max: formatBytes(config.limits.surveyMaxBytes), n: survey.counts.files, maxN: config.limits.maxFilesPerSurvey })}</p>
    {#each queue as q, i (i)}
      <div class="text-sm">
        <div class="flex justify-between gap-2"><span class="min-w-0 truncate">{q.name}</span><span class="shrink-0">{formatBytes(q.size)}</span></div>
        {#if q.error}<p class="text-red-600 dark:text-red-400">{q.error}</p>{:else}<progress class="w-full" max="1" value={q.progress}></progress>{/if}
      </div>
    {/each}
  </section>

  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}

  {#if survey.files.length === 0}
    <p class="text-neutral-500">{t('files.empty')}</p>
  {:else}
    <!-- Phones: each file is a stacked block (name | size, then the two settings and actions full width). -->
    <div class="sheet scroll-x">
      <table class="w-full text-left text-sm max-sm:block">
        <thead class="border-b border-neutral-200 bg-neutral-50 text-xs text-neutral-500 max-sm:hidden dark:border-neutral-800 dark:bg-neutral-900/60">
          <tr>
            <th class="px-3 py-2.5 font-medium">{t('files.name')}</th>
            <th class="px-3 py-2.5 text-right font-medium">{t('files.size')}</th>
            <th class="px-3 py-2.5 font-medium">{t('files.attachTo')}</th>
            <th class="px-3 py-2.5 font-medium">{t('files.visibility')}</th>
            <th class="px-3 py-2.5"><span class="sr-only">{t('subs.actions')}</span></th>
          </tr>
        </thead>
        {#each groups as g (g.pid)}
          <tbody class="max-sm:block">
            <tr class="bg-neutral-50/60 max-sm:block dark:bg-neutral-900/40">
              <th colspan="5" class="px-3 pt-3 pb-1 text-xs break-anywhere max-sm:block font-semibold text-neutral-600 dark:text-neutral-300">{g.pid === null ? t('files.wholeSurvey') : projectTitle.get(g.pid)}</th>
            </tr>
            {#each g.files as f (f.uuid)}
              <tr class="border-b border-neutral-100 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-2 max-sm:gap-y-1.5 max-sm:px-3 max-sm:py-2.5 dark:border-neutral-800">
                <td class="max-w-xs px-3 py-1.5 max-sm:max-w-none max-sm:min-w-0 max-sm:p-0">
                  <button
                    class="flex max-w-full items-center gap-1 text-left text-brand-800 hover:underline dark:text-brand-200"
                    aria-expanded={openPreview === f.uuid}
                    aria-label={t('files.togglePreview', { name: f.filename })}
                    onclick={() => (openPreview = openPreview === f.uuid ? null : f.uuid)}
                  >
                    <span aria-hidden="true" class="text-[10px]">{openPreview === f.uuid ? '▾' : '▸'}</span><span class="truncate">{f.filename}</span>
                  </button>
                </td>
                <td class="px-3 py-1.5 text-right whitespace-nowrap text-neutral-500 tabular-nums max-sm:p-0">{formatBytes(f.size)}</td>
                <td class="px-3 py-1.5 max-sm:col-span-2 max-sm:p-0">
                  <select class="input w-auto max-w-56 py-1 max-sm:w-full max-sm:max-w-none" disabled={survey.demo} value={f.projectId ?? ''} onchange={(e) => { const v = (e.target as HTMLSelectElement).value; patch(f, { projectId: v ? Number(v) : null }); }} aria-label={t('files.attachTo')}>
                    <option value="">{t('files.wholeSurvey')}</option>
                    {#each survey.projects as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
                  </select>
                </td>
                <td class="px-3 py-1.5 max-sm:col-span-2 max-sm:p-0">
                  <select class="input w-auto py-1 max-sm:w-full" disabled={survey.demo} value={f.visibility} onchange={(e) => patch(f, { visibility: (e.target as HTMLSelectElement).value })} aria-label={t('files.visibility')}>
                    <option value="both">{t('files.vis.both')}</option>
                    <option value="survey_page">{t('files.vis.survey_page')}</option>
                    <option value="results">{t('files.vis.results')}</option>
                  </select>
                </td>
                <td class="px-3 py-1.5 max-sm:col-span-2 max-sm:p-0 {survey.demo ? 'max-sm:hidden' : ''}">
                  <div class="flex justify-end gap-1 max-sm:justify-start" class:hidden={survey.demo}>
                    <button class="btn-ghost btn-sm" onclick={() => rename(f)}>{t('files.renameShort')}</button>
                    <button class="btn-ghost btn-sm text-red-600 dark:text-red-400" onclick={() => remove(f)}>{t('common.delete')}</button>
                  </div>
                </td>
              </tr>
              {#if openPreview === f.uuid}
                <tr class="border-b border-neutral-100 max-sm:block dark:border-neutral-800"><td colspan="5" class="px-3 py-3 max-sm:block"><FileViewer file={f} /></td></tr>
              {/if}
            {/each}
          </tbody>
        {/each}
      </table>
    </div>
  {/if}
</div>
