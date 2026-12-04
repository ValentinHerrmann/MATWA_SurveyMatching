<script lang="ts">
  import { MAX_CAPACITY, type AdminSurveyDto, type ProjectDto, type PublicConfigDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api, uploadImage } from '$lib/api';
  import { uuidFromUrl } from '$lib/markdownImages';
  import { t, tError } from '$lib/i18n/index.svelte';
  import { importIntoSurvey, type ImportPlan } from '$lib/importer';
  import { fileStem, optionsCsv, surveyManifest } from '$lib/exporters';
  import { downloadText } from '$lib/format';
  import ExportMenu from '../ExportMenu.svelte';
  import ImportDialog from '../ImportDialog.svelte';
  import Markdown from '../Markdown.svelte';
  import MarkdownTextarea from '../MarkdownTextarea.svelte';
  import Modal from '../Modal.svelte';

  let { survey, reload, config }: { survey: AdminSurveyDto; reload: () => Promise<void>; config: PublicConfigDto } = $props();
  let importOpen = $state(false);
  let importProgress = $state<string | null>(null);
  let importFailed = $state<{ name: string; code: string }[]>([]);
  let importStopped = $state<string | null>(null);
  let editOpen = $state(false);
  let editing = $state<{ id: number | null; title: string; descriptionMd: string; capacity: number }>({ id: null, title: '', descriptionMd: '', capacity: 1 });
  let preview = $state(false);
  let uploading = $state(false);
  // Images uploaded while the editor is open; those the saved text does not use are deleted on close.
  let sessionUploads: Promise<string | null>[] = [];
  let savedMd: string | null = null;
  let originalMd = '';

  function editorUpload(file: File): Promise<string> {
    const p = uploadImage(survey.slug, file, editing.id);
    sessionUploads.push(p.catch(() => null));
    return p;
  }

  /** Removes images of a cancelled edit (or ones deleted from the text again), so they do not use up the file quota. */
  async function dropUnusedUploads() {
    const list = sessionUploads;
    const keep = (savedMd ?? '') + '\n' + originalMd;
    sessionUploads = [];
    savedMd = null;
    const urls = await Promise.all(list);
    let removed = false;
    for (const url of urls) {
      const uuid = url ? uuidFromUrl(url) : null;
      if (!uuid || keep.includes(url!)) continue;
      await api.del(`/api/admin/${survey.slug}/files/${uuid}`).catch(() => {});
      removed = true;
    }
    if (removed) await reload();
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
    preview = false;
    editOpen = true;
  }

  const act = new Action();
  const run = (fn: () => Promise<unknown>) => act.run(async () => { await fn(); await reload(); });

  async function save() {
    if (uploading) return;
    const body = { title: editing.title, descriptionMd: editing.descriptionMd, capacity: Number(editing.capacity) };
    const ok = await run(() =>
      editing.id === null ? api.post(`/api/admin/${survey.slug}/projects`, body) : api.patch(`/api/admin/${survey.slug}/projects/${editing.id}`, body),
    );
    if (ok) {
      savedMd = body.descriptionMd;
      editOpen = false;
    }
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

  const fileCount = (id: number) => survey.files.filter((f) => f.projectId === id).length;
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

<div class="space-y-4">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('projects.intro')} <span class="whitespace-nowrap">{t('projects.totalCapacity', { n: totalCapacity })}</span></p>
    <div class="flex flex-wrap gap-2">
      <button class="btn-secondary" disabled={act.busy} onclick={() => (importOpen = true)}>{t('import.button')}</button>
      {#if survey.projects.length}<ExportMenu items={exportItems} />{/if}
      <button class="btn-primary" onclick={openNew}>+ {t('create.addProject')}</button>
    </div>
  </div>
  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
  {#if importProgress}<p class="text-sm" role="status">{importProgress}</p>{/if}
  {#if importStopped}<p class="alert-error" role="alert">{importStopped}</p>{/if}
  {#if importFailed.length}
    <div class="alert-error" role="alert">
      <p>{t('import.uploadFailed', { n: importFailed.length })}</p>
      <ul class="mt-1 list-disc pl-5 text-sm">{#each importFailed as f, i (i)}<li>{f.name}: {tError(f.code)}</li>{/each}</ul>
    </div>
  {/if}
  {#if survey.projects.length === 0}
    <div class="card text-center text-sm text-neutral-500">{t('projects.empty')}</div>
  {:else}
    <div class="card overflow-x-auto !p-0">
      <table class="w-full text-left text-sm">
        <thead class="border-b border-neutral-200 bg-neutral-50 text-xs text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900/60">
          <tr>
            <th class="w-16 px-2 py-2.5"><span class="sr-only">#</span></th>
            <th class="px-3 py-2.5 font-medium">{t('field.projectTitle')}</th>
            <th class="w-24 px-3 py-2.5 font-medium">{t('field.capacity')}</th>
            <th class="px-3 py-2.5 font-medium">{t('admin.tab.files')}</th>
            <th class="px-3 py-2.5 font-medium">{t('projects.status')}</th>
            <th class="px-3 py-2.5"><span class="sr-only">{t('subs.actions')}</span></th>
          </tr>
        </thead>
        <tbody>
          {#each survey.projects as p, idx (p.id)}
            <tr class="border-b border-neutral-100 last:border-0 dark:border-neutral-800 {p.withdrawn ? 'opacity-60' : ''}">
              <td class="px-2 py-1">
                <div class="flex items-center gap-0.5">
                  <span class="w-5 text-right text-xs text-neutral-400 tabular-nums">{idx + 1}</span>
                  <button class="btn-ghost !px-1 !py-0.5 text-xs" disabled={act.busy || idx === 0} onclick={() => move(idx, -1)} aria-label={t('rank.moveUp', { title: p.title })}>▲</button>
                  <button class="btn-ghost !px-1 !py-0.5 text-xs" disabled={act.busy || idx === survey.projects.length - 1} onclick={() => move(idx, 1)} aria-label={t('rank.moveDown', { title: p.title })}>▼</button>
                </div>
              </td>
              <td class="max-w-md px-3 py-1.5">
                <button class="text-left font-medium break-words text-brand-800 hover:underline dark:text-brand-200" onclick={() => openEdit(p)}>{p.title}</button>
              </td>
              <td class="px-3 py-1.5">
                <input
                  type="number"
                  min="1"
                  max="1000"
                  class="input w-20 py-1"
                  value={p.capacity}
                  disabled={act.busy}
                  aria-label={t('projects.capacityOf', { title: p.title })}
                  onchange={(e) => setCapacity(p, e.target as HTMLInputElement)}
                />
              </td>
              <td class="px-3 py-1.5 text-neutral-500 tabular-nums">{fileCount(p.id)}</td>
              <td class="px-3 py-1.5">
                {#if p.withdrawn}<span class="badge bg-neutral-200 text-neutral-600 dark:bg-neutral-800">{t('projects.withdrawn')}</span>{:else}<span class="text-xs text-neutral-500">{t('projects.active')}</span>{/if}
              </td>
              <td class="px-3 py-1.5">
                <div class="flex flex-wrap justify-end gap-1">
                  <button class="btn-ghost btn-sm" onclick={() => openEdit(p)}>{t('common.edit')}</button>
                  {#if p.withdrawn}
                    <button class="btn-ghost btn-sm" disabled={act.busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: false }))}>{t('projects.restore')}</button>
                  {:else}
                    <button class="btn-ghost btn-sm" disabled={act.busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: true }))} title={t('projects.withdrawHint')}>{t('projects.withdraw')}</button>
                  {/if}
                  <button class="btn-ghost btn-sm text-red-600 dark:text-red-400" disabled={act.busy || p.referenced} title={p.referenced ? t('projects.referenced') : ''} onclick={() => remove(p)}>{t('common.delete')}</button>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>

<Modal bind:open={editOpen} title={editing.id === null ? t('create.addProject') : t('projects.edit')} wide>
  <div class="space-y-3">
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
        <label class="label" for="pd">{t('field.projectDescription')}</label>
        <button type="button" class="btn-ghost btn-sm" onclick={() => (preview = !preview)}>{preview ? t('common.edit') : t('common.preview')}</button>
      </div>
      {#if preview}<Markdown source={editing.descriptionMd || '—'} />{/if}
      <!-- Stays mounted during preview so running uploads still land in the text. -->
      <div class:hidden={preview}>
        <MarkdownTextarea id="pd" class="input min-h-40 font-mono" bind:value={editing.descriptionMd} bind:busy={uploading} upload={editorUpload} />
        <p class="hint">{t('field.markdownHint')} {t('field.markdownImageHint')} {t('projects.filesHint')}</p>
      </div>
    </div>
    {#if act.error}<p class="alert-error">{act.error}</p>{/if}
  </div>
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={act.busy || uploading || !editing.title.trim()} onclick={save}>{t('common.save')}</button>
  {/snippet}
</Modal>

<ImportDialog
  bind:open={importOpen}
  limits={config.limits}
  existing={{ projects: survey.projects.length, files: survey.counts.files, bytes: survey.counts.fileBytes }}
  busy={act.busy}
  onapply={applyImport}
/>
