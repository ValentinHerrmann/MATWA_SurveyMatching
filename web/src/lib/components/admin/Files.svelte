<script lang="ts">
  import { guessKindByName, type AdminSurveyDto, type FileDto, type FileVisibility, type PublicConfigDto } from '@matwa/shared';
  import { api, ApiError, uploadFile } from '$lib/api';
  import { formatBytes } from '$lib/format';
  import { t, tError } from '$lib/i18n/index.svelte';
  import FileViewer from '../FileViewer.svelte';

  let { survey, reload, config }: { survey: AdminSurveyDto; reload: () => Promise<void>; config: PublicConfigDto } = $props();
  let visibility = $state<FileVisibility>('both');
  let projectId = $state<number | null>(null);
  let queue = $state<{ name: string; size: number; progress: number; error: string | null; warnings: string[] }[]>([]);
  let error = $state<string | null>(null);
  let input: HTMLInputElement | undefined = $state();

  const used = $derived(survey.counts.fileBytes);

  async function onPick(e: Event) {
    const files = Array.from((e.target as HTMLInputElement).files ?? []);
    if (!files.length) return;
    let total = used;
    const entries = files.map((f) => {
      const warnings: string[] = [];
      if (guessKindByName(f.name) === 'other') warnings.push(t('files.warnType'));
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

  async function patch(f: FileDto, body: Record<string, unknown>) {
    error = null;
    try {
      await api.patch(`/api/admin/${survey.slug}/files/${f.uuid}`, body);
      await reload();
    } catch (e) {
      error = tError((e as ApiError).code);
    }
  }
  async function remove(f: FileDto) {
    if (!confirm(t('files.confirmDelete', { name: f.filename }))) return;
    try {
      await api.del(`/api/admin/${survey.slug}/files/${f.uuid}`);
      await reload();
    } catch (e) {
      error = tError((e as ApiError).code);
    }
  }
  function rename(f: FileDto) {
    const n = prompt(t('files.rename'), f.filename);
    if (n && n.trim() && n !== f.filename) patch(f, { filename: n.trim() });
  }
</script>

<div class="space-y-6">
  <section class="card space-y-4">
    <h2 class="font-semibold">{t('files.upload')}</h2>
    <p class="text-sm text-slate-600 dark:text-slate-400">{t('files.intro')}</p>
    <div class="grid gap-3 sm:grid-cols-2">
      <div>
        <label class="label" for="vis">{t('files.visibility')}</label>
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
    <input bind:this={input} type="file" multiple class="input" onchange={onPick} aria-label={t('files.upload')} />
    <p class="hint">{t('files.usage', { used: formatBytes(used), max: formatBytes(config.limits.surveyMaxBytes), n: survey.counts.files, maxN: config.limits.maxFilesPerSurvey })}</p>
    {#each queue as q, i (i)}
      <div class="text-sm">
        <div class="flex justify-between"><span class="truncate">{q.name}</span><span>{formatBytes(q.size)}</span></div>
        {#if q.error}<p class="text-rose-600">{q.error}</p>{:else}<progress class="w-full" max="1" value={q.progress}></progress>{/if}
      </div>
    {/each}
  </section>

  {#if error}<p class="alert-error" role="alert">{error}</p>{/if}

  <section class="space-y-3">
    {#each survey.files as f (f.uuid)}
      <div class="card space-y-3 !p-4">
        <FileViewer file={f} />
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <select class="input w-auto" value={f.visibility} onchange={(e) => patch(f, { visibility: (e.target as HTMLSelectElement).value })} aria-label={t('files.visibility')}>
            <option value="both">{t('files.vis.both')}</option>
            <option value="survey_page">{t('files.vis.survey_page')}</option>
            <option value="results">{t('files.vis.results')}</option>
          </select>
          <select class="input w-auto" value={f.projectId ?? ''} onchange={(e) => { const v = (e.target as HTMLSelectElement).value; patch(f, { projectId: v ? Number(v) : null }); }} aria-label={t('files.attachTo')}>
            <option value="">{t('files.wholeSurvey')}</option>
            {#each survey.projects as p (p.id)}<option value={p.id}>{p.title}</option>{/each}
          </select>
          <button class="btn-ghost btn-sm" onclick={() => rename(f)}>{t('files.renameShort')}</button>
          <button class="btn-ghost btn-sm text-rose-600" onclick={() => remove(f)}>{t('common.delete')}</button>
        </div>
      </div>
    {:else}
      <div class="card text-center text-sm text-slate-500">{t('files.empty')}</div>
    {/each}
  </section>
</div>
