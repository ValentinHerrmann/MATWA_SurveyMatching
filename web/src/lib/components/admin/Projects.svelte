<script lang="ts">
  import type { AdminSurveyDto, ProjectDto } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { t, tError } from '$lib/i18n/index.svelte';
  import Markdown from '../Markdown.svelte';
  import Modal from '../Modal.svelte';

  let { survey, reload }: { survey: AdminSurveyDto; reload: () => Promise<void> } = $props();
  let error = $state<string | null>(null);
  let editOpen = $state(false);
  let editing = $state<{ id: number | null; title: string; descriptionMd: string; capacity: number }>({ id: null, title: '', descriptionMd: '', capacity: 1 });
  let preview = $state(false);
  let busy = $state(false);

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

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    error = null;
    try {
      await fn();
      await reload();
      return true;
    } catch (e) {
      error = tError((e as ApiError).code);
      return false;
    } finally {
      busy = false;
    }
  }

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
  const fileCount = (id: number) => survey.files.filter((f) => f.projectId === id).length;
</script>

<div class="space-y-4">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <p class="text-sm text-slate-600 dark:text-slate-400">{t('projects.intro')}</p>
    <button class="btn-primary" onclick={openNew}>+ {t('create.addProject')}</button>
  </div>
  {#if error}<p class="alert-error" role="alert">{error}</p>{/if}
  {#if survey.projects.length === 0}
    <div class="card text-center text-sm text-slate-500">{t('projects.empty')}</div>
  {/if}
  <ul class="space-y-2">
    {#each survey.projects as p, idx (p.id)}
      <li class="card flex flex-wrap items-center gap-3 !p-4 {p.withdrawn ? 'opacity-60' : ''}">
        <div class="flex flex-col">
          <button class="btn-ghost btn-sm" disabled={busy || idx === 0} onclick={() => move(idx, -1)} aria-label={t('rank.moveUp', { title: p.title })}>▲</button>
          <button class="btn-ghost btn-sm" disabled={busy || idx === survey.projects.length - 1} onclick={() => move(idx, 1)} aria-label={t('rank.moveDown', { title: p.title })}>▼</button>
        </div>
        <div class="min-w-0 flex-1">
          <p class="font-medium break-words">{p.title}
            {#if p.withdrawn}<span class="badge ml-1 bg-slate-200 text-slate-600 dark:bg-slate-800">{t('projects.withdrawn')}</span>{/if}
          </p>
          <p class="text-xs text-slate-500">{t('rank.places', { n: p.capacity })} · {t('projects.files', { n: fileCount(p.id) })}</p>
        </div>
        <div class="flex flex-wrap gap-1">
          <button class="btn-secondary btn-sm" onclick={() => openEdit(p)}>{t('common.edit')}</button>
          {#if p.withdrawn}
            <button class="btn-secondary btn-sm" disabled={busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: false }))}>{t('projects.restore')}</button>
          {:else}
            <button class="btn-secondary btn-sm" disabled={busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/projects/${p.id}`, { withdrawn: true }))} title={t('projects.withdrawHint')}>{t('projects.withdraw')}</button>
          {/if}
          <button class="btn-ghost btn-sm text-rose-600" disabled={busy || p.referenced} title={p.referenced ? t('projects.referenced') : ''} onclick={() => remove(p)}>{t('common.delete')}</button>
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
        <div class="input min-h-40"><Markdown source={editing.descriptionMd || '—'} /></div>
      {:else}
        <textarea id="pd" class="input min-h-40 font-mono" bind:value={editing.descriptionMd} maxlength="20000"></textarea>
        <p class="hint">{t('field.markdownHint')} {t('projects.filesHint')}</p>
      {/if}
    </div>
    {#if error}<p class="alert-error">{error}</p>{/if}
  </div>
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={busy || !editing.title.trim()} onclick={save}>{t('common.save')}</button>
  {/snippet}
</Modal>
