<script lang="ts">
  import type { AdminSurveyDto } from '@matwa/shared';
  import { Action } from '$lib/action.svelte';
  import { api } from '$lib/api';
  import { t } from '$lib/i18n/index.svelte';
  import { resultsLink, studentLink } from '$lib/links';
  import CopyField from '../CopyField.svelte';

  let { survey, reload }: { survey: AdminSurveyDto; reload: () => Promise<void> } = $props();
  const origin = window.location.origin;
  const sLink = $derived(studentLink(origin, survey.slug, survey.studentLinkKey));
  const rLink = $derived(resultsLink(origin, survey.slug, survey.resultsLinkKey));
  const act = new Action();
  const rotateLink = (target: 'student' | 'results') => {
    if (!confirm(t('overview.rotateConfirm'))) return;
    act.run(async () => {
      await api.post(`/api/admin/${survey.slug}/links/rotate`, { target });
      await reload();
    });
  };
</script>

<div class="space-y-4">
  <p class="hint !mt-0">{t('overview.linksHint')}</p>
  {#if survey.legacyLinks.student || survey.legacyLinks.results}<p class="alert-warn">{t('overview.legacyLinks')}</p>{/if}
  {#if survey.keysFromUpgrade}<p class="alert-warn">{t('overview.keysFromUpgrade')}</p>{/if}
  <div class="grid gap-4 md:grid-cols-2">
    <CopyField label={t('create.studentLink')} value={sLink} />
    <CopyField label={t('field.accessCode')} value={survey.accessCode} />
    <CopyField label={t('create.resultsLink')} value={rLink} hint={t(`resultsMode.${survey.resultsMode}.hint`)} />
    {#if survey.resultsMode === 'code' && survey.resultsCode}<CopyField label={t('field.resultsCode')} value={survey.resultsCode} />{/if}
  </div>
  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
  <div class="flex flex-wrap gap-2">
    <a class="btn-ghost btn-sm" href={sLink} target="_blank" rel="noopener">{t('overview.preview')} ↗</a>
    <button class="btn-ghost btn-sm" disabled={act.busy} onclick={() => rotateLink('student')}>{t('overview.rotateStudent')}</button>
    <button class="btn-ghost btn-sm" disabled={act.busy} onclick={() => rotateLink('results')}>{t('overview.rotateResults')}</button>
  </div>
</div>
