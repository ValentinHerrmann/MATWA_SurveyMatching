<script lang="ts">
  import type { AdminSurveyDto, ProjectDto, PublicConfigDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api } from '$lib/api';
  import { t, tError } from '$lib/i18n/index.svelte';
  import { includedOptions, uploadPlanFiles, type ImportPlan } from '$lib/importer';
  import ImportDialog from '../ImportDialog.svelte';
  import Markdown from '../Markdown.svelte';
  import Modal from '../Modal.svelte';

  let { survey, reload, config }: { survey: AdminSurveyDto; reload: () => Promise<void>; config: PublicConfigDto } = $props();
  let importOpen = $state(false);
  let importProgress = $state<string | null>(null);
  let importFailed = $state<{ name: string; code: string }[]>([]);
  let editOpen = $state(false);
  let editing = $state<{ id: number | null; title: string; descriptionMd: string; capacity: number }>({ id: null, title: '', descriptionMd: '', capacity: 1 });
  let preview = $state(false);

  function openNew() {
    editing = { id: null, title: '', descriptionMd: '', capacity: 1 };
    preview = false;
    editOpen = true;
  }
  function openEdit(p: ProjectDto) {
    editing = { id: p.id, title: p.title, descriptionMd: p.descriptionMd, capacity: p.capacity };
    preview = false;
    editOpen = true;
  }

  const act = new Action();
  const run = (fn: () => Promise<unknown>) => act.run(async () => { await fn(); await reload(); });

  async function save() {
    const body = { title: editing.title, descriptionMd: editing.descriptionMd, capacity: Number(editing.capacity) };
    const ok = await run(() =>
      editing.id === null ? api.post(`/api/admin/${survey.slug}/projects`, body) : api.patch(`/api/admin/${survey.slug}/projects/${editing.id}`, body),
    );
    if (ok) editOpen = false;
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
    importOpen = false;
    await act.run(async () => {
      const opts = includedOptions(plan);
      const ids: number[] = [];
      try {
        for (const [i, o] of opts.entries()) {
          importProgress = t('import.creating', { done: i, total: opts.length });
          const r = await api.post<{ id: number }>(`/api/admin/${survey.slug}/projects`, {
            title: o.title.trim(),
            descriptionMd: o.descriptionMd,
            capacity: Number(o.capacity) || 1,
          });
          ids.push(r.id);
        }
        importFailed = await uploadPlanFiles(survey.slug, plan, ids, (done, total) => (importProgress = t('import.uploading', { done, total })));
      } finally {
        importProgress = null;
        await reload();
      }
    });
  }

  const fileCount = (id: number) => survey.files.filter((f) => f.projectId === id).length;
</script>

<div class="space-y-4">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('projects.intro')}</p>
    <div class="flex flex-wrap gap-2">
      <button class="btn-secondary" disabled={act.busy} onclick={() => (importOpen = true)}>{t('import.button')}</button>
      <button class="btn-primary" onclick={openNew}>+ {t('create.addProject')}</button>
    </div>
  </div>
  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
  {#if importProgress}<p class="text-sm" role="status">{importProgress}</p>{/if}
  {#if importFailed.length}
    <div class="alert-error" role="alert">
      <p>{t('import.uploadFailed', { n: importFailed.length })}</p>
      <ul class="mt-1 list-disc pl-5 text-sm">{#each importFailed as f, i (i)}<li>{f.name}: {tError(f.code)}</li>{/each}</ul>
    </div>
  {/if}
  {#if survey.projects.length === 0}
    <div class="card text-center text-sm text-neutral-500">{t('projects.empty')}</div>
  {/if}
  <ul class="space-y-2">
    {#each survey.projects as p, idx (p.id)}
      <li class="card flex flex-wrap items-center gap-3 !p-4 {p.withdrawn ? 'opacity-60' : ''}">
        <div class="flex flex-col">
          <button class="btn-ghost btn-sm" disabled={act.busy || idx === 0} onclick={() => move(idx, -1)} aria-label={t('rank.moveUp', { title: p.title })}>▲</button>
          <button class="btn-ghost btn-sm" disabled={act.busy || idx === survey.projects.length - 1} onclick={() => move(idx, 1)} aria-label={t('rank.moveDown', { title: p.title })}>▼</button>
        </div>
        <div class="min-w-0 flex-1">
          <p class="font-medium break-words">{p.title}
            {#if p.withdrawn}<span class="badge ml-1 bg-neutral-200 text-neutral-600 dark:bg-neutral-800">{t('projects.withdrawn')}</span>{/if}
          </p>
          <p class="text-xs text-neutral-500">{t('rank.places', { n: p.capacity })} · {t('projects.files', { n: fileCount(p.id) })}</p>
        </div>
        <div class="flex flex-wrap gap-1">
          <button class="btn-secondary btn-sm" onclick={() => openEdit(p)}>{t('common.edit')}</button>
          {#if p.withdrawn}
            <button class="btn-secondary btn-sm" disabled={act.busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: false }))}>{t('projects.restore')}</button>
          {:else}
            <button class="btn-secondary btn-sm" disabled={act.busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: true }))} title={t('projects.withdrawHint')}>{t('projects.withdraw')}</button>
          {/if}
          <button class="btn-ghost btn-sm text-red-600 dark:text-red-400" disabled={act.busy || p.referenced} title={p.referenced ? t('projects.referenced') : ''} onclick={() => remove(p)}>{t('common.delete')}</button>
        </div>
      </li>
    {/each}
  </ul>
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
      {#if preview}
        <Markdown source={editing.descriptionMd || '—'} />
      {:else}
        <textarea id="pd" class="input min-h-40 font-mono" bind:value={editing.descriptionMd} maxlength="20000"></textarea>
        <p class="hint">{t('field.markdownHint')} {t('projects.filesHint')}</p>
      {/if}
    </div>
    {#if act.error}<p class="alert-error">{act.error}</p>{/if}
  </div>
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={act.busy || !editing.title.trim()} onclick={save}>{t('common.save')}</button>
  {/snippet}
</Modal>

<ImportDialog
  bind:open={importOpen}
  limits={config.limits}
  existing={{ projects: survey.projects.length, files: survey.counts.files, bytes: survey.counts.fileBytes }}
  busy={act.busy}
  onapply={applyImport}
/>
