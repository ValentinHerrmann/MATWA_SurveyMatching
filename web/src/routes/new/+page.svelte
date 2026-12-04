<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import type { PublicConfigDto } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { downloadText } from '$lib/format';
  import { t, tError } from '$lib/i18n/index.svelte';
  import { newSurveyForm, surveyPayload } from '$lib/surveyForm';
  import CopyField from '$components/CopyField.svelte';
  import SurveyFields from '$components/SurveyFields.svelte';

  let config = $state<PublicConfigDto | null>(null);
  let creationKey = $state('');
  let f = $state(newSurveyForm());
  let projects = $state<{ title: string; descriptionMd: string; capacity: number }[]>([{ title: '', descriptionMd: '', capacity: 1 }]);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let fieldErrors = $state<string[]>([]);
  let turnstileEl: HTMLDivElement | undefined = $state();
  let turnstileToken = $state('');
  let turnstileId: string | undefined;
  let created = $state<{ slug: string; adminToken: string; pin: string } | null>(null);
  let saved = $state(false);

  onMount(async () => {
    config = await api.get<PublicConfigDto>('/api/config');
    if (config.turnstileSiteKey) loadTurnstile(config.turnstileSiteKey);
  });

  function loadTurnstile(sitekey: string) {
    const render = () => {
      if (!turnstileEl || !window.turnstile) return;
      turnstileId = window.turnstile.render(turnstileEl, {
        sitekey,
        action: 'create',
        callback: (tok: string) => (turnstileToken = tok),
        'expired-callback': () => (turnstileToken = ''),
      });
    };
    if (window.turnstile) return render();
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }

  const projectCount = $derived(projects.filter((p) => p.title.trim()).length);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = null;
    fieldErrors = [];
    let payload: ReturnType<typeof surveyPayload>;
    try {
      payload = surveyPayload(f);
    } catch {
      error = t('create.badDate');
      return;
    }
    busy = true;
    try {
      created = await api.post('/api/surveys', { creationKey, turnstileToken, ...payload, projects: projects.filter((p) => p.title.trim()) });
      await tick();
      window.scrollTo({ top: 0 });
    } catch (err) {
      const ae = err as ApiError;
      error = tError(ae.code);
      if (ae.code === 'VALIDATION' && Array.isArray(ae.details)) {
        fieldErrors = (ae.details as { path: (string | number)[] }[]).map((d) => d.path.join('.'));
      }
      if (turnstileId && window.turnstile) {
        window.turnstile.reset(turnstileId);
        turnstileToken = '';
      }
    } finally {
      busy = false;
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const adminLink = $derived(created ? `${origin}/a/${created.slug}#t=${created.adminToken}` : '');
  const studentLink = $derived(created ? `${origin}/s/${created.slug}` : '');
  const resultsLink = $derived(created ? `${origin}/r/${created.slug}` : '');

  function downloadCredentials() {
    if (!created) return;
    downloadText(
      `survey-${created.slug}.txt`,
      [
        `${t('create.doneTitle')} – ${f.title}`,
        '',
        `${t('create.adminLink')}: ${adminLink}`,
        `${t('create.pin')}: ${created.pin}`,
        '',
        `${t('create.studentLink')}: ${studentLink}`,
        `${t('field.accessCode')}: ${f.accessCode}`,
        '',
        `${t('create.resultsLink')}: ${resultsLink}`,
        f.resultsMode === 'code' ? `${t('field.resultsCode')}: ${f.resultsCode}` : '',
      ].join('\n'),
    );
    saved = true;
  }
  const has = (f: string) => fieldErrors.some((p) => p === f || p.startsWith(f + '.'));
</script>

<svelte:head><title>{t('create.title')} · {t('app.name')}</title></svelte:head>

{#if created}
  <div class="space-y-6">
    <div class="alert-success">
      <h1 class="text-lg font-semibold">{t('create.doneTitle')}</h1>
      <p class="mt-1">{t('create.doneText')}</p>
    </div>
    <div class="grid items-start gap-6 lg:grid-cols-2">
    <div class="card space-y-4">
      <h2 class="font-semibold">{t('create.forYou')}</h2>
      <CopyField label={t('create.adminLink')} value={adminLink} secret hint={t('create.adminLinkHint')} />
      <CopyField label={t('create.pin')} value={created.pin} secret />
      <p class="alert-warn">{t('create.saveWarning')}</p>
      <button class="btn-secondary" onclick={downloadCredentials}>{t('create.downloadTxt')}</button>
    </div>
    <div class="card space-y-4">
      <h2 class="font-semibold">{t('create.forStudents')}</h2>
      <CopyField label={t('create.studentLink')} value={studentLink} />
      <CopyField label={t('field.accessCode')} value={f.accessCode} />
      <CopyField label={t('create.resultsLink')} value={resultsLink} />
      {#if f.resultsMode === 'code'}<CopyField label={t('field.resultsCode')} value={f.resultsCode} />{/if}
    </div>
    </div>
    <label class="flex items-center gap-2 text-sm">
      <input type="checkbox" bind:checked={saved} class="h-4 w-4" />
      {t('create.confirmSaved')}
    </label>
    <button class="btn-primary px-6 py-2.5" disabled={!saved} onclick={() => goto(`/a/${created!.slug}`)}>{t('create.toDashboard')}</button>
  </div>
{:else}
  <form class="space-y-6" onsubmit={submit} novalidate>
    <div>
      <h1 class="text-2xl font-semibold text-neutral-900 dark:text-white">{t('create.title')}</h1>
      <p class="mt-1 text-neutral-600 dark:text-neutral-400">{t('create.subtitle')}</p>
    </div>

    <div class="grid items-start gap-6 lg:grid-cols-2">
    <SurveyFields bind:f mode="create" {projectCount} invalid={has}>
      {#snippet afterBasics()}
      <div class="card space-y-4">
        <div class="flex items-center justify-between">
          <h2 class="font-semibold">{t('create.projects')}</h2>
          <span class="text-xs text-neutral-500">{t('create.projectsLater')}</span>
        </div>
        {#each projects as p, i (i)}
          <div class="rounded border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-800 dark:bg-neutral-950">
            <div class="flex flex-wrap gap-2">
              <input class="input min-w-48 flex-1" placeholder={t('field.projectTitle')} bind:value={p.title} maxlength="200" aria-label={t('field.projectTitle')} />
              <label class="flex items-center gap-2 text-sm">
                {t('field.capacity')}
                <input type="number" class="input w-20" min="1" max="1000" bind:value={p.capacity} />
              </label>
              <button type="button" class="btn-ghost text-red-600 dark:text-red-400" onclick={() => projects.splice(i, 1)} aria-label={t('common.remove')}>✕</button>
            </div>
            <textarea class="input mt-2 font-mono" rows="2" placeholder={t('field.projectDescription')} bind:value={p.descriptionMd} maxlength="20000"></textarea>
          </div>
        {/each}
        <button type="button" class="btn-secondary" onclick={() => projects.push({ title: '', descriptionMd: '', capacity: 1 })}>+ {t('create.addProject')}</button>
      </div>
      {/snippet}
    </SurveyFields>
    </div>

    <div class="card space-y-4">
      {#if config?.creationKeyRequired}
        <div>
          <label class="label" for="ck">{t('field.creationKey')}</label>
          <input id="ck" type="password" class="input" bind:value={creationKey} autocomplete="off" />
          <p class="hint">{t('field.creationKeyHint')}</p>
        </div>
      {/if}
      {#if config?.turnstileSiteKey}<div bind:this={turnstileEl}></div>{/if}
      {#if error}<p class="alert-error" role="alert">{error}{#if fieldErrors.length} ({fieldErrors.join(', ')}){/if}</p>{/if}
      <button class="btn-primary px-6 py-2.5" disabled={busy || !f.title.trim() || (!!config?.turnstileSiteKey && !turnstileToken)}>
        {busy ? t('common.saving') : t('create.submit')}
      </button>
    </div>
  </form>
{/if}
