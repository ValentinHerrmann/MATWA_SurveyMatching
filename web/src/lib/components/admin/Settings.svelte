<script lang="ts">
  import { goto } from '$app/navigation';
  import { DAY_MS, epochToZonedLocal, zonedLocalToEpoch, type AdminSurveyDto, type ResultsMode } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { downloadText, timezones } from '$lib/format';
  import { t, tError } from '$lib/i18n/index.svelte';
  import CopyField from '../CopyField.svelte';
  import Markdown from '../Markdown.svelte';
  import Modal from '../Modal.svelte';

  let { survey, reload }: { survey: AdminSurveyDto; reload: () => Promise<void> } = $props();

  function randomCode(len = 8): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint8Array(len));
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  }

  // Local editable copy, initialised from the loaded survey (re-initialised by "reset").
  const init = () => ({
    title: survey.title,
    descriptionMd: survey.descriptionMd,
    minRank: survey.minRank,
    maxRank: survey.maxRank,
    commentEnabled: survey.commentEnabled,
    timezone: survey.timezone,
    deadline: survey.closesAt ? epochToZonedLocal(survey.closesAt, survey.timezone) : '',
    expiryDate: epochToZonedLocal(survey.expiresAt, survey.timezone).slice(0, 10),
    accessCode: survey.accessCode,
    resultsMode: survey.resultsMode as ResultsMode,
    resultsCode: survey.resultsCode ?? randomCode(),
  });
  let f = $state(init());
  let preview = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let saved = $state(false);
  let rotated = $state<{ adminToken: string; pin: string } | null>(null);
  let deleteOpen = $state(false);
  let confirmSlug = $state('');

  const tzList = timezones();
  const maxExpiry = $derived(epochToZonedLocal(Date.now() + 365 * DAY_MS, f.timezone).slice(0, 10));
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  async function save(e: SubmitEvent) {
    e.preventDefault();
    error = null;
    saved = false;
    let closesAt: number | null;
    let expiresAt: number;
    try {
      closesAt = f.deadline ? zonedLocalToEpoch(f.deadline, f.timezone) : null;
      expiresAt = Math.min(zonedLocalToEpoch(`${f.expiryDate}T23:59`, f.timezone), Date.now() + 365 * DAY_MS);
    } catch {
      error = t('create.badDate');
      return;
    }
    busy = true;
    try {
      await api.patch(`/api/admin/${survey.slug}`, {
        rev: survey.rev,
        title: f.title,
        descriptionMd: f.descriptionMd,
        minRank: f.minRank,
        maxRank: f.maxRank,
        commentEnabled: f.commentEnabled,
        closesAt,
        expiresAt,
        timezone: f.timezone,
        accessCode: f.accessCode.trim(),
        resultsMode: f.resultsMode,
        resultsCode: f.resultsMode === 'code' ? f.resultsCode.trim() : null,
      });
      await reload();
      f = init();
      saved = true;
    } catch (err) {
      const ae = err as ApiError;
      error = tError(ae.code);
      if (ae.code === 'VALIDATION' && Array.isArray(ae.details)) {
        error += ` (${(ae.details as { path: (string | number)[] }[]).map((d) => d.path.join('.')).join(', ')})`;
      }
    } finally {
      busy = false;
    }
  }

  async function reset() {
    await reload();
    f = init();
    error = null;
  }

  async function rotate() {
    if (!confirm(t('settings.rotateConfirm'))) return;
    try {
      rotated = await api.post(`/api/admin/${survey.slug}/credentials/rotate`);
    } catch (e) {
      error = tError((e as ApiError).code);
    }
  }
  const rotatedLink = $derived(rotated ? `${origin}/a/${survey.slug}#t=${rotated.adminToken}` : '');

  async function del() {
    try {
      await api.del(`/api/admin/${survey.slug}`, { confirmSlug: confirmSlug.trim() });
      deleteOpen = false;
      await goto('/');
    } catch (e) {
      error = tError((e as ApiError).code);
      deleteOpen = false;
    }
  }
</script>

<div class="space-y-6">
  <form class="space-y-6" onsubmit={save}>
    <section class="card space-y-4">
      <h2 class="font-semibold">{t('create.basics')}</h2>
      <div>
        <label class="label" for="s-title">{t('field.title')}</label>
        <input id="s-title" class="input" bind:value={f.title} required maxlength="200" />
      </div>
      <div>
        <div class="flex items-center justify-between">
          <label class="label" for="s-desc">{t('field.description')}</label>
          <button type="button" class="btn-ghost btn-sm" onclick={() => (preview = !preview)}>{preview ? t('common.edit') : t('common.preview')}</button>
        </div>
        {#if preview}
          <div class="input min-h-32"><Markdown source={f.descriptionMd || '—'} /></div>
        {:else}
          <textarea id="s-desc" class="input min-h-40 font-mono" bind:value={f.descriptionMd} maxlength="20000"></textarea>
          <p class="hint">{t('field.markdownHint')}</p>
        {/if}
      </div>
    </section>

    <section class="card space-y-4">
      <h2 class="font-semibold">{t('create.rules')}</h2>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label class="label" for="s-min">{t('field.minRank')}</label>
          <input id="s-min" type="number" class="input" min="1" max="200" bind:value={f.minRank} />
        </div>
        <div>
          <label class="label" for="s-max">{t('field.maxRank')}</label>
          <input id="s-max" type="number" class="input" min="1" max="200" bind:value={f.maxRank} />
        </div>
      </div>
      <p class="hint">{t('settings.rankChangeHint')}</p>
      <label class="flex items-center gap-2 text-sm"><input type="checkbox" class="h-4 w-4" bind:checked={f.commentEnabled} /> {t('field.commentEnabled')}</label>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label class="label" for="s-deadline">{t('field.deadline')}</label>
          <div class="flex gap-2">
            <input id="s-deadline" type="datetime-local" class="input" bind:value={f.deadline} />
            {#if f.deadline}<button type="button" class="btn-ghost btn-sm" onclick={() => (f.deadline = '')} aria-label={t('common.remove')}>✕</button>{/if}
          </div>
          <p class="hint">{t('field.deadlineHint')}</p>
        </div>
        <div>
          <label class="label" for="s-tz">{t('field.timezone')}</label>
          <select id="s-tz" class="input" bind:value={f.timezone}>
            {#each tzList as z (z)}<option value={z}>{z}</option>{/each}
          </select>
        </div>
        <div>
          <label class="label" for="s-exp">{t('field.expiry')}</label>
          <input id="s-exp" type="date" class="input" bind:value={f.expiryDate} max={maxExpiry} required />
          <p class="hint">{t('field.expiryHint')}</p>
        </div>
      </div>
    </section>

    <section class="card space-y-4">
      <h2 class="font-semibold">{t('create.access')}</h2>
      <div>
        <label class="label" for="s-code">{t('field.accessCode')}</label>
        <div class="flex gap-2">
          <input id="s-code" class="input font-mono" bind:value={f.accessCode} minlength="6" maxlength="64" />
          <button type="button" class="btn-secondary" onclick={() => (f.accessCode = randomCode())}>{t('common.generate')}</button>
        </div>
        <p class="hint">{t('settings.codeChangeHint')}</p>
      </div>
      <fieldset>
        <legend class="label">{t('field.resultsMode')}</legend>
        <div class="grid gap-2 sm:grid-cols-3">
          {#each ['code', 'public', 'private'] as const as m (m)}
            <label class="flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm {f.resultsMode === m ? 'border-brand-500 bg-brand-50 dark:bg-brand-950/40' : 'border-slate-200 dark:border-slate-800'}">
              <input type="radio" name="s-rm" value={m} bind:group={f.resultsMode} class="mt-0.5" />
              <span><span class="font-medium">{t(`resultsMode.${m}`)}</span><br /><span class="text-xs text-slate-500">{t(`resultsMode.${m}.hint`)}</span></span>
            </label>
          {/each}
        </div>
      </fieldset>
      {#if f.resultsMode === 'code'}
        <div>
          <label class="label" for="s-rcode">{t('field.resultsCode')}</label>
          <div class="flex gap-2">
            <input id="s-rcode" class="input font-mono" bind:value={f.resultsCode} minlength="6" maxlength="64" />
            <button type="button" class="btn-secondary" onclick={() => (f.resultsCode = randomCode())}>{t('common.generate')}</button>
          </div>
        </div>
      {/if}
    </section>

    <div class="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200 bg-white/90 p-3 shadow-sm backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
      {#if error}<p class="alert-error mr-auto" role="alert">{error}</p>{/if}
      {#if saved}<p class="mr-auto text-sm text-emerald-600" role="status">✓ {t('settings.saved')}</p>{/if}
      <button type="button" class="btn-ghost" onclick={reset}>{t('settings.reset')}</button>
      <button class="btn-primary" disabled={busy || !f.title.trim()}>{busy ? t('common.saving') : t('common.save')}</button>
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
