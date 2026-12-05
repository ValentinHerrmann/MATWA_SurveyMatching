<script lang="ts">
  import type { FileKind } from '@matwa/shared';
  import { formatBytes } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import Markdown from './Markdown.svelte';

  let { file }: { file: { uuid: string; filename: string; size: number; kind: FileKind; missing?: boolean } } = $props();
  let open = $state(false);
  let mdText = $state<string | null>(null);
  let mdError = $state(false);
  const href = $derived(`/api/files/${file.uuid}`);
  const kindLabel = $derived(file.kind === 'pdf' ? 'PDF' : file.kind === 'markdown' ? 'MD' : (file.filename.split('.').pop() ?? '').slice(0, 4).toUpperCase() || 'FILE');

  async function toggle() {
    open = !open;
    if (open && file.kind === 'markdown' && mdText === null) {
      try {
        const res = await fetch(href, { credentials: 'same-origin' });
        if (!res.ok) throw new Error();
        const text = await res.text();
        mdText = text.length > 1_000_000 ? text.slice(0, 1_000_000) : text;
      } catch {
        mdError = true;
      }
    }
  }
</script>

<div class="rounded-md border border-neutral-200 dark:border-neutral-800">
  <div class="flex flex-wrap items-center gap-2 px-3 py-2">
    <span class="w-10 shrink-0 rounded-sm border border-neutral-300 py-px text-center font-mono text-[10px] font-semibold text-neutral-600 dark:border-neutral-700 dark:text-neutral-400" aria-hidden="true">{kindLabel}</span>
    <span class="min-w-0 flex-1 basis-32 truncate text-sm font-medium" title={file.filename}>{file.filename}</span>
    <span class="shrink-0 text-xs text-neutral-500">{formatBytes(file.size)}</span>
    {#if file.missing}
      <span class="badge text-red-700 dark:text-red-400">{t('files.missing')}</span>
    {:else if file.kind === 'other'}
      <span class="badge text-amber-800 dark:text-amber-300" title={t('files.unusualHint')}>{t('files.unusual')}</span>
      <a class="btn-secondary btn-sm" href="{href}?download=1" download={file.filename}>{t('files.download')}</a>
    {:else}
      <button class="btn-secondary btn-sm" onclick={toggle} aria-expanded={open}>{open ? t('common.hide') : t('files.view')}</button>
      {#if file.kind === 'pdf'}
        <a class="btn-ghost btn-sm" href={href} target="_blank" rel="noopener noreferrer">{t('files.openTab')}</a>
      {/if}
      <a class="btn-ghost btn-sm" href="{href}?download=1" download={file.filename}>{t('files.download')}</a>
    {/if}
  </div>
  {#if open}
    <div class="border-t border-neutral-200 p-3 dark:border-neutral-800">
      {#if file.kind === 'pdf'}
        <iframe src={href} title={file.filename} class="h-[85vh] w-full border border-neutral-200 bg-white dark:border-neutral-700"></iframe>
        <p class="hint">{t('files.pdfFallback')}</p>
      {:else if mdError}
        <p class="alert-error">{t('files.loadError')}</p>
      {:else if mdText === null}
        <p class="text-sm text-neutral-500">{t('common.loading')}</p>
      {:else}
        <Markdown source={mdText} />
      {/if}
    </div>
  {/if}
</div>
