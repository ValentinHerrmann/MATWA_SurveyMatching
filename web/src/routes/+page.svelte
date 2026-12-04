<script lang="ts">
  import { goto } from '$app/navigation';
  import { t } from '$lib/i18n/index.svelte';

  let link = $state('');
  let linkError = $state(false);
  function openLink(e: SubmitEvent) {
    e.preventDefault();
    try {
      const u = new URL(link.trim(), window.location.origin);
      if (u.origin !== window.location.origin || !/^\/(s|r|a)\/[a-z0-9]+$/.test(u.pathname)) throw new Error();
      if (u.pathname.startsWith('/a/')) window.location.href = u.pathname + u.hash;
      else goto(u.pathname);
    } catch {
      linkError = true;
    }
  }
</script>

<svelte:head><title>{t('app.name')}</title></svelte:head>

<section class="mx-auto max-w-3xl text-center">
  <h1 class="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">{t('home.title')}</h1>
  <p class="mt-4 text-lg text-slate-600 dark:text-slate-400">{t('home.subtitle')}</p>
  <div class="mt-8 flex flex-wrap justify-center gap-3">
    <a href="/new" class="btn-primary px-6 py-3 text-base">{t('home.create')}</a>
  </div>
</section>

<section class="mx-auto mt-12 grid max-w-4xl gap-4 sm:grid-cols-3">
  {#each [['📝', 'home.step1'], ['🎯', 'home.step2'], ['📣', 'home.step3']] as const as [icon, key] (key)}
    <div class="card">
      <div class="text-2xl" aria-hidden="true">{icon}</div>
      <p class="mt-2 text-sm text-slate-600 dark:text-slate-400">{t(key)}</p>
    </div>
  {/each}
</section>

<section class="card mx-auto mt-8 max-w-xl">
  <h2 class="font-semibold">{t('home.haveLink')}</h2>
  <form class="mt-3 flex gap-2" onsubmit={openLink}>
    <input class="input" bind:value={link} placeholder="https://…/s/abc123" aria-label={t('home.haveLink')} oninput={() => (linkError = false)} />
    <button class="btn-secondary">{t('home.open')}</button>
  </form>
  {#if linkError}<p class="mt-2 text-sm text-rose-600">{t('home.badLink')}</p>{/if}
</section>
