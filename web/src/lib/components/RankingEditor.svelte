<script lang="ts">
  import { dndzone, type DndEvent } from 'svelte-dnd-action';
  import { flip } from 'svelte/animate';
  import type { FileDto } from '@matwa/shared';
  import { t } from '$lib/i18n/index.svelte';
  import Markdown from './Markdown.svelte';
  import FileList from './FileList.svelte';
  import { withoutEmbedded } from '$lib/markdownImages';

  interface Project {
    id: number;
    title: string;
    descriptionMd?: string;
    capacity?: number;
    files?: FileDto[];
  }

  let {
    projects,
    ranking = $bindable([]),
    min,
    max,
    disabled = false,
    showDetails = true,
  }: { projects: Project[]; ranking?: number[]; min: number; max: number; disabled?: boolean; showDetails?: boolean } = $props();

  type Item = { id: number };
  const byId = $derived(new Map(projects.map((p) => [p.id, p])));
  let ranked = $state<Item[]>([]);
  let available = $state<Item[]>([]);
  let dragging = $state(false);
  let announcement = $state('');
  let expanded = $state<Record<number, boolean>>({});
  const flipMs = 150;

  function rebuild(ids: number[]) {
    const valid = ids.filter((id) => byId.has(id));
    ranked = valid.map((id) => ({ id }));
    available = projects.filter((p) => !valid.includes(p.id)).map((p) => ({ id: p.id }));
  }

  // Sync from the bound prop (initial value, external resets) when not dragging.
  $effect(() => {
    const ids = ranking;
    void projects;
    if (dragging) return;
    const current = ranked.map((r) => r.id);
    if (ids.length !== current.length || ids.some((v, i) => v !== current[i]) || available.length + ranked.length !== projects.length) {
      rebuild(ids);
    }
  });

  function commit(msg?: string) {
    ranking = ranked.map((r) => r.id).filter((id) => byId.has(id));
    if (msg) announcement = msg;
  }

  const full = $derived(ranked.length >= max);
  const title = (id: number) => byId.get(id)?.title ?? '';

  function add(id: number) {
    if (disabled || full) return;
    available = available.filter((a) => a.id !== id);
    ranked = [...ranked, { id }];
    commit(t('rank.announceAdded', { title: title(id), rank: ranked.length }));
  }
  function remove(id: number) {
    if (disabled) return;
    ranked = ranked.filter((r) => r.id !== id);
    available = projects.filter((p) => !ranked.some((r) => r.id === p.id)).map((p) => ({ id: p.id }));
    commit(t('rank.announceRemoved', { title: title(id) }));
  }
  function move(idx: number, delta: number) {
    const j = idx + delta;
    if (disabled || j < 0 || j >= ranked.length) return;
    const next = ranked.slice();
    [next[idx], next[j]] = [next[j]!, next[idx]!];
    ranked = next;
    commit(t('rank.announceMoved', { title: title(next[j]!.id), rank: j + 1 }));
  }

  function considerRanked(e: CustomEvent<DndEvent<Item>>) {
    dragging = true;
    ranked = e.detail.items;
  }
  function finalizeRanked(e: CustomEvent<DndEvent<Item>>) {
    ranked = e.detail.items.slice(0, max);
    dragging = false;
    commit();
  }
  function considerAvailable(e: CustomEvent<DndEvent<Item>>) {
    dragging = true;
    available = e.detail.items;
  }
  function finalizeAvailable(e: CustomEvent<DndEvent<Item>>) {
    available = e.detail.items;
    dragging = false;
    commit();
  }
</script>

<div class="grid gap-6 lg:grid-cols-2 [&>*]:min-w-0">
  <!-- Ranked list -->
  <section aria-labelledby="ranked-title" class="order-1 lg:order-2">
    <div class="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <h3 id="ranked-title" class="text-sm font-semibold tracking-wide text-neutral-500 uppercase">{t('rank.yourRanking')}</h3>
      <span class="text-xs {ranked.length < min ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'}" aria-live="polite">
        {t('rank.counter', { n: ranked.length, min, max })}
      </span>
    </div>
    <ol
      class="min-h-24 space-y-2 rounded-md border border-dashed p-2 transition {ranked.length === 0
        ? 'border-neutral-300 dark:border-neutral-700'
        : 'border-brand-300 bg-brand-50 dark:border-brand-800 dark:bg-brand-950/30'}"
      use:dndzone={{ items: ranked, flipDurationMs: flipMs, type: 'projects', dragDisabled: disabled, dropFromOthersDisabled: full, dropTargetStyle: {} }}
      onconsider={considerRanked}
      onfinalize={finalizeRanked}
      aria-label={t('rank.yourRanking')}
    >
      {#each ranked as item, idx (item.id)}
        <li animate:flip={{ duration: flipMs }} class="flex items-center gap-2 rounded-md border border-neutral-200 bg-white p-2 dark:border-neutral-700 dark:bg-neutral-900">
          <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm bg-brand-700 dark:bg-brand-500 font-serif text-sm font-semibold text-white">{idx + 1}</span>
          <span class="min-w-0 flex-1 cursor-grab text-sm font-medium break-anywhere hyphens-auto">{title(item.id)}</span>
          <!-- Phones: ▲/▼ stacked, ✕ beside them, so the title keeps most of the row. -->
          <div class="grid shrink-0 grid-flow-col grid-rows-2 gap-0.5 sm:flex sm:gap-1">
            <button type="button" class="btn-ghost btn-sm max-sm:h-10 max-sm:w-10 max-sm:p-0" disabled={disabled || idx === 0} onclick={() => move(idx, -1)} aria-label={t('rank.moveUp', { title: title(item.id) })}>▲</button>
            <button type="button" class="btn-ghost btn-sm max-sm:h-10 max-sm:w-10 max-sm:p-0" disabled={disabled || idx === ranked.length - 1} onclick={() => move(idx, 1)} aria-label={t('rank.moveDown', { title: title(item.id) })}>▼</button>
            <button type="button" class="btn-ghost btn-sm row-span-2 text-red-600 max-sm:h-full max-sm:w-10 max-sm:p-0 dark:text-red-400" disabled={disabled} onclick={() => remove(item.id)} aria-label={t('rank.remove', { title: title(item.id) })}>✕</button>
          </div>
        </li>
      {/each}
      {#if ranked.length === 0}
        <li class="px-3 py-6 text-center text-sm text-neutral-500">{t('rank.emptyHint')}</li>
      {/if}
    </ol>
  </section>

  <!-- Available projects -->
  <section aria-labelledby="available-title" class="order-2 lg:order-1">
    <h3 id="available-title" class="mb-2 text-sm font-semibold tracking-wide text-neutral-500 uppercase">{t('rank.available')}</h3>
    <ul
      class="min-h-24 space-y-2"
      use:dndzone={{ items: available, flipDurationMs: flipMs, type: 'projects', dragDisabled: disabled, dropTargetStyle: {} }}
      onconsider={considerAvailable}
      onfinalize={finalizeAvailable}
      aria-label={t('rank.available')}
    >
      {#each available as item (item.id)}
        {@const p = byId.get(item.id)}
        <li animate:flip={{ duration: flipMs }} class="rounded-md border border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900">
          <div class="flex flex-wrap items-center gap-2 p-2">
            <span class="min-w-0 flex-1 basis-36 cursor-grab pl-1 text-sm font-medium break-anywhere">{p?.title}</span>
            <span class="ml-auto flex shrink-0 items-center gap-1">
            {#if showDetails && (p?.descriptionMd || p?.files?.length)}
              <button type="button" class="btn-ghost btn-sm max-sm:min-h-9" aria-expanded={!!expanded[item.id]} onclick={() => (expanded[item.id] = !expanded[item.id])}>
                {expanded[item.id] ? t('common.less') : t('common.details')}
              </button>
            {/if}
            <button type="button" class="btn-primary btn-sm max-sm:min-h-9" disabled={disabled || full} onclick={() => add(item.id)} aria-label={t('rank.add', { title: p?.title ?? '' })}>
              + {t('rank.addShort')}
            </button>
            </span>
          </div>
          {#if expanded[item.id] && p}
            <div class="space-y-3 border-t border-neutral-200 px-3 py-3 dark:border-neutral-700">
              {#if p.capacity}<p class="text-xs text-neutral-500">{t('rank.places', { n: p.capacity })}</p>{/if}
              {#if p.descriptionMd}<Markdown source={p.descriptionMd} />{/if}
              {#if withoutEmbedded(p.files ?? [], p.descriptionMd).length}<FileList files={withoutEmbedded(p.files ?? [], p.descriptionMd)} />{/if}
            </div>
          {/if}
        </li>
      {/each}
      {#if available.length === 0}
        <li class="px-3 py-6 text-center text-sm text-neutral-500">{t('rank.allRanked')}</li>
      {/if}
    </ul>
    {#if full && available.length > 0}
      <p class="hint">{t('rank.maxReached', { max })}</p>
    {/if}
  </section>
</div>
<p class="sr-only" aria-live="assertive">{announcement}</p>
