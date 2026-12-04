<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { DAY_MS, epochToZonedLocal, zonedLocalToEpoch, type PublicConfigDto, type ResultsMode } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { downloadText, localTz, timezones } from '$lib/format';
  import { t, tError } from '$lib/i18n/index.svelte';
  import CopyField from '$components/CopyField.svelte';
  import Markdown from '$components/Markdown.svelte';

  function randomCode(len = 8): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint8Array(len));
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  }

  let config = $state<PublicConfigDto | null>(null);
  let creationKey = $state('');
  let title = $state('');
  let descriptionMd = $state('');
  let preview = $state(false);
  let projects = $state<{ title: string; descriptionMd: string; capacity: number }[]>([{ title: '', descriptionMd: '', capacity: 1 }]);
  let minRank = $state(1);
  let maxRank = $state(3);
  let commentEnabled = $state(true);
  let timezone = $state(localTz());
  let deadline = $state('');
  let expiryDate = $state('');
  let accessCode = $state(randomCode());
  let resultsMode = $state<ResultsMode>('code');
  let resultsCode = $state(randomCode());
  let busy = $state(false);
  let error = $state<string | null>(null);
  let fieldErrors = $state<string[]>([]);
  let turnstileEl: HTMLDivElement | undefined = $state();
  let turnstileToken = $state('');
  let turnstileId: string | undefined;
  let created = $state<{ slug: string; adminToken: string; pin: string } | null>(null);
  let saved = $state(false);

  const tzList = timezones();

  onMount(async () => {
    config = await api.get<PublicConfigDto>('/api/config');
    const exp = Date.now() + 180 * DAY_MS;
    expiryDate = epochToZonedLocal(exp, timezone).slice(0, 10);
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
  const maxExpiry = $derived(epochToZonedLocal(Date.now() + 365 * DAY_MS, timezone).slice(0, 10));

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = null;
    fieldErrors = [];
    let closesAt: number | null = null;
    let expiresAt: number;
    try {
      closesAt = deadline ? zonedLocalToEpoch(deadline, timezone) : null;
      expiresAt = Math.min(zonedLocalToEpoch(`${expiryDate}T23:59`, timezone), Date.now() + 365 * DAY_MS);
    } catch {
      error = t('create.badDate');
      return;
    }
    busy = true;
    try {
      created = await api.post('/api/surveys', {
        creationKey,
        turnstileToken,
        title,
        descriptionMd,
        projects: projects.filter((p) => p.title.trim()),
        minRank,
        maxRank,
        commentEnabled,
        closesAt,
        expiresAt,
        timezone,
        accessCode,
        resultsMode,
        resultsCode: resultsMode === 'code' ? resultsCode : null,
      });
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
        `${t('create.doneTitle')} – ${title}`,
        '',
        `${t('create.adminLink')}: ${adminLink}`,
        `${t('create.pin')}: ${created.pin}`,
        '',
        `${t('create.studentLink')}: ${studentLink}`,
        `${t('field.accessCode')}: ${accessCode}`,
        '',
        `${t('create.resultsLink')}: ${resultsLink}`,
        resultsMode === 'code' ? `${t('field.resultsCode')}: ${resultsCode}` : '',
      ].join('\n'),
    );
    saved = true;
  }
  const has = (f: string) => fieldErrors.some((p) => p === f || p.startsWith(f + '.'));
</script>

<svelte:head><title>{t('create.title')} · {t('app.name')}</title></svelte:head>

{#if created}
  <div class="mx-auto max-w-2xl space-y-6">
    <div class="alert-success">
      <h1 class="text-lg font-semibold">{t('create.doneTitle')}</h1>
      <p class="mt-1">{t('create.doneText')}</p>
    </div>
    <div class="card space-y-4">
      <h2 class="font-semibold">{t('create.forYou')}</h2>
      <CopyField label={t('create.adminLink')} value={adminLink} secret hint={t('create.adminLinkHint')} />
      <CopyField label={t('create.pin')} value={created.pin} secret />
      <p class="alert-warn">{t('create.saveWarning')}</p>
      <button class="btn-secondary" onclick={downloadCredentials}>⬇ {t('create.downloadTxt')}</button>
    </div>
    <div class="card space-y-4">
      <h2 class="font-semibold">{t('create.forStudents')}</h2>
      <CopyField label={t('create.studentLink')} value={studentLink} />
      <CopyField label={t('field.accessCode')} value={accessCode} />
      <CopyField label={t('create.resultsLink')} value={resultsLink} />
      {#if resultsMode === 'code'}<CopyField label={t('field.resultsCode')} value={resultsCode} />{/if}
    </div>
    <label class="flex items-center gap-2 text-sm">
      <input type="checkbox" bind:checked={saved} class="h-4 w-4" />
      {t('create.confirmSaved')}
    </label>
    <button class="btn-primary w-full py-3" disabled={!saved} onclick={() => goto(`/a/${created!.slug}`)}>{t('create.toDashboard')}</button>
  </div>
{:else}
  <form class="mx-auto max-w-3xl space-y-6" onsubmit={submit} novalidate>
    <div>
      <h1 class="text-2xl font-bold text-slate-900 dark:text-white">{t('create.title')}</h1>
      <p class="mt-1 text-slate-600 dark:text-slate-400">{t('create.subtitle')}</p>
    </div>

    <div class="card space-y-4">
      <h2 class="font-semibold">{t('create.basics')}</h2>
      <div>
        <label class="label" for="title">{t('field.title')}</label>
        <input id="title" class="input" bind:value={title} required maxlength="200" aria-invalid={has('title')} />
      </div>
      <div>
        <div class="flex items-center justify-between">
          <label class="label" for="desc">{t('field.description')}</label>
          <button type="button" class="btn-ghost btn-sm" onclick={() => (preview = !preview)}>{preview ? t('common.edit') : t('common.preview')}</button>
        </div>
        {#if preview}
          <div class="input min-h-32"><Markdown source={descriptionMd || '—'} /></div>
        {:else}
          <textarea id="desc" class="input min-h-32 font-mono" bind:value={descriptionMd} maxlength="20000"></textarea>
          <p class="hint">{t('field.markdownHint')}</p>
        {/if}
      </div>
    </div>

    <div class="card space-y-4">
      <div class="flex items-center justify-between">
        <h2 class="font-semibold">{t('create.projects')}</h2>
        <span class="text-xs text-slate-500">{t('create.projectsLater')}</span>
      </div>
      {#each projects as p, i (i)}
        <div class="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
          <div class="flex flex-wrap gap-2">
            <input class="input min-w-48 flex-1" placeholder={t('field.projectTitle')} bind:value={p.title} maxlength="200" aria-label={t('field.projectTitle')} />
            <label class="flex items-center gap-2 text-sm">
              {t('field.capacity')}
              <input type="number" class="input w-20" min="1" max="1000" bind:value={p.capacity} />
            </label>
            <button type="button" class="btn-ghost text-rose-600" onclick={() => projects.splice(i, 1)} aria-label={t('common.remove')}>✕</button>
          </div>
          <textarea class="input mt-2 font-mono" rows="2" placeholder={t('field.projectDescription')} bind:value={p.descriptionMd} maxlength="20000"></textarea>
        </div>
      {/each}
      <button type="button" class="btn-secondary" onclick={() => projects.push({ title: '', descriptionMd: '', capacity: 1 })}>+ {t('create.addProject')}</button>
    </div>

    <div class="card space-y-4">
      <h2 class="font-semibold">{t('create.rules')}</h2>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label class="label" for="min">{t('field.minRank')}</label>
          <input id="min" type="number" class="input" min="1" max="200" bind:value={minRank} aria-invalid={has('minRank')} />
        </div>
        <div>
          <label class="label" for="max">{t('field.maxRank')}</label>
          <input id="max" type="number" class="input" min="1" max="200" bind:value={maxRank} />
        </div>
      </div>
      <p class="hint">{t('field.rankHint', { n: projectCount })}</p>
      <label class="flex items-center gap-2 text-sm"><input type="checkbox" class="h-4 w-4" bind:checked={commentEnabled} /> {t('field.commentEnabled')}</label>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label class="label" for="deadline">{t('field.deadline')}</label>
          <input id="deadline" type="datetime-local" class="input" bind:value={deadline} aria-invalid={has('closesAt')} />
          <p class="hint">{t('field.deadlineHint')}</p>
        </div>
        <div>
          <label class="label" for="tz">{t('field.timezone')}</label>
          <select id="tz" class="input" bind:value={timezone}>
            {#each tzList as z (z)}<option value={z}>{z}</option>{/each}
          </select>
        </div>
        <div>
          <label class="label" for="exp">{t('field.expiry')}</label>
          <input id="exp" type="date" class="input" bind:value={expiryDate} max={maxExpiry} required aria-invalid={has('expiresAt')} />
          <p class="hint">{t('field.expiryHint')}</p>
        </div>
      </div>
    </div>

    <div class="card space-y-4">
      <h2 class="font-semibold">{t('create.access')}</h2>
      <div>
        <label class="label" for="code">{t('field.accessCode')}</label>
        <div class="flex gap-2">
          <input id="code" class="input font-mono" bind:value={accessCode} minlength="6" maxlength="64" aria-invalid={has('accessCode')} />
          <button type="button" class="btn-secondary" onclick={() => (accessCode = randomCode())}>{t('common.generate')}</button>
        </div>
        <p class="hint">{t('field.accessCodeHint')}</p>
      </div>
      <fieldset>
        <legend class="label">{t('field.resultsMode')}</legend>
        <div class="grid gap-2 sm:grid-cols-3">
          {#each ['code', 'public', 'private'] as const as m (m)}
            <label class="flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm {resultsMode === m ? 'border-brand-500 bg-brand-50 dark:bg-brand-950/40' : 'border-slate-200 dark:border-slate-800'}">
              <input type="radio" name="rm" value={m} bind:group={resultsMode} class="mt-0.5" />
              <span><span class="font-medium">{t(`resultsMode.${m}`)}</span><br /><span class="text-xs text-slate-500">{t(`resultsMode.${m}.hint`)}</span></span>
            </label>
          {/each}
        </div>
      </fieldset>
      {#if resultsMode === 'code'}
        <div>
          <label class="label" for="rcode">{t('field.resultsCode')}</label>
          <div class="flex gap-2">
            <input id="rcode" class="input font-mono" bind:value={resultsCode} minlength="6" maxlength="64" aria-invalid={has('resultsCode')} />
            <button type="button" class="btn-secondary" onclick={() => (resultsCode = randomCode())}>{t('common.generate')}</button>
          </div>
        </div>
      {/if}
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
      <button class="btn-primary w-full py-3" disabled={busy || !title.trim() || (!!config?.turnstileSiteKey && !turnstileToken)}>
        {busy ? t('common.saving') : t('create.submit')}
      </button>
    </div>
  </form>
{/if}
