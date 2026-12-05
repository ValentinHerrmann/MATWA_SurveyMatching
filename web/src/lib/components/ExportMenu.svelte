<script lang="ts" module>
  export interface ExportItem {
    label: string;
    onclick: () => void;
    hint?: string;
  }
</script>

<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';
  let { items, label = '', align = 'right', size = '' }: { items: ExportItem[]; label?: string; align?: 'left' | 'right'; size?: '' | 'sm' } = $props();
  let el: HTMLDetailsElement | undefined = $state();
  // Fixed position, so the menu is not clipped by scrollable tables it sits in.
  let pos = $state('');
  // The menu is only rendered while open: a closed <details> still lays out its fixed-position content,
  // which widened the page on phones.
  let isOpen = $state(false);
  function place() {
    isOpen = !!el?.open;
    if (!el?.open) return;
    const r = el.querySelector('summary')!.getBoundingClientRect();
    const w = Math.min(288, window.innerWidth - 16);
    const left = align === 'right' ? Math.max(8, r.right - w) : Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    const below = window.innerHeight - r.bottom > 260;
    pos = `width:${w}px;left:${left}px;` + (below ? `top:${r.bottom + 4}px` : `bottom:${window.innerHeight - r.top + 4}px`);
  }
  function pick(i: ExportItem) {
    if (el) el.open = false;
    i.onclick();
  }
  function onWindowClick(e: MouseEvent) {
    if (el?.open && !el.contains(e.target as Node)) el.open = false;
  }
</script>

<svelte:window
  onclick={onWindowClick}
  onkeydown={(e) => e.key === 'Escape' && el?.open && (el.open = false)}
  onscroll={() => el?.open && (el.open = false)}
  onresize={() => el?.open && (el.open = false)}
/>

<details bind:this={el} class="inline-block" ontoggle={place}>
  <summary class="btn-secondary {size === 'sm' ? 'btn-sm' : ''} cursor-pointer list-none [&::-webkit-details-marker]:hidden">
    <svg viewBox="0 0 20 20" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M10 3v10m0 0-4-4m4 4 4-4M4 16h12" stroke-linecap="round" stroke-linejoin="round" /></svg>
    {label || t('export.button')}
    <span aria-hidden="true" class="text-[10px]">▾</span>
  </summary>
  {#if isOpen}
  <div
    class="fixed z-50 max-h-[70dvh] overflow-y-auto rounded-md border border-neutral-200 bg-white py-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
    style={pos}
    role="menu"
  >
    {#each items as i, k (k)}
      <button type="button" role="menuitem" class="block w-full px-3 py-2.5 text-left sm:py-2 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800" onclick={() => pick(i)}>
        {i.label}
        {#if i.hint}<span class="block text-xs text-neutral-500">{i.hint}</span>{/if}
      </button>
    {/each}
  </div>
  {/if}
</details>
