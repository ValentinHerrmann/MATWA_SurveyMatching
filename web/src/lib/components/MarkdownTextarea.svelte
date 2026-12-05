<script lang="ts">
  import type { ApiError } from '$lib/api';
  import { t, tError } from '$lib/i18n/index.svelte';
  import { compressImage, fileHash } from '$lib/imageCompress';
  import {
    filesFrom,
    hasText,
    imageFilename,
    imageMarkdown,
    imageMarkdownLength,
    insertAt,
    isSupportedImage,
    placeholder,
    replacePlaceholder,
  } from '$lib/markdownImages';

  /**
   * Markdown textarea. With `upload`, images can be pasted (Ctrl+V) or dropped in: each one is shrunk,
   * uploaded and inserted as `![name](url)` at the caret. `busy` is true while uploads run; callers
   * must not save meanwhile, or the placeholder would be stored.
   */
  let {
    value = $bindable(''),
    busy = $bindable(),
    id,
    class: klass = '',
    rows,
    placeholder: ph,
    maxlength = 20000,
    ariaLabel,
    upload,
  }: {
    value: string;
    busy?: boolean;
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
  // How much longer the text gets once the running uploads replace their placeholders.
  let reserved = 0;
  let error = $state<string | null>(null);
  // Same bytes pasted again reuse the earlier upload (as long as its link is still in the text).
  const byHash = new Map<string, string>();

  $effect(() => {
    busy = pending > 0;
  });
  // Closed mid-upload (dialog cancelled, row removed): the caller must not stay "busy" forever.
  $effect(() => () => {
    busy = false;
  });

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

  async function process(file: File, name: string): Promise<string> {
    const small = await compressImage(name === file.name ? file : new File([file], name, { type: file.type }));
    const hash = await fileHash(small).catch(() => null);
    const known = hash ? byHash.get(hash) : undefined;
    if (known && value.includes(`(${known})`)) return imageMarkdown(name, known);
    const url = await upload!(small);
    if (hash) byHash.set(hash, url);
    return imageMarkdown(name, url);
  }

  function handle(files: File[]) {
    if (!upload || !files.length) return;
    error = null;
    const images = files.filter(isSupportedImage);
    if (images.length < files.length) error = t('markdown.imageOnly');
    // Read the selection once: the DOM lags behind `value` until Svelte flushes, so advance our own caret.
    let start = el?.selectionStart ?? value.length;
    let end = el?.selectionEnd ?? value.length;
    for (const file of images) {
      const name = imageFilename(file);
      const final = imageMarkdownLength(name);
      if (value.length - (end - start) + reserved + final > maxlength) {
        error = t('markdown.tooLong');
        break;
      }
      const token = placeholder(t('markdown.uploading'));
      const r = insertAt(value, start, end, token);
      value = r.value;
      start = end = r.caret;
      const extra = Math.max(0, final - token.length);
      reserved += extra;
      pending += 1;
      process(file, name)
        .then((md) => (value = replacePlaceholder(value, token, md)))
        .catch((e: unknown) => {
          value = replacePlaceholder(value, token, '');
          const code = (e as ApiError).code;
          error = `${t('markdown.uploadFailed', { name })} ${code ? tError(code) : ''}`.trim();
        })
        .finally(() => {
          reserved -= extra;
          pending -= 1;
        });
    }
    const caret = start;
    queueMicrotask(() => el?.setSelectionRange(caret, caret));
  }

  function onpaste(e: ClipboardEvent) {
    if (!upload || hasText(e.clipboardData)) return; // text (also from Office, which adds a picture) pastes as usual
    const files = filesFrom(e.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    handle(files);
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
    handle(filesFrom(e.dataTransfer));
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
