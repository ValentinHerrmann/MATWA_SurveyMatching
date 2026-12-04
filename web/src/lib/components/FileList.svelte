<script lang="ts">
  import type { FileKind } from '@matwa/shared';
  import FileViewer from './FileViewer.svelte';
  let { files }: { files: { uuid: string; filename: string; size: number; kind: FileKind; missing?: boolean }[] } = $props();
</script>

{#if files.length}
  <div class="space-y-2">
    {#each files as f (f.uuid)}
      <FileViewer file={f} />
    {/each}
  </div>
{/if}
