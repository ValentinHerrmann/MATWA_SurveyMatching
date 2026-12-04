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
  class="m-auto w-[calc(100%-2rem)] {wide ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-900/50 dark:bg-slate-900 dark:text-slate-200"
>
  {#if open}
    <div class="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
      <h2 class="text-base font-semibold">{title}</h2>
      <button class="btn-ghost btn-sm" aria-label="Close" onclick={() => (open = false)}>✕</button>
    </div>
    <div class="max-h-[70vh] overflow-y-auto px-5 py-4">{@render children()}</div>
    {#if footer}
      <div class="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">{@render footer()}</div>
    {/if}
  {/if}
</dialog>
