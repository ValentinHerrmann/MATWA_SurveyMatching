<script lang="ts">
  import { MAX_CAPACITY, type AdminSurveyDto, type FileDto, type ProjectDto, type PublicConfigDto } from '@matwa/shared';
  import { untrack } from 'svelte';
  import { Action } from '$lib/action.svelte';
  import { api, ApiError, uploadFile } from '$lib/api';
  import { ImageSession } from '$lib/imageSession';
  import { withoutEmbedded } from '$lib/markdownImages';
  import { t, tError } from '$lib/i18n/index.svelte';
  import { importIntoSurvey, type ImportPlan } from '$lib/importer';
  import { fileStem, optionsCsv, surveyManifest } from '$lib/exporters';
  import { downloadText, formatBytes } from '$lib/format';
  import ExportMenu from '../ExportMenu.svelte';
  import ImportDialog from '../ImportDialog.svelte';
  import Markdown from '../Markdown.svelte';
  import MarkdownTextarea from '../MarkdownTextarea.svelte';
  import Modal from '../Modal.svelte';
  import InfoTip from '../InfoTip.svelte';
  import StepIntro from './StepIntro.svelte';
  import type { Section } from './sections';

  let {
    survey,
    reload,
    config,
    goto,
  }: { survey: AdminSurveyDto; reload: () => Promise<void>; config: PublicConfigDto; goto: (s: Section) => void } = $props();
  const active = $derived(survey.projects.filter((p) => !p.withdrawn).length);
  /** The demo survey: options can be opened and looked at, not changed. */
  const ro = $derived(survey.demo);
  let importOpen = $state(false);
  let importProgress = $state<string | null>(null);
  let importFailed = $state<{ name: string; code: string }[]>([]);
  let importStopped = $state<string | null>(null);
  let editOpen = $state(false);
  let editing = $state<{ id: number | null; title: string; descriptionMd: string; capacity: number }>({ id: null, title: '', descriptionMd: '', capacity: 1 });
  let preview = $state(false);
  let uploading = $state(false);
  // Images pasted while the editor is open; those the saved text does not use are deleted on close.
  const images = new ImageSession(untrack(() => survey.slug), () => editing.id, true);
  let savedMd: string | null = null;
  let originalMd = '';

  /** Removes images of a cancelled edit (or ones deleted from the text again), so they do not use up the file quota. */
  async function dropUnusedUploads() {
    const keep = (savedMd ?? '') + '\n' + originalMd;
    savedMd = null;
    if (await images.drop(keep)) await reload();
  }

  let wasOpen = false;
  $effect(() => {
    if (editOpen) wasOpen = true;
    else if (wasOpen) {
      wasOpen = false;
      void dropUnusedUploads();
    }
  });

  function openNew() {
    originalMd = '';
    editing = { id: null, title: '', descriptionMd: '', capacity: 1 };
    preview = false;
    editOpen = true;
  }
  function openEdit(p: ProjectDto) {
    originalMd = p.descriptionMd;
    editing = { id: p.id, title: p.title, descriptionMd: p.descriptionMd, capacity: p.capacity };
    preview = ro;
    editOpen = true;
  }

  const act = new Action();
  const run = (fn: () => Promise<unknown>) => act.run(async () => { await fn(); await reload(); });

  /** Saves the option; `keepOpen` turns a new option into an edited one, so attachments can be added right away. */
  async function save(keepOpen = false) {
    if (uploading) return;
    const body = { title: editing.title, descriptionMd: editing.descriptionMd, capacity: Number(editing.capacity) };
    let createdId: number | null = null;
    let failed: { name: string; code: string }[] = [];
    const ok = await run(async () => {
      if (editing.id !== null) {
        await api.patch(`/api/admin/${survey.slug}/projects/${editing.id}`, body);
        return;
      }
      // Images pasted into a new option are held locally: create the option first, then upload them to it.
      const id = (await api.post<{ id: number }>(`/api/admin/${survey.slug}/projects`, { ...body, descriptionMd: ImageSession.withoutHeld(body.descriptionMd) })).id;
      createdId = id;
      const done = await images.commit(id, body.descriptionMd);
      failed = done.failed;
      body.descriptionMd = done.md;
      if (done.md !== ImageSession.withoutHeld(editing.descriptionMd)) await api.patch(`/api/admin/${survey.slug}/projects/${id}`, { descriptionMd: done.md });
    });
    if (createdId !== null) {
      // From here on it is an existing option (also if storing the image links failed).
      editing.id = createdId;
      editing.descriptionMd = body.descriptionMd;
      originalMd = body.descriptionMd;
    }
    if (!ok) return;
    savedMd = body.descriptionMd;
    if (failed.length) {
      act.error = `${t('markdown.pendingImagesFailed', { n: failed.length })} (${failed.map((x) => `${x.name}: ${tError(x.code)}`).join(', ')})`;
      return;
    }
    if (keepOpen && createdId !== null) attachInput?.click();
    else editOpen = false;
  }

  // Quick add: a title and places straight in the list.
  let quickTitle = $state('');
  let quickCapacity = $state(1);
  async function quickAdd(e: SubmitEvent) {
    e.preventDefault();
    if (!quickTitle.trim()) return;
    const body = { title: quickTitle.trim(), descriptionMd: '', capacity: Number(quickCapacity) || 1 };
    if (await run(() => api.post(`/api/admin/${survey.slug}/projects`, body))) {
      quickTitle = '';
      quickInput?.focus();
    }
  }
  let quickInput: HTMLInputElement | undefined = $state();

  // Attachments of the option in the edit dialog.
  let attachInput: HTMLInputElement | undefined = $state();
  let attachProgress = $state<string | null>(null);
  const attach = new Action();
  // Images embedded in the description are part of the text, not separate attachments (removing one would break it).
  const editFiles = $derived<FileDto[]>(
    editing.id === null ? [] : withoutEmbedded(survey.files.filter((f) => f.projectId === editing.id), editing.descriptionMd, originalMd),
  );
  async function addAttachments(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    const pid = editing.id;
    if (!files.length || pid === null) return;
    await attach.run(async () => {
      try {
        for (const [i, f] of files.entries()) {
          if (f.size > config.limits.fileMaxBytes) throw new Error(`${f.name}: ${t('files.tooLarge', { size: formatBytes(config.limits.fileMaxBytes) })}`);
          attachProgress = t('import.uploading', { done: i, total: files.length });
          await uploadFile(survey.slug, f, { visibility: 'both', projectId: pid }, () => {});
        }
      } finally {
        attachProgress = null;
        input.value = '';
        await reload();
      }
    }, (err) => (err instanceof ApiError ? null : (err as Error).message));
  }
  function removeAttachment(f: FileDto) {
    if (confirm(t('files.confirmDelete', { name: f.filename }))) attach.run(async () => { await api.del(`/api/admin/${survey.slug}/files/${f.uuid}`); await reload(); });
  }

  function move(idx: number, delta: number) {
    const ids = survey.projects.map((p) => p.id);
    const j = idx + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    run(() => api.put(`/api/admin/${survey.slug}/projects/order`, { ids }));
  }

  function remove(p: ProjectDto) {
    if (!confirm(t('projects.confirmDelete', { title: p.title }))) return;
    run(() => api.del(`/api/admin/${survey.slug}/projects/${p.id}`));
  }
  async function applyImport(plan: ImportPlan) {
    importFailed = [];
    importStopped = null;
    importOpen = false;
    await act.run(async () => {
      try {
        const r = await importIntoSurvey(survey.slug, plan, (m) => (importProgress = t(m.key, m.params)));
        importFailed = r.failed;
        if (r.stopped) {
          importStopped = t('import.stopped', { created: r.created, total: r.total, title: r.stopped.title, error: tError(r.stopped.code) });
        }
      } finally {
        importProgress = null;
        await reload();
      }
    });
  }

  /** One line of the description as plain text, without Markdown images. */
  const excerpt = (md: string) => md.replace(/!\[[^\]\n]*\]\([^)\s]*\)/g, '').replace(/\s+/g, ' ').trim();
  const fileCount = (p: ProjectDto) => withoutEmbedded(survey.files.filter((f) => f.projectId === p.id), p.descriptionMd).length;
  const totalCapacity = $derived(survey.projects.filter((p) => !p.withdrawn).reduce((a, p) => a + p.capacity, 0));
  function setCapacity(p: ProjectDto, input: HTMLInputElement) {
    const n = Number(input.value);
    if (!Number.isInteger(n) || n < 1 || n > MAX_CAPACITY) input.value = String(p.capacity); // rejected: show the stored value again
    if (!Number.isInteger(n) || n < 1 || n > MAX_CAPACITY || n === p.capacity) return;
    run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { capacity: n }));
  }
  const exportItems = $derived([
    { label: t('export.optionsCsv'), hint: t('export.reuseHint'), onclick: () => downloadText('options.csv', optionsCsv(survey.projects), 'text/csv') },
    {
      label: t('export.surveyJson'),
      onclick: () => downloadText(`${fileStem(survey.title)}-survey.json`, JSON.stringify(surveyManifest(survey), null, 2) + '\n', 'application/json'),
    },
  ]);
</script>

<div class="space-y-8">
  <StepIntro kicker={t('steps.stepN', { n: 1 })} title={t('steps.options')} text={t('options.intro')}>
    {#snippet actions()}
      {#if active && survey.effectiveState === 'draft'}
        <button class="btn-primary btn-lg" onclick={() => goto('collect')}>{t('options.next')} →</button>
      {/if}
      {#if !ro}<button class="link" disabled={act.busy} onclick={() => (importOpen = true)}>{t('import.button')}</button>{/if}
      {#if survey.projects.length}<ExportMenu items={exportItems} size="sm" align="left" />{/if}
    {/snippet}
  </StepIntro>

  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
  {#if importProgress}<p class="text-sm" role="status">{importProgress}</p>{/if}
  {#if importStopped}<p class="alert-error" role="alert">{importStopped}</p>{/if}
  {#if importFailed.length}
    <div class="alert-error" role="alert">
      <p>{t('import.uploadFailed', { n: importFailed.length })}</p>
      <ul class="mt-1 list-disc pl-5 text-sm">{#each importFailed as f, i (i)}<li>{f.name}: {tError(f.code)}</li>{/each}</ul>
    </div>
  {/if}

  <section>
    <div class="section-head">
      <h3 class="section-title">{t('options.listTitle')} <span class="font-sans text-base font-normal text-neutral-500">({active})</span></h3>
      <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('projects.totalCapacity', { n: totalCapacity })}</p>
    </div>
    <!-- Phones: each option is a stacked block (number | title | places, then attachments and actions below). -->
    <div class="sheet scroll-x">
      <table class="w-full text-left max-sm:block">
        <thead class="border-b border-neutral-200 text-xs text-neutral-500 max-sm:hidden dark:border-neutral-800">
          <tr>
            <th class="w-10 px-3 py-2 font-medium">#</th>
            <th class="px-3 py-2 font-medium">{t('field.projectTitle')}</th>
            <th class="w-24 px-3 py-2 font-medium"><span class="flex items-center gap-1.5">{t('field.capacity')} <InfoTip label={t('help.capacity')} text={t('help.capacityText')} /></span></th>
            <th class="px-3 py-2 font-medium">{t('options.attachments')}</th>
            <th class="px-3 py-2"><span class="sr-only">{t('subs.actions')}</span></th>
          </tr>
        </thead>
        <tbody class="rows max-sm:block">
          {#each survey.projects as p, idx (p.id)}
            <tr class="max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:items-start max-sm:py-1 {p.withdrawn ? 'text-neutral-400 dark:text-neutral-500' : ''}">
              <td class="px-3 py-2 align-top max-sm:row-span-2 max-sm:pr-1">
                <div class="flex items-center gap-0.5 text-sm">
                  <span class="w-5 text-neutral-400 tabular-nums">{idx + 1}</span>
                  {#if !ro}
                  <span class="flex flex-col max-sm:gap-1">
                    <button class="px-1 text-[10px] leading-3 max-sm:h-8 max-sm:w-9 max-sm:rounded max-sm:border max-sm:border-neutral-200 max-sm:dark:border-neutral-700 text-neutral-400 hover:text-neutral-900 disabled:opacity-30 dark:hover:text-white" disabled={act.busy || idx === 0} onclick={() => move(idx, -1)} aria-label={t('rank.moveUp', { title: p.title })}>▲</button>
                    <button class="px-1 text-[10px] leading-3 text-neutral-400 hover:text-neutral-900 disabled:opacity-30 max-sm:h-8 max-sm:w-9 max-sm:rounded max-sm:border max-sm:border-neutral-200 dark:hover:text-white max-sm:dark:border-neutral-700" disabled={act.busy || idx === survey.projects.length - 1} onclick={() => move(idx, 1)} aria-label={t('rank.moveDown', { title: p.title })}>▼</button>
                  </span>
                  {/if}
                </div>
              </td>
              <td class="max-w-md px-3 py-2 max-sm:min-w-0 max-sm:px-1">
                <button class="text-left font-medium break-anywhere hyphens-auto text-neutral-900 hover:underline dark:text-white" onclick={() => openEdit(p)}>{p.title}</button>
                {#if p.withdrawn}<span class="ml-2 badge bg-neutral-200 text-neutral-600 dark:bg-neutral-800">{t('projects.withdrawn')}</span>{/if}
                {#if excerpt(p.descriptionMd)}<p class="line-clamp-1 text-sm text-neutral-500">{excerpt(p.descriptionMd)}</p>{/if}
              </td>
              <td class="px-3 py-2 max-sm:pl-1">
                <span class="block text-[11px] text-neutral-500 sm:hidden" aria-hidden="true">{t('field.capacity')}</span>
                <input
                  type="number"
                  min="1"
                  max="1000"
                  class="input w-20 py-1 max-sm:w-16"
                  value={p.capacity}
                  disabled={act.busy || ro}
                  aria-label={t('projects.capacityOf', { title: p.title })}
                  onchange={(e) => setCapacity(p, e.target as HTMLInputElement)}
                />
              </td>
              <td class="px-3 py-2 text-sm max-sm:col-start-2 max-sm:px-1 max-sm:py-0.5 {ro && !fileCount(p) ? 'max-sm:hidden' : ''}">
                {#if fileCount(p) || !ro}<button class="link" onclick={() => openEdit(p)}>{fileCount(p) ? t('projects.files', { n: fileCount(p) }) : t('options.addAttachment')}</button>{:else}<span class="text-neutral-400 max-sm:hidden">–</span>{/if}
              </td>
              <td class="px-3 py-2 max-sm:col-span-2 max-sm:col-start-2 max-sm:px-1 max-sm:pt-1 max-sm:pb-2">
                <div class="flex flex-wrap justify-end gap-x-4 gap-y-1 max-sm:justify-start">
                  <button class="link" onclick={() => openEdit(p)}>{ro ? t('common.details') : t('common.edit')}</button>
                  {#if ro}
                    <!-- read-only demo -->
                  {:else if p.withdrawn}
                    <button class="link" disabled={act.busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: false }))}>{t('projects.restore')}</button>
                    {#if !p.referenced}<button class="link !text-red-700 dark:!text-red-400" disabled={act.busy} onclick={() => remove(p)}>{t('common.delete')}</button>{/if}
                  {:else if p.referenced}
                    <button class="link" disabled={act.busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: true }))} title={t('projects.withdrawHint')}>{t('projects.withdraw')}</button>
                  {:else}
                    <button class="link !text-red-700 dark:!text-red-400" disabled={act.busy} onclick={() => remove(p)}>{t('common.delete')}</button>
                  {/if}
                </div>
              </td>
            </tr>
          {/each}
          {#if !ro}
          <tr class="bg-neutral-50/70 max-sm:flex max-sm:items-start dark:bg-neutral-950/40">
            <td class="px-3 py-2 text-neutral-400 max-sm:pt-4">{survey.projects.length + 1}</td>
            <td class="px-3 py-2 max-sm:min-w-0 max-sm:flex-1 max-sm:pl-0" colspan="4">
              <form class="flex flex-wrap items-center gap-2" onsubmit={quickAdd}>
                <input bind:this={quickInput} class="input min-w-0 flex-1 basis-full sm:min-w-48 sm:basis-auto" bind:value={quickTitle} maxlength="200" placeholder={t('options.newPlaceholder')} aria-label={t('field.projectTitle')} />
                <label class="flex items-center gap-2 text-sm">{t('field.capacity')}<input type="number" class="input w-20" min="1" max="1000" bind:value={quickCapacity} /></label>
                <button class="btn-primary" disabled={act.busy || !quickTitle.trim()}>+ {t('create.addProject')}</button>
                <button type="button" class="link" onclick={openNew}>{t('options.withDetails')}</button>
              </form>
            </td>
          </tr>
          {/if}
        </tbody>
      </table>
    </div>
    <p class="hint flex items-center gap-1.5">{t('projects.intro')} <InfoTip label={t('help.withdraw')} text={t('help.withdrawText')} /></p>
  </section>
</div>

<Modal bind:open={editOpen} title={editing.id === null ? t('create.addProject') : ro ? editing.title : t('projects.edit')} wide>
  <fieldset class="space-y-3" disabled={ro}>
    <div>
      <label class="label" for="pt">{t('field.projectTitle')}</label>
      <input id="pt" class="input" bind:value={editing.title} maxlength="200" />
    </div>
    <div>
      <label class="label" for="pc">{t('field.capacity')}</label>
      <input id="pc" type="number" class="input w-28" min="1" max="1000" bind:value={editing.capacity} />
    </div>
    <div>
      <div class="flex items-center justify-between">
        <span class="mb-1 flex items-center gap-1.5"><label class="label !mb-0" for="pd">{t('field.projectDescription')}</label><InfoTip label={t('help.markdown')} text={t('help.markdownText')} example={t('help.markdownExample')} after={t('help.markdownAfter')} /></span>
        {#if !ro}<button type="button" class="btn-ghost btn-sm" onclick={() => (preview = !preview)}>{preview ? t('common.edit') : t('common.preview')}</button>{/if}
      </div>
      {#if preview}<Markdown source={editing.descriptionMd || '—'} />{/if}
      <!-- Stays mounted during preview so running uploads still land in the text. -->
      <div class:hidden={preview}>
        <MarkdownTextarea id="pd" class="input min-h-40 font-mono" bind:value={editing.descriptionMd} bind:busy={uploading} upload={images.upload} />
        <p class="hint">{t('field.markdownHint')} {t('field.markdownImageHint')}</p>
      </div>
    </div>
    <div>
      <span class="label">{t('options.attachments')}</span>
      {#if editing.id === null}
        <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('options.attachAfterSave')}</p>
      {:else}
        {#if editFiles.length}
          <ul class="rows mb-2 border-y border-neutral-200 text-sm dark:border-neutral-800">
            {#each editFiles as f (f.uuid)}
              <li class="flex items-center justify-between gap-3 py-1.5">
                <span class="truncate">{f.filename} <span class="text-neutral-500">· {formatBytes(f.size)}</span></span>
                {#if !ro}<button class="link !text-red-700 dark:!text-red-400" disabled={attach.busy} onclick={() => removeAttachment(f)}>{t('common.remove')}</button>{/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if !ro}
          <button type="button" class="btn-secondary btn-sm" disabled={attach.busy} onclick={() => attachInput?.click()}>+ {t('options.addAttachment')}</button>
          {#if attachProgress}<span class="ml-2 text-sm" role="status">{attachProgress}</span>{/if}
          <p class="hint">{t('options.attachHint')}</p>
        {:else if !editFiles.length}<p class="text-sm text-neutral-500">–</p>{/if}
      {/if}
      <input bind:this={attachInput} type="file" multiple class="hidden" onchange={addAttachments} aria-label={t('options.addAttachment')} />
      {#if attach.error}<p class="alert-error mt-2">{attach.error}</p>{/if}
    </div>
    {#if act.error}<p class="alert-error">{act.error}</p>{/if}
  </fieldset>
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{editing.id === null ? t('common.cancel') : t('common.close')}</button>
    {#if editing.id === null}
      <button class="btn-secondary" disabled={act.busy || uploading || !editing.title.trim()} onclick={() => save(true)}>{t('options.saveAndAttach')}</button>
    {/if}
    {#if !ro}<button class="btn-primary" disabled={act.busy || uploading || !editing.title.trim()} onclick={() => save()}>{t('common.save')}</button>{/if}
  {/snippet}
</Modal>

<ImportDialog
  bind:open={importOpen}
  limits={config.limits}
  existing={{ projects: survey.projects.length, files: survey.counts.files, bytes: survey.counts.fileBytes }}
  busy={act.busy}
  onapply={applyImport}
/>
