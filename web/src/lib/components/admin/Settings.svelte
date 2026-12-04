<script lang="ts">
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import type { AdminSurveyDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api, ApiError } from '$lib/api';
  import { downloadText } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { surveyFormFrom, surveyPayload } from '$lib/surveyForm';
  import CopyField from '../CopyField.svelte';
  import Modal from '../Modal.svelte';
  import SurveyFields from '../SurveyFields.svelte';

  let { survey, reload }: { survey: AdminSurveyDto; reload: () => Promise<void> } = $props();

  // Local editable copy of the loaded survey; re-initialised after saving or resetting.
  let f = $state(untrack(() => surveyFormFrom(survey)));
  let saved = $state(false);
  let rotated = $state<{ adminToken: string; pin: string } | null>(null);
  let deleteOpen = $state(false);
  let confirmSlug = $state('');
  const act = new Action();
  const rotatedLink = $derived(rotated ? `${window.location.origin}/a/${survey.slug}#t=${rotated.adminToken}` : '');

  async function save(e: SubmitEvent) {
    e.preventDefault();
    saved = false;
    let payload: ReturnType<typeof surveyPayload>;
    try {
      payload = surveyPayload(f);
    } catch {
      act.error = t('create.badDate');
      return;
    }
    saved = await act.run(
      async () => {
        await api.patch(`/api/admin/${survey.slug}`, { rev: survey.rev, ...payload });
        await reload();
        f = surveyFormFrom(survey);
      },
      (e) =>
        e instanceof ApiError && e.code === 'VALIDATION' && Array.isArray(e.details)
          ? `${t('error.VALIDATION')} (${(e.details as { path: (string | number)[] }[]).map((d) => d.path.join('.')).join(', ')})`
          : null,
    );
  }

  async function reset() {
    await reload();
    f = surveyFormFrom(survey);
    act.error = null;
  }

  async function rotate() {
    if (!confirm(t('settings.rotateConfirm'))) return;
    await act.run(async () => (rotated = await api.post(`/api/admin/${survey.slug}/credentials/rotate`)));
  }

  async function del() {
    deleteOpen = false;
    if (await act.run(() => api.del(`/api/admin/${survey.slug}`, { confirmSlug: confirmSlug.trim() }))) await goto('/');
  }
</script>

<div class="space-y-6">
  <form class="space-y-6" onsubmit={save}>
    <SurveyFields bind:f mode="edit" />
    <div class="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200 bg-white/90 p-3 shadow-sm backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
      {#if act.error}<p class="alert-error mr-auto" role="alert">{act.error}</p>{/if}
      {#if saved}<p class="mr-auto text-sm text-emerald-600" role="status">✓ {t('settings.saved')}</p>{/if}
      <button type="button" class="btn-ghost" onclick={reset}>{t('settings.reset')}</button>
      <button class="btn-primary" disabled={act.busy || !f.title.trim()}>{act.busy ? t('common.saving') : t('common.save')}</button>
    </div>
  </form>

  <section class="card space-y-3">
    <h2 class="font-semibold">{t('settings.credentials')}</h2>
    <p class="text-sm text-slate-600 dark:text-slate-400">{t('settings.rotateHint')}</p>
    {#if rotated}
      <CopyField label={t('create.adminLink')} value={rotatedLink} secret />
      <CopyField label={t('create.pin')} value={rotated.pin} secret />
      <p class="alert-warn">{t('create.saveWarning')}</p>
      <button
        class="btn-secondary"
        onclick={() =>
          downloadText(`survey-${survey.slug}-admin.txt`, `${survey.title}\n\n${t('create.adminLink')}: ${rotatedLink}\n${t('create.pin')}: ${rotated!.pin}\n`)}
        >⬇ {t('create.downloadTxt')}</button
      >
    {:else}
      <button class="btn-secondary" onclick={rotate}>{t('settings.rotate')}</button>
    {/if}
  </section>

  <section class="card space-y-3 border-rose-200 dark:border-rose-900">
    <h2 class="font-semibold text-rose-700 dark:text-rose-400">{t('settings.danger')}</h2>
    <p class="text-sm text-slate-600 dark:text-slate-400">{t('settings.deleteHint')}</p>
    <button class="btn-danger" onclick={() => { confirmSlug = ''; deleteOpen = true; }}>{t('settings.delete')}</button>
  </section>
</div>

<Modal bind:open={deleteOpen} title={t('settings.delete')}>
  <p class="text-sm">{t('settings.deleteConfirm', { slug: survey.slug })}</p>
  <input class="input mt-3 font-mono" bind:value={confirmSlug} aria-label={t('settings.delete')} autocomplete="off" />
  {#snippet footer()}
    <button class="btn-secondary" onclick={() => (deleteOpen = false)}>{t('common.cancel')}</button>
    <button class="btn-danger" disabled={confirmSlug.trim() !== survey.slug} onclick={del}>{t('common.delete')}</button>
  {/snippet}
</Modal>
