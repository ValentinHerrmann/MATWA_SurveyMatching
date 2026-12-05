<script lang="ts">
  import type { Snippet } from 'svelte';

  /** The top of a step page: what this step is about, in one or two sentences, and the main action(s). */
  let { title, kicker = '', text = '', actions, children }: { title: string; kicker?: string; text?: string; actions?: Snippet; children?: Snippet } = $props();
</script>

<header class="border-l-4 border-brand-700 pl-4 dark:border-brand-400">
  {#if kicker}<p class="text-sm font-medium text-brand-700 dark:text-brand-300">{kicker}</p>{/if}
  <h2 class="font-serif text-2xl font-semibold text-neutral-900 dark:text-white">{title}</h2>
  {#if text}<p class="mt-1 max-w-3xl text-neutral-700 dark:text-neutral-300">{text}</p>{/if}
  {@render children?.()}
  {#if actions}<div class="mt-3 flex flex-wrap items-center gap-3">{@render actions()}</div>{/if}
</header>
