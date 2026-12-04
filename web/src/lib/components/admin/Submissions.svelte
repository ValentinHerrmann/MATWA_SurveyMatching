<script lang="ts">
  import { onMount } from 'svelte';
  import type { AdminSurveyDto, SubmissionDto } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import Modal from '../Modal.svelte';
  import RankingEditor from '../RankingEditor.svelte';

  let { survey, reload }: { survey: AdminSurveyDto; reload: () => Promise<void> } = $props();
  let subs = $state<SubmissionDto[]>([]);
  let error = $state<string | null>(null);
  let filter = $state('');
  let editOpen = $state(false);
  let editing = $state<{ id: number | null; name: string; ranking: number[]; comment: string }>({ id: null, name: '', ranking: [], comment: '' });
  let busy = $state(false);

  const titles = $derived(new Map(survey.projects.map((p) => [p.id, p.title])));
  const activeProjects = $derived(survey.projects.filter((p) => !p.withdrawn));
  const shown = $derived(subs.filter((s) => s.name.toLowerCase().includes(filter.toLowerCase())));

  async function load() {
    subs = await api.get(`/api/admin/${survey.slug}/submissions`);
  }
  onMount(load);

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    error = null;
    try {
      await fn();
      await Promise.all([load(), reload()]);
      return true;
    } catch (e) {
      error = (e as ApiError).code === 'NAME_TAKEN' ? t('student.nameTaken') : tError((e as ApiError).code);
      return false;
    } finally {
      busy = false;
    }
  }

  function openNew() {
    editing = { id: null, name: '', ranking: [], comment: '' };
    editOpen = true;
  }
  function openEdit(s: SubmissionDto) {
    editing = { id: s.id, name: s.name, ranking: s.ranking.filter((id) => activeProjects.some((p) => p.id === id)), comment: s.comment ?? '' };
    editOpen = true;
  }
  async function save() {
    const body = { name: editing.name, ranking: editing.ranking, comment: editing.comment || null };
    const ok = await run(() =>
      editing.id === null ? api.post(`/api/admin/${survey.slug}/submissions`, body) : api.patch(`/api/admin/${survey.slug}/submissions/${editing.id}`, body),
    );
    if (ok) editOpen = false;
  }
  function remove(s: SubmissionDto) {
    if (confirm(t('subs.confirmDelete', { name: s.name }))) run(() => api.del(`/api/admin/${survey.slug}/submissions/${s.id}`));
  }
</script>

<div class="space-y-4">
  <div class="flex flex-wrap items-center gap-2">
    <input class="input max-w-xs" placeholder={t('subs.filter')} bind:value={filter} aria-label={t('subs.filter')} />
    <span class="text-sm text-slate-500">{t('admin.submissionsCount', { n: subs.length })}</span>
    <div class="ml-auto flex gap-2">
      <a class="btn-secondary" href="/api/admin/{survey.slug}/export.csv?lang={i18n.locale}" download>⬇ CSV</a>
      <button class="btn-primary" onclick={openNew} disabled={activeProjects.length === 0}>+ {t('subs.add')}</button>
    </div>
  </div>
  <p class="text-xs text-slate-500">{t('subs.lockHint')}</p>
  {#if error}<p class="alert-error" role="alert">{error}</p>{/if}

  <div class="card overflow-x-auto !p-0">
    <table class="w-full text-left text-sm">
      <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800">
        <tr>
          <th class="px-4 py-3">{t('student.name')}</th>
          <th class="px-4 py-3">{t('subs.ranking')}</th>
          <th class="px-4 py-3">{t('subs.submitted')}</th>
          <th class="px-4 py-3"><span class="sr-only">{t('subs.actions')}</span></th>
        </tr>
      </thead>
      <tbody>
        {#each shown as s (s.id)}
          <tr class="border-b border-slate-100 align-top last:border-0 dark:border-slate-800">
            <td class="px-4 py-3">
              <p class="font-medium">{s.name}</p>
              <p class="mt-0.5 flex flex-wrap gap-1">
                {#if !s.locked}<span class="badge bg-amber-100 text-amber-800">{t('subs.unlocked')}</span>{/if}
                {#if s.source === 'admin'}<span class="badge bg-slate-100 text-slate-600 dark:bg-slate-800">{t('subs.byAdmin')}</span>{/if}
              </p>
              {#if s.comment}<p class="mt-1 max-w-xs text-xs text-slate-500 italic">„{s.comment}“</p>{/if}
            </td>
            <td class="px-4 py-3">
              <ol class="list-decimal pl-4">
                {#each s.ranking as id (id)}<li class={survey.projects.find((p) => p.id === id)?.withdrawn ? 'line-through opacity-60' : ''}>{titles.get(id)}</li>{/each}
              </ol>
            </td>
            <td class="px-4 py-3 whitespace-nowrap text-slate-500">{formatDate(s.updatedAt, i18n.locale)}</td>
            <td class="px-4 py-3">
              <div class="flex flex-wrap justify-end gap-1">
                <button class="btn-ghost btn-sm" disabled={busy} onclick={() => run(() => api.patch(`/api/admin/${survey.slug}/submissions/${s.id}`, { locked: !s.locked }))}>
                  {s.locked ? t('subs.unlock') : t('subs.lock')}
                </button>
                <button class="btn-ghost btn-sm" onclick={() => openEdit(s)}>{t('common.edit')}</button>
                <button class="btn-ghost btn-sm text-rose-600" disabled={busy} onclick={() => remove(s)}>{t('common.delete')}</button>
              </div>
            </td>
          </tr>
        {:else}
          <tr><td colspan="4" class="px-4 py-8 text-center text-slate-500">{t('subs.empty')}</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>

<Modal bind:open={editOpen} title={editing.id === null ? t('subs.add') : t('subs.edit')} wide>
  <div class="space-y-4">
    <div>
      <label class="label" for="sn">{t('student.name')}</label>
      <input id="sn" class="input" bind:value={editing.name} maxlength="100" />
    </div>
    <RankingEditor projects={activeProjects} bind:ranking={editing.ranking} min={1} max={activeProjects.length} showDetails={false} />
    <div>
      <label class="label" for="sc">{t('student.comment')}</label>
      <textarea id="sc" class="input" rows="2" bind:value={editing.comment} maxlength="2000"></textarea>
    </div>
    {#if error}<p class="alert-error">{error}</p>{/if}
  </div>
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (editOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-primary" disabled={busy || !editing.name.trim() || editing.ranking.length === 0} onclick={save}>{t('common.save')}</button>
  {/snippet}
</Modal>
