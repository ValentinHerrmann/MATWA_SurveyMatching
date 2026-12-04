<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import type { AdminSurveyDto, PublicConfigDto } from '@matwa/shared';
  import { api, ApiError } from '$lib/api';
  import { t, tError, type MessageKey } from '$lib/i18n/index.svelte';
  import StateBadge from '$components/StateBadge.svelte';
  import Overview from '$components/admin/Overview.svelte';
  import Projects from '$components/admin/Projects.svelte';
  import Files from '$components/admin/Files.svelte';
  import Submissions from '$components/admin/Submissions.svelte';
  import Matching from '$components/admin/Matching.svelte';
  import Settings from '$components/admin/Settings.svelte';

  const slug = $derived(page.params.slug ?? '');
  let survey = $state<AdminSurveyDto | null>(null);
  let config = $state<PublicConfigDto | null>(null);
  let needLogin = $state(false);
  let notFound = $state(false);
  let token = $state('');
  let linkInput = $state('');
  let pin = $state('');
  let loginError = $state<string | null>(null);
  let busy = $state(false);

  const tabs = ['overview', 'projects', 'files', 'submissions', 'matching', 'settings'] as const;
  type Tab = (typeof tabs)[number];
  let tab = $state<Tab>('overview');

  async function reload() {
    survey = await api.get<AdminSurveyDto>(`/api/admin/${slug}`);
  }

  onMount(async () => {
    const m = /(?:^#|&)t=([A-Za-z0-9_-]+)/.exec(window.location.hash);
    if (m) {
      token = m[1]!;
      // Remove the secret from the address bar and history right away.
      history.replaceState(history.state, '', `/a/${slug}`);
    }
    const q = new URLSearchParams(window.location.search).get('tab');
    if (q && (tabs as readonly string[]).includes(q)) tab = q as Tab;
    config = await api.get<PublicConfigDto>('/api/config');
    try {
      await reload();
      token = '';
    } catch (e) {
      const ae = e as ApiError;
      if (ae.status === 404) notFound = true;
      else needLogin = true;
    }
  });

  async function login(e: SubmitEvent) {
    e.preventDefault();
    loginError = null;
    let tok = token;
    if (!tok) {
      const m = /#t=([A-Za-z0-9_-]+)/.exec(linkInput.trim());
      tok = m ? m[1]! : linkInput.trim();
    }
    busy = true;
    try {
      await api.post(`/api/admin/${slug}/session`, { token: tok, pin: pin.trim() });
      token = '';
      pin = '';
      needLogin = false;
      await reload();
    } catch (err) {
      const ae = err as ApiError;
      const left = (ae.details as { attemptsLeft?: number; retryAfter?: number } | undefined) ?? {};
      loginError = tError(ae.code);
      if (ae.code === 'UNAUTHORIZED' && left.attemptsLeft !== undefined) loginError += ' ' + t('admin.attemptsLeft', { n: left.attemptsLeft });
      if (ae.code === 'LOCKED' && left.retryAfter) loginError += ' ' + t('admin.retryIn', { min: Math.ceil(left.retryAfter / 60) });
    } finally {
      busy = false;
    }
  }

  async function logout() {
    await api.del(`/api/admin/${slug}/session`).catch(() => {});
    survey = null;
    needLogin = true;
  }

  function selectTab(next: Tab) {
    tab = next;
    reload().catch(() => {}); // keep counts/state fresh (students may have submitted meanwhile)
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    history.replaceState(history.state, '', url.pathname + url.search);
  }
</script>

<svelte:head><title>{survey?.title ?? t('admin.title')} · {t('app.name')}</title></svelte:head>

{#if notFound}
  <div class="card mx-auto max-w-lg text-center"><h1 class="text-lg font-semibold">{t('student.notFound')}</h1></div>
{:else if needLogin}
  <form class="card mx-auto max-w-md space-y-4" onsubmit={login}>
    <h1 class="text-xl font-semibold">{t('admin.login')}</h1>
    {#if token}
      <p class="alert-info">{t('admin.linkDetected')}</p>
    {:else}
      <div>
        <label class="label" for="link">{t('admin.linkOrToken')}</label>
        <input id="link" class="input font-mono" bind:value={linkInput} autocomplete="off" required />
      </div>
    {/if}
    <div>
      <label class="label" for="pin">{t('create.pin')}</label>
      <input id="pin" class="input font-mono tracking-widest" inputmode="numeric" bind:value={pin} autocomplete="off" required />
    </div>
    {#if loginError}<p class="alert-error" role="alert">{loginError}</p>{/if}
    <button class="btn-primary w-full" disabled={busy}>{t('admin.loginButton')}</button>
    <p class="hint">{t('admin.lostPin')}</p>
  </form>
{:else if !survey}
  <p class="text-center text-neutral-500">{t('common.loading')}</p>
{:else}
  <div class="space-y-6">
    <header class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p class="text-xs font-semibold tracking-widest text-neutral-500 uppercase">{t('admin.title')}</p>
        <h1 class="text-2xl font-semibold break-words text-neutral-900 dark:text-white">{survey.title}</h1>
        <div class="mt-1 flex flex-wrap items-center gap-2 text-sm text-neutral-500">
          <StateBadge state={survey.effectiveState} />
          <span>{t('admin.submissionsCount', { n: survey.counts.submissions })}</span>
        </div>
      </div>
      <button class="btn-ghost btn-sm" onclick={logout}>{t('admin.logout')}</button>
    </header>

    <nav class="overflow-x-auto border-b border-neutral-300 dark:border-neutral-700" aria-label={t('admin.title')}>
      <div class="flex min-w-max gap-6" role="tablist">
        {#each tabs as k (k)}
          <button
            role="tab"
            aria-selected={tab === k}
            class="-mb-px border-b-2 px-0.5 pt-1 pb-2.5 text-sm font-medium transition-colors {tab === k
              ? 'border-brand-700 text-brand-800 dark:border-brand-300 dark:text-white'
              : 'border-transparent text-neutral-600 hover:border-neutral-400 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white'}"
            onclick={() => selectTab(k)}>{t(`admin.tab.${k}` as MessageKey)}</button
          >
        {/each}
      </div>
    </nav>

    <div role="tabpanel">
      {#if tab === 'overview'}
        <Overview {survey} {reload} goto={selectTab} />
      {:else if tab === 'projects'}
        <Projects {survey} {reload} config={config!} />
      {:else if tab === 'files'}
        <Files {survey} {reload} config={config!} />
      {:else if tab === 'submissions'}
        <Submissions {survey} {reload} />
      {:else if tab === 'matching'}
        <Matching {survey} {reload} config={config!} />
      {:else}
        <Settings {survey} {reload} />
      {/if}
    </div>
  </div>
{/if}
