<script lang="ts">
  import { renderMarkdown } from '$lib/markdown';
  let { source, class: cls = '' }: { source: string; class?: string } = $props();
  const html = $derived(renderMarkdown(source));
</script>

<!-- renderMarkdown sanitises with DOMPurify; this is the only {@html} in the app.
     The outer element is the A4 size container, the inner one the sheet (see .md-page / .prose-md). -->
<div class="md-page {cls}"><div class="prose-md">{@html html}</div></div>
