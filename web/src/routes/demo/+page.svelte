<script lang="ts">
  import { onMount } from 'svelte';
  import type { DemoInfoDto } from '@matwa/shared';
  import { api } from '$lib/api';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import { adminLink, studentLink } from '$lib/links';

  /** Opens the read-only demo survey in the visitor's language: the teacher view, or with ?view=student the student view. */
  let failed = $state(false);
  onMount(async () => {
    try {
      const d = await api.get<DemoInfoDto>(`/api/demo?lang=${i18n.locale}`);
      const student = new URLSearchParams(window.location.search).get('view') === 'student';
      const origin = window.location.origin;
      window.location.replace(student ? studentLink(origin, d.slug, d.studentLinkKey) : adminLink(origin, d.slug, d.adminToken, d.pin));
    } catch {
      failed = true;
    }
  });
</script>

<svelte:head><title>{t('demo.badge')} · {t('app.name')}</title></svelte:head>

{#if failed}
  <div class="card mx-auto max-w-lg space-y-3 text-center">
    <h1 class="text-lg font-semibold">{t('demo.unavailable')}</h1>
    <p class="text-sm text-neutral-600 dark:text-neutral-400">{t('demo.unavailableHint')}</p>
    <a class="btn-secondary" href="/">{t('common.back')}</a>
  </div>
{:else}
  <p class="text-center text-neutral-500" role="status">{t('demo.opening')}</p>
{/if}
