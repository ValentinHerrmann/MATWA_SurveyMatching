<script lang="ts">
  import { copyText } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  let { label, value, secret = false, hint = '' }: { label: string; value: string; secret?: boolean; hint?: string } = $props();
  let copied = $state(false);
  let reveal = $state(false);
  async function copy() {
    copied = await copyText(value);
    setTimeout(() => (copied = false), 1500);
  }
</script>

<div>
  <span class="label">{label}</span>
  <div class="flex flex-wrap gap-2 sm:flex-nowrap">
    <input class="input min-w-0 flex-1 basis-full font-mono sm:basis-auto" readonly value={secret && !reveal ? '•'.repeat(Math.min(value.length, 24)) : value} aria-label={label} />
    {#if secret}
      <button type="button" class="btn-secondary max-sm:flex-1" onclick={() => (reveal = !reveal)}>{reveal ? t('common.hide') : t('common.show')}</button>
    {/if}
    <button type="button" class="btn-secondary min-w-24 max-sm:flex-1" onclick={copy}>{copied ? t('common.copied') : t('common.copy')}</button>
  </div>
  {#if hint}<p class="hint">{hint}</p>{/if}
</div>
