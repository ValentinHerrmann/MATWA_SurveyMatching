<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import type { PublicConfigDto } from '@matwa/shared';
  import { AdminData } from '$lib/adminData.svelte';
  import { api, ApiError } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import DemoBanner from '$components/DemoBanner.svelte';
  import StateBadge from '$components/StateBadge.svelte';
  import StepBar from '$components/admin/StepBar.svelte';
  import Projects from '$components/admin/Projects.svelte';
  import Files from '$components/admin/Files.svelte';
  import Collect from '$components/admin/Collect.svelte';
  import Allocate from '$components/admin/Allocate.svelte';
  import Publish from '$components/admin/Publish.svelte';
  import Settings from '$components/admin/Settings.svelte';
  import { currentStep, sectionFromParam, type Section } from '$components/admin/sections';
  import { adminCredsFromHash, studentLink } from '$lib/links';

  const slug = $derived(page.params.slug ?? '');
  // The slug never changes while this page is mounted (a different survey is a full navigation).
  // svelte-ignore state_referenced_locally
  const data = new AdminData(slug);
  const survey = $derived(data.survey);
  let config = $state<PublicConfigDto | null>(null);
  let needLogin = $state(false);
  let notFound = $state(false);
  let token = $state('');
  let linkInput = $state('');
  let pin = $state('');
  let loginError = $state<string | null>(null);
  let busy = $state(false);
  /** null until the data is loaded and no tab was asked for: then the step that is due is shown. */
  let requested = $state<Section | null>(null);
  const due = $derived(survey ? currentStep(survey, data.allocations) : 'options');
  const tab = $derived<Section>(requested ?? due);
  // Pin the step once the data is there: later reloads (polling, adding the first option) must not switch pages.
  $effect(() => {
    if (requested === null && survey) requested = untrack(() => due);
  });
  const expiresSoon = $derived(survey ? survey.expiresAt - Date.now() < 14 * 86_400_000 : false);

  const tabFromUrl = () => sectionFromParam(new URLSearchParams(window.location.search).get('tab'));

  onMount(() => {
    const creds = adminCredsFromHash(window.location.hash);
    // A link that also carries the PIN (#t=...&p=...) signs in without asking for it.
    const linkPin = creds.token ? creds.pin : null;
    if (creds.token) {
      token = creds.token;
      // Remove the secrets from the address bar and history right away.
      history.replaceState(history.state, '', `/a/${slug}${window.location.search}`);
    }
    requested = tabFromUrl();
    const onPop = () => (requested = tabFromUrl() ?? (data.survey ? currentStep(data.survey, data.allocations) : null));
    window.addEventListener('popstate', onPop);
    (async () => {
      config = await api.get<PublicConfigDto>('/api/config');
      try {
        await data.reloadAll();
        token = '';
      } catch (e) {
        const ae = e as ApiError;
        if (ae.status === 404) notFound = true;
        else {
          needLogin = true;
          if (linkPin) await signIn(token, linkPin);
        }
      }
    })();
    // While the survey runs, new answers show up (and allocations turn outdated) without a reload.
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible' && data.survey && !needLogin && data.survey.effectiveState === 'open') data.reloadAll().catch(() => {});
    }, 30_000);
    return () => {
      window.removeEventListener('popstate', onPop);
      clearInterval(poll);
    };
  });

  async function login(e: SubmitEvent) {
    e.preventDefault();
    let tok = token;
    if (!tok) {
      const raw = linkInput.trim();
      const hash = raw.includes('#') ? raw.slice(raw.indexOf('#')) : '';
      tok = adminCredsFromHash(hash).token ?? raw;
    }
    await signIn(tok, pin);
  }

  function pastedLinkPin() {
    const raw = linkInput.trim();
    if (!pin && raw.includes('#')) {
      const p = adminCredsFromHash(raw.slice(raw.indexOf('#'))).pin;
      if (p) pin = p;
    }
  }

  async function signIn(tok: string, pinValue: string) {
    loginError = null;
    busy = true;
    try {
      await api.post(`/api/admin/${slug}/session`, { token: tok, pin: pinValue.trim() });
      token = '';
      pin = '';
      needLogin = false;
      await data.reloadAll();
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
    data.survey = null;
    needLogin = true;
  }

  function selectTab(next: Section) {
    if (next !== tab) {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', next);
      history.pushState(history.state, '', url.pathname + url.search);
    }
    requested = next;
    window.scrollTo({ top: 0 });
    data.reloadAll().catch(() => {}); // keep counts/state fresh (students may have submitted meanwhile)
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
        <input id="link" class="input font-mono" bind:value={linkInput} oninput={pastedLinkPin} autocomplete="off" required />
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
  <div class="mx-auto max-w-6xl space-y-5 sm:space-y-6">
    {#if survey.demo}<DemoBanner view="admin" studentHref={studentLink(window.location.origin, survey.slug, survey.studentLinkKey)} accessCode={survey.accessCode} />{/if}
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div class="min-w-0">
        <h1 class="text-2xl font-semibold break-words text-neutral-900 sm:text-3xl dark:text-white">{survey.title}</h1>
        <p class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-neutral-600 dark:text-neutral-400">
          <StateBadge state={survey.effectiveState} />
          <span>{t('student.deadline')}: {survey.closesAt ? formatDate(survey.closesAt, i18n.locale, survey.timezone) : t('overview.noDeadline')}</span>
        </p>
      </div>
      <nav class="no-print flex flex-wrap items-center gap-x-5 gap-y-2 text-sm max-sm:w-full max-sm:border-t max-sm:border-neutral-200 max-sm:pt-2 max-sm:dark:border-neutral-800" aria-label={t('admin.more')}>
        {#each ['files', 'settings'] as const as s (s)}
          <a
            href="?tab={s}"
            aria-current={tab === s ? 'page' : undefined}
            class="font-medium {tab === s ? 'text-neutral-900 underline decoration-2 underline-offset-4 dark:text-white' : 'link no-underline'}"
            onclick={(e) => {
              e.preventDefault();
              selectTab(s);
            }}>{t(`admin.tab.${s}`)}{#if s === 'files' && survey.counts.files}&nbsp;({survey.counts.files}){/if}</a
          >
        {/each}
        <button class="link no-underline !text-neutral-600 max-sm:ml-auto dark:!text-neutral-400" onclick={logout}>{t('admin.logout')}</button>
      </nav>
    </header>

    {#if expiresSoon && !survey.demo}<p class="alert-warn">{t('overview.expiresSoon', { date: formatDate(survey.expiresAt, i18n.locale, survey.timezone) })}</p>{/if}

    <StepBar {survey} allocations={data.allocations} current={tab} {due} goto={selectTab} />

    <section aria-label={t(`admin.tab.${tab}`)} class="min-w-0">
      {#if tab === 'options'}
        <Projects {survey} reload={data.reloadSurvey} config={config!} goto={selectTab} />
      {:else if tab === 'collect'}
        <Collect {data} goto={selectTab} />
      {:else if tab === 'allocate'}
        <Allocate {data} config={config!} goto={selectTab} />
      {:else if tab === 'publish'}
        <Publish {data} goto={selectTab} />
      {:else if tab === 'files'}
        <Files {survey} reload={data.reloadSurvey} config={config!} />
      {:else}
        <Settings {survey} reload={data.reloadSurvey} />
      {/if}
    </section>
  </div>
{/if}
