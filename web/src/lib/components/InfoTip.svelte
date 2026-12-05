<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * A small (i) button that shows an explanation next to a field: for details most people do not need, but some do
   * (e.g. what Markdown is, how an import file is laid out). Opens on click, closes on a second click, outside click,
   * Escape or scrolling. `text`: paragraphs separated by blank lines; `example`: shown as a monospace block, followed by `after`.
   */
  let { label, text = '', example = '', after = '', children }: { label: string; text?: string; example?: string; after?: string; children?: Snippet } = $props();

  let open = $state(false);
  let wrap: HTMLSpanElement | undefined = $state();
  let button: HTMLButtonElement | undefined = $state();
  let pos = $state('');
  const id = `info-${Math.random().toString(36).slice(2, 9)}`;

  function toggle() {
    open = !open;
    if (!open || !button) return;
    // Fixed position, so the panel is not clipped by scrolling containers (tables, dialogs).
    const r = button.getBoundingClientRect();
    const w = Math.min(352, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left - 16, window.innerWidth - w - 8));
    const below = window.innerHeight - r.bottom > 240 || r.top < 240;
    pos = `width:${w}px;left:${left}px;` + (below ? `top:${r.bottom + 6}px` : `bottom:${window.innerHeight - r.top + 6}px`);
  }
  const close = () => (open = false);
</script>

<svelte:window
  onclick={(e) => open && wrap && !wrap.contains(e.target as Node) && close()}
  onkeydown={(e) => {
    if (open && e.key === 'Escape') {
      e.preventDefault(); // inside a dialog: close the tip, not the dialog
      e.stopPropagation();
      close();
      button?.focus();
    }
  }}
  onscroll={() => open && close()}
  onresize={() => open && close()}
/>

<span bind:this={wrap} class="no-print relative inline-flex align-middle">
  <button
    bind:this={button}
    type="button"
    class="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border font-serif text-[11px] leading-none font-semibold italic {open
      ? 'border-brand-700 bg-brand-700 text-white dark:border-brand-400 dark:bg-brand-400 dark:text-neutral-950'
      : 'border-neutral-400 text-neutral-600 hover:border-brand-700 hover:text-brand-700 dark:border-neutral-500 dark:text-neutral-300 dark:hover:border-brand-300 dark:hover:text-brand-300'}"
    aria-label={label}
    title={label}
    aria-expanded={open}
    aria-controls={id}
    onclick={toggle}>i</button
  >
  {#if open}
    <span
      {id}
      role="note"
      class="fixed z-50 block space-y-2 rounded-md font-sans border border-neutral-300 bg-white px-4 py-3 text-left text-sm leading-relaxed font-normal tracking-normal text-neutral-800 normal-case shadow-lg dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200"
      style={pos}
    >
      <span class="block font-semibold text-neutral-900 dark:text-white">{label}</span>
      {#each text.split(/\n\n+/).filter(Boolean) as p, i (i)}<span class="block">{p}</span>{/each}
      {#if example}<span class="block overflow-x-auto rounded-sm bg-neutral-100 px-2 py-1.5 font-mono text-xs whitespace-pre dark:bg-neutral-800">{example}</span>{/if}
      {#if after}<span class="block">{after}</span>{/if}
      {@render children?.()}
    </span>
  {/if}
</span>
