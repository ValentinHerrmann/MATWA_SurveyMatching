<script lang="ts">
  import { legalText } from '$lib/legal';
  import { i18n, t } from '$lib/i18n/index.svelte';
  import Markdown from './Markdown.svelte';
  let { kind }: { kind: 'imprint' | 'privacy' } = $props();
</script>

<svelte:head><title>{t(kind === 'imprint' ? 'legal.imprint' : 'legal.privacy')} · {t('app.name')}</title></svelte:head>

<div class="mx-auto max-w-[210mm]">
  <Markdown source={legalText[kind][i18n.locale]} />
</div>
