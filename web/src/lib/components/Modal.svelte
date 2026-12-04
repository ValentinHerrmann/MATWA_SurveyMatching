<script lang="ts">
  import type { Snippet } from 'svelte';
  let {
    open = $bindable(false),
    title,
    children,
    footer,
    wide = false,
  }: { open?: boolean; title: string; children: Snippet; footer?: Snippet; wide?: boolean } = $props();
  let dialog: HTMLDialogElement | undefined = $state();
  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });
</script>

<dialog
  bind:this={dialog}
  onclose={() => (open = false)}
  class="m-auto w-[calc(100%-2rem)] {wide ? 'max-w-5xl' : 'max-w-lg'} rounded-md bg-white p-0 text-neutral-800 shadow-lg backdrop:bg-neutral-900/50 dark:bg-neutral-900 dark:text-neutral-200"
>
  {#if open}
    <div class="flex items-center justify-between border-b border-neutral-200 px-5 py-3 dark:border-neutral-800">
      <h2 class="text-base font-semibold">{title}</h2>
      <button class="btn-ghost btn-sm" aria-label="Close" onclick={() => (open = false)}>✕</button>
    </div>
    <div class="max-h-[70vh] overflow-y-auto px-5 py-4">{@render children()}</div>
    {#if footer}
      <div class="flex flex-wrap justify-end gap-2 border-t border-neutral-200 px-5 py-3 dark:border-neutral-800">{@render footer()}</div>
    {/if}
  {/if}
</dialog>
