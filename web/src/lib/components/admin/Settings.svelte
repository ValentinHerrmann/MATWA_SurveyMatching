<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import type { AdminSurveyDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api, ApiError } from '$lib/api';
  import { ImageSession } from '$lib/imageSession';
  import { downloadText } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { surveyFormFrom, surveyPayload } from '$lib/surveyForm';
  import { adminLink } from '$lib/links';
  import CopyField from '../CopyField.svelte';
  import Modal from '../Modal.svelte';
  import SurveyFields from '../SurveyFields.svelte';

  let { survey, reload }: { survey: AdminSurveyDto; reload: () => Promise<void> } = $props();

  // Local editable copy of the loaded survey; re-initialised after saving or resetting.
  let f = $state(untrack(() => surveyFormFrom(survey)));
  // The revision the form was loaded from: the admin page reloads in the background, so `survey.rev` may be newer.
  let baseRev = untrack(() => survey.rev);
  // Images still uploading into the description: saving now would store their placeholders.
  let uploading = $state(false);
  // Pasted images are uploaded right away; those the saved description does not use are deleted again.
  const images = new ImageSession(untrack(() => survey.slug));
  const dropUnused = async (keep: string) => {
    if (await images.drop(keep)) await reload();
  };
  onDestroy(() => void dropUnused(survey.descriptionMd));
  let saved = $state(false);
  let rotated = $state<{ adminToken: string; pin: string } | null>(null);
  let rekeyed = $state(false);
  let deleteOpen = $state(false);
  let confirmSlug = $state('');
  const act = new Action();
  const rotatedLink = $derived(rotated ? adminLink(window.location.origin, survey.slug, rotated.adminToken) : '');
  const rotatedLinkWithPin = $derived(rotated ? adminLink(window.location.origin, survey.slug, rotated.adminToken, rotated.pin) : '');

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (uploading) return;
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
        await api.patch(`/api/admin/${survey.slug}`, { rev: baseRev, ...payload });
        await reload();
        f = surveyFormFrom(survey);
        baseRev = survey.rev;
        await dropUnused(survey.descriptionMd);
      },
      (e) =>
        e instanceof ApiError && e.code === 'VALIDATION' && Array.isArray(e.details)
          ? `${t('error.VALIDATION')} (${(e.details as { path: (string | number)[] }[]).map((d) => d.path.join('.')).join(', ')})`
          : null,
    );
  }

  async function reset() {
    await reload();
    await dropUnused(survey.descriptionMd);
    f = surveyFormFrom(survey);
    baseRev = survey.rev;
    act.error = null;
  }

  async function rotate() {
    if (!confirm(t('settings.rotateConfirm'))) return;
    await act.run(async () => (rotated = await api.post(`/api/admin/${survey.slug}/credentials/rotate`)));
  }

  async function rekey() {
    if (!confirm(t('settings.rekeyConfirm'))) return;
    await act.run(async () => {
      rotated = await api.post(`/api/admin/${survey.slug}/rekey`);
      rekeyed = true;
      await reload();
    });
  }

  async function del() {
    deleteOpen = false;
    if (await act.run(() => api.del(`/api/admin/${survey.slug}`, { confirmSlug: confirmSlug.trim() }))) await goto('/');
  }
</script>

<div class="max-w-3xl space-y-10">
  {#if survey.demo}<p class="alert-info">{t('demo.settingsReadonly')}</p>{/if}
  <form class="space-y-10" onsubmit={save}>
    <!-- The demo survey shows its settings, but they cannot be changed. -->
    <fieldset class="contents" disabled={survey.demo}>
      <SurveyFields bind:f mode="edit" bind:busy={uploading} upload={images.upload} />
    </fieldset>
    {#if !survey.demo}
    <div class="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-2 rounded-md border border-neutral-300 bg-white p-3 shadow-md dark:border-neutral-700 dark:bg-neutral-900">
      {#if act.error}<p class="alert-error mr-auto" role="alert">{act.error}</p>{/if}
      {#if saved}<p class="mr-auto text-sm text-emerald-700 dark:text-emerald-400" role="status">{t('settings.saved')}</p>{/if}
      <button type="button" class="btn-ghost" onclick={reset}>{t('settings.reset')}</button>
      <button class="btn-primary" disabled={act.busy || uploading || !f.title.trim()}>{act.busy ? t('common.saving') : t('common.save')}</button>
    </div>
    {/if}
  </form>

  <section class="space-y-3">
    <div class="section-head"><h2 class="section-title">{t('settings.credentials')}</h2></div>
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('settings.rotateHint')}</p>
    {#if rotated}
      <CopyField label={t('create.adminLink')} value={rotatedLink} secret />
      <CopyField label={t('create.pin')} value={rotated.pin} secret />
      <CopyField label={t('create.adminLinkWithPin')} value={rotatedLinkWithPin} secret hint={t('create.adminLinkWithPinHint')} />
      <p class="alert-warn">{t('create.saveWarning')}</p>
      {#if rekeyed}<p class="alert-warn">{t('settings.rekeyDone')}</p>{/if}
      <button
        class="btn-secondary"
        onclick={() =>
          downloadText(`survey-${survey.slug}-admin.txt`, `${survey.title}\n\n${t('create.adminLink')}: ${rotatedLink}\n${t('create.pin')}: ${rotated!.pin}\n${t('create.adminLinkWithPin')}: ${rotatedLinkWithPin}\n`)}
        >{t('create.downloadTxt')}</button
      >
    {:else}
      <button class="btn-secondary" disabled={act.busy || survey.demo} onclick={rotate}>{t('settings.rotate')}</button>
      <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('settings.rekeyHint')}</p>
      {#if survey.keysFromUpgrade}<p class="alert-warn">{t('overview.keysFromUpgrade')}</p>{/if}
      <button class="btn-secondary" disabled={act.busy || survey.demo} onclick={rekey}>{act.busy ? t('common.saving') : t('settings.rekey')}</button>
    {/if}
  </section>

  <section class="space-y-3">
    <div class="section-head !border-red-300 dark:!border-red-900"><h2 class="section-title !text-red-700 dark:!text-red-400">{t('settings.danger')}</h2></div>
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('settings.deleteHint')}</p>
    <button class="btn-danger" disabled={survey.demo} onclick={() => { confirmSlug = ''; deleteOpen = true; }}>{t('settings.delete')}</button>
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
