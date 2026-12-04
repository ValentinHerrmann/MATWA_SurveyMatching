<script lang="ts">
  import type { ApiError } from '$lib/api';
  import { t, tError } from '$lib/i18n/index.svelte';
  import { filesFrom, imageFilename, imageMarkdown, insertAt, isSupportedImage, placeholder, replacePlaceholder } from '$lib/markdownImages';

  /**
   * Markdown textarea. With `upload`, images can be pasted (Ctrl+V) or dropped in: each one is
   * uploaded and inserted as `![name](url)` at the caret.
   */
  let {
    value = $bindable(''),
    id,
    class: klass = '',
    rows,
    placeholder: ph,
    maxlength = 20000,
    ariaLabel,
    upload,
  }: {
    value: string;
    id?: string;
    class?: string;
    rows?: number;
    placeholder?: string;
    maxlength?: number;
    ariaLabel?: string;
    upload?: (file: File) => Promise<string>;
  } = $props();

  let el: HTMLTextAreaElement | undefined = $state();
  let dragging = $state(false);
  let pending = $state(0);
  let error = $state<string | null>(null);

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

  async function handle(files: File[]) {
    if (!upload || !files.length) return;
    error = null;
    const images = files.filter(isSupportedImage);
    if (images.length < files.length) error = t('markdown.imageOnly');
    for (const file of images) {
      const name = imageFilename(file);
      const named = name === file.name ? file : new File([file], name, { type: file.type });
      const token = placeholder(t('markdown.uploading'));
      const start = el?.selectionStart ?? value.length;
      const end = el?.selectionEnd ?? value.length;
      const r = insertAt(value, start, end, token);
      value = r.value;
      if (el) {
        const caret = r.caret;
        queueMicrotask(() => el?.setSelectionRange(caret, caret));
      }
      pending += 1;
      upload(named)
        .then((url) => (value = replacePlaceholder(value, token, imageMarkdown(name, url))))
        .catch((e: unknown) => {
          value = replacePlaceholder(value, token, '');
          const code = (e as ApiError).code;
          error = `${t('markdown.uploadFailed', { name })} ${code ? tError(code) : ''}`.trim();
        })
        .finally(() => (pending -= 1));
    }
  }

  function onpaste(e: ClipboardEvent) {
    if (!upload) return;
    const files = filesFrom(e.clipboardData);
    if (!files.length) return; // plain text paste stays untouched
    e.preventDefault();
    void handle(files);
  }

  function ondragover(e: DragEvent) {
    if (!upload || !hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dragging = true;
  }

  function ondrop(e: DragEvent) {
    dragging = false;
    if (!upload || !hasFiles(e)) return;
    e.preventDefault();
    el?.focus();
    void handle(filesFrom(e.dataTransfer));
  }
</script>

<textarea
  bind:this={el}
  {id}
  class="{klass} {dragging ? 'outline-2 outline-dashed outline-offset-2 outline-blue-500' : ''}"
  {rows}
  placeholder={ph}
  aria-label={ariaLabel}
  aria-busy={pending > 0}
  bind:value
  {maxlength}
  {onpaste}
  ondragenter={ondragover}
  {ondragover}
  ondragleave={() => (dragging = false)}
  {ondrop}
></textarea>
{#if pending > 0}<p class="hint" role="status">{t('markdown.uploading')}</p>{/if}
{#if error}<p class="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>{/if}
