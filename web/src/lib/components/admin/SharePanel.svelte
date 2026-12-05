<script lang="ts">
  import type { AdminSurveyDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api } from '$lib/api';
  import { copyText } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { resultsLink, studentLink } from '$lib/links';
  import CopyField from '../CopyField.svelte';

  /** The links for students: `survey` = where they answer, `results` = where they see the allocation. */
  let { survey, reload, which = 'survey' }: { survey: AdminSurveyDto; reload: () => Promise<void>; which?: 'survey' | 'results' } = $props();
  const origin = window.location.origin;
  const sLink = $derived(studentLink(origin, survey.slug, survey.studentLinkKey));
  const rLink = $derived(resultsLink(origin, survey.slug, survey.resultsLinkKey));
  const act = new Action();
  let copied = $state(false);
  const rotateLink = (target: 'student' | 'results') => {
    if (!confirm(t('overview.rotateConfirm'))) return;
    act.run(async () => {
      await api.post(`/api/admin/${survey.slug}/links/rotate`, { target });
      await reload();
    });
  };

  /** Ready-to-paste text for an e-mail, a learning platform or the class chat. */
  const invitation = $derived(
    which === 'survey'
      ? t('share.invitation', { title: survey.title, link: sLink, code: survey.accessCode })
      : t('share.resultsInvitation', { title: survey.title, link: rLink }) +
          (survey.resultsMode === 'code' && survey.resultsCode ? '\n' + t('share.resultsCodeLine', { code: survey.resultsCode }) : ''),
  );
  async function copyInvitation() {
    copied = await copyText(invitation);
    setTimeout(() => (copied = false), 1500);
  }
</script>

<div class="space-y-4">
  {#if survey.legacyLinks.student || survey.legacyLinks.results}<p class="alert-warn">{t('overview.legacyLinks')}</p>{/if}
  {#if survey.keysFromUpgrade}<p class="alert-warn">{t('overview.keysFromUpgrade')}</p>{/if}
  <div class="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    {#if which === 'survey'}
      <CopyField label={t('create.studentLink')} value={sLink} />
      <CopyField label={t('field.accessCode')} value={survey.accessCode} />
    {:else}
      <CopyField label={t('create.resultsLink')} value={rLink} hint={t(`resultsMode.${survey.resultsMode}.hint`)} />
      {#if survey.resultsMode === 'code' && survey.resultsCode}<CopyField label={t('field.resultsCode')} value={survey.resultsCode} />{/if}
    {/if}
  </div>
  <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
    <button class="btn-secondary" onclick={copyInvitation}>{copied ? t('common.copied') : t('share.copyInvitation')}</button>
    <a class="link" href={which === 'survey' ? sLink : rLink} target="_blank" rel="noopener">{which === 'survey' ? t('collect.preview') : t('overview.viewResults')} ↗</a>
  </div>
  <p class="hint">{t('overview.linksHint')}</p>
  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
  <details class="text-sm">
    <summary class="cursor-pointer text-neutral-600 dark:text-neutral-400">{t('share.leaked')}</summary>
    <p class="mt-2 text-neutral-600 dark:text-neutral-400">{t('share.leakedHint')}</p>
    <button class="btn-secondary btn-sm mt-2" disabled={act.busy || survey.demo} onclick={() => rotateLink(which === 'survey' ? 'student' : 'results')}>
      {which === 'survey' ? t('overview.rotateStudent') : t('overview.rotateResults')}
    </button>
  </details>
</div>
