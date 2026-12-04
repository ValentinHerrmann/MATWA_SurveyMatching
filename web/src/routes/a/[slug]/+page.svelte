<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import type { PublicConfigDto } from '@matwa/shared';
  import { AdminData } from '$lib/adminData.svelte';
  import { api, ApiError } from '$lib/api';
  import { formatDate } from '$lib/format';
  import { i18n, t, tError } from '$lib/i18n/index.svelte';
  import StateBadge from '$components/StateBadge.svelte';
  import Modal from '$components/Modal.svelte';
  import AdminNav from '$components/admin/AdminNav.svelte';
  import NextStep from '$components/admin/NextStep.svelte';
  import SharePanel from '$components/admin/SharePanel.svelte';
  import Overview from '$components/admin/Overview.svelte';
  import Projects from '$components/admin/Projects.svelte';
  import Files from '$components/admin/Files.svelte';
  import Submissions from '$components/admin/Submissions.svelte';
  import Matching from '$components/admin/Matching.svelte';
  import Results from '$components/admin/Results.svelte';
  import Settings from '$components/admin/Settings.svelte';
  import { isSection, type Section } from '$components/admin/sections';
  import { adminCredsFromHash } from '$lib/links';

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
  let shareOpen = $state(false);
  let tab = $state<Section>('overview');

  const tabFromUrl = () => {
    const q = new URLSearchParams(window.location.search).get('tab');
    return isSection(q) ? q : 'overview';
  };

  onMount(() => {
    const creds = adminCredsFromHash(window.location.hash);
    // A link that also carries the PIN (#t=...&p=...) signs in without asking for it.
    const linkPin = creds.token ? creds.pin : null;
    if (creds.token) {
      token = creds.token;
      // Remove the secrets from the address bar and history right away.
      history.replaceState(history.state, '', `/a/${slug}${window.location.search}`);
    }
    tab = tabFromUrl();
    const onPop = () => (tab = tabFromUrl());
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
    return () => window.removeEventListener('popstate', onPop);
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
    tab = next;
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
  <div class="mx-auto max-w-[1600px] space-y-4">
    <header class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <p class="text-xs font-semibold tracking-widest text-neutral-500 uppercase">{t('admin.title')}</p>
        <h1 class="text-2xl font-semibold break-words text-neutral-900 dark:text-white">{survey.title}</h1>
        <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-neutral-500">
          <StateBadge state={survey.effectiveState} />
          <span>{t('admin.submissionsCount', { n: survey.counts.submissions })}</span>
          <span>{t('student.deadline')}: {survey.closesAt ? formatDate(survey.closesAt, i18n.locale, survey.timezone) : t('overview.noDeadline')}</span>
        </div>
      </div>
      <div class="flex flex-wrap gap-2">
        <button class="btn-secondary btn-sm" onclick={() => (shareOpen = true)}>{t('admin.shareLinks')}</button>
        <button class="btn-ghost btn-sm" onclick={logout}>{t('admin.logout')}</button>
      </div>
    </header>

    <NextStep {survey} allocations={data.allocations.length} goto={selectTab} share={() => (shareOpen = true)} reload={data.reloadAll} />

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-[13.5rem_minmax(0,1fr)] lg:gap-8">
      <aside class="min-w-0 lg:sticky lg:top-4 lg:self-start">
        <AdminNav {survey} subs={data.subs} allocations={data.allocations} current={tab} goto={selectTab} />
      </aside>
      <section aria-label={t(`admin.tab.${tab}`)} class="min-w-0">
        {#if tab === 'overview'}
          <Overview {data} goto={selectTab} />
        {:else if tab === 'projects'}
          <Projects {survey} reload={data.reloadSurvey} config={config!} />
        {:else if tab === 'files'}
          <Files {survey} reload={data.reloadSurvey} config={config!} />
        {:else if tab === 'submissions'}
          <Submissions {data} />
        {:else if tab === 'matching'}
          <Matching {data} config={config!} goto={selectTab} />
        {:else if tab === 'results'}
          <Results {data} goto={selectTab} />
        {:else}
          <Settings {survey} reload={data.reloadSurvey} />
        {/if}
      </section>
    </div>
  </div>

  <Modal bind:open={shareOpen} title={t('admin.shareLinks')} wide>
    <SharePanel {survey} reload={data.reloadSurvey} />
  </Modal>
{/if}
