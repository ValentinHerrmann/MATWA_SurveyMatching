<script lang="ts">
  import { renderMarkdown } from '$lib/markdown';
  let { source, class: cls = '' }: { source: string; class?: string } = $props();
  const html = $derived(renderMarkdown(source));
</script>

<!-- renderMarkdown sanitises with DOMPurify; this is the only {@html} in the app. -->
<div class="prose-md {cls}">{@html html}</div>
