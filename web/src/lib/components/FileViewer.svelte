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
  const icon = $derived(file.kind === 'pdf' ? '📄' : file.kind === 'markdown' ? '📝' : '📎');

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

<div class="rounded-xl border border-slate-200 dark:border-slate-800">
  <div class="flex flex-wrap items-center gap-2 px-3 py-2">
    <span aria-hidden="true">{icon}</span>
    <span class="min-w-0 flex-1 truncate text-sm font-medium" title={file.filename}>{file.filename}</span>
    <span class="text-xs text-slate-500">{formatBytes(file.size)}</span>
    {#if file.missing}
      <span class="badge bg-rose-100 text-rose-700">{t('files.missing')}</span>
    {:else if file.kind === 'other'}
      <span class="badge bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200" title={t('files.unusualHint')}>⚠ {t('files.unusual')}</span>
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
    <div class="border-t border-slate-200 p-3 dark:border-slate-800">
      {#if file.kind === 'pdf'}
        <iframe src={href} title={file.filename} class="h-[70vh] w-full rounded-lg bg-white"></iframe>
        <p class="hint">{t('files.pdfFallback')}</p>
      {:else if mdError}
        <p class="alert-error">{t('files.loadError')}</p>
      {:else if mdText === null}
        <p class="text-sm text-slate-500">{t('common.loading')}</p>
      {:else}
        <Markdown source={mdText} />
      {/if}
    </div>
  {/if}
</div>
