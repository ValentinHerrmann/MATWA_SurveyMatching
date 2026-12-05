<script lang="ts">
  import type { Snippet } from 'svelte';
  import { timezones } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { maxExpiryDate, randomCode, type SurveyForm } from '$lib/surveyForm';
  import Markdown from './Markdown.svelte';
  import InfoTip from './InfoTip.svelte';
  import MarkdownTextarea from './MarkdownTextarea.svelte';

  /** The basics / rules / access sections, shared by "New survey" (mode create) and Settings (mode edit). */
  let {
    f = $bindable(),
    mode,
    projectCount = 0,
    invalid = () => false,
    afterBasics,
    upload,
    busy = $bindable(),
  }: {
    f: SurveyForm;
    mode: 'create' | 'edit';
    projectCount?: number;
    invalid?: (field: string) => boolean;
    afterBasics?: Snippet;
    /** Uploads a pasted/dropped image and returns its URL; enables images in the description. */
    upload?: (file: File) => Promise<string>;
    /** True while images are uploading; the caller must not save meanwhile. */
    busy?: boolean;
  } = $props();

  let preview = $state(false);
  const tzList = timezones();
</script>

<section class="space-y-4">
  <div class="section-head"><h2 class="section-title">{t('create.basics')}</h2></div>
  <div>
    <label class="label" for="sf-title">{t('field.title')}</label>
    <input id="sf-title" class="input" bind:value={f.title} required maxlength="200" aria-invalid={invalid('title')} />
  </div>
  <div>
    <div class="flex items-center justify-between">
      <span class="mb-1 flex items-center gap-1.5"><label class="label !mb-0" for="sf-desc">{t('field.description')}</label><InfoTip label={t('help.markdown')} text={t('help.markdownText')} example={t('help.markdownExample')} after={t('help.markdownAfter')} /></span>
      <button type="button" class="btn-ghost btn-sm" onclick={() => (preview = !preview)}>{preview ? t('common.edit') : t('common.preview')}</button>
    </div>
    {#if preview}<Markdown source={f.descriptionMd || '—'} />{/if}
    <!-- Stays mounted during preview so running uploads still land in the text. -->
    <div class:hidden={preview}>
      <MarkdownTextarea id="sf-desc" class="input min-h-32 font-mono" bind:value={f.descriptionMd} bind:busy {upload} />
      <p class="hint">{t('field.markdownHint')}{#if upload}{' '}{t('field.markdownImageHint')}{/if}</p>
    </div>
  </div>
</section>

{@render afterBasics?.()}

<section class="space-y-4">
  <div class="section-head"><h2 class="section-title">{t('create.rules')}</h2></div>
  <div class="grid gap-4 sm:grid-cols-2">
    <div>
      <label class="label" for="sf-min">{t('field.minRank')}</label>
      <input id="sf-min" type="number" class="input" min="1" max="200" bind:value={f.minRank} aria-invalid={invalid('minRank')} />
    </div>
    <div>
      <label class="label" for="sf-max">{t('field.maxRank')}</label>
      <input id="sf-max" type="number" class="input" min="1" max="200" bind:value={f.maxRank} aria-invalid={invalid('maxRank')} />
    </div>
  </div>
  <p class="hint flex items-center gap-1.5">{mode === 'create' ? t('field.rankHint', { n: projectCount }) : t('settings.rankChangeHint')} <InfoTip label={t('help.ranks')} text={t('help.ranksText')} /></p>
  <label class="flex items-center gap-2 text-sm"><input type="checkbox" class="h-4 w-4" bind:checked={f.commentEnabled} /> {t('field.commentEnabled')}</label>
  <div class="grid gap-4 sm:grid-cols-2">
    <div>
      <span class="mb-1 flex items-center gap-1.5"><label class="label !mb-0" for="sf-deadline">{t('field.deadline')}</label><InfoTip label={t('help.deadline')} text={t('help.deadlineText')} /></span>
      <div class="flex gap-2">
        <input id="sf-deadline" type="datetime-local" class="input" bind:value={f.deadline} aria-invalid={invalid('closesAt')} />
        {#if f.deadline}<button type="button" class="btn-ghost btn-sm" onclick={() => (f.deadline = '')} aria-label={t('common.remove')}>✕</button>{/if}
      </div>
      <p class="hint">{t('field.deadlineHint')}</p>
    </div>
    <div>
      <label class="label" for="sf-tz">{t('field.timezone')}</label>
      <select id="sf-tz" class="input" bind:value={f.timezone}>
        {#each tzList as z (z)}<option value={z}>{z}</option>{/each}
      </select>
    </div>
    <div>
      <label class="label" for="sf-exp">{t('field.expiry')}</label>
      <input id="sf-exp" type="date" class="input" bind:value={f.expiryDate} max={maxExpiryDate(f.timezone)} required aria-invalid={invalid('expiresAt')} />
      <p class="hint">{t('field.expiryHint')}</p>
    </div>
  </div>
</section>

<section class="space-y-4">
  <div class="section-head"><h2 class="section-title">{t('create.access')}</h2></div>
  {@render codeField('accessCode', t('field.accessCode'), mode === 'create' ? t('field.accessCodeHint') : t('settings.codeChangeHint'))}
  <fieldset>
    <legend class="label flex items-center gap-1.5">{t('field.resultsMode')} <InfoTip label={t('help.resultsMode')} text={t('help.resultsModeText')} /></legend>
    <div class="grid gap-2 sm:grid-cols-3">
      {#each ['code', 'public', 'private'] as const as m (m)}
        <label class="flex cursor-pointer items-start gap-2 rounded border bg-white p-3 text-sm dark:bg-neutral-900 {f.resultsMode === m ? 'border-brand-700 dark:border-brand-400' : 'border-neutral-200 dark:border-neutral-800'}">
          <input type="radio" name="sf-rm" value={m} bind:group={f.resultsMode} class="mt-0.5" />
          <span><span class="font-medium">{t(`resultsMode.${m}`)}</span><br /><span class="text-xs text-neutral-500">{t(`resultsMode.${m}.hint`)}</span></span>
        </label>
      {/each}
    </div>
  </fieldset>
  {#if f.resultsMode === 'code'}{@render codeField('resultsCode', t('field.resultsCode'))}{/if}
</section>

{#snippet codeField(key: 'accessCode' | 'resultsCode', label: string, hint?: string)}
  <div>
    <span class="mb-1 flex items-center gap-1.5">
      <label class="label !mb-0" for="sf-{key}">{label}</label>
      {#if key === 'accessCode'}<InfoTip label={t('help.accessCode')} text={t('help.accessCodeText')} />{/if}
    </span>
    <div class="flex gap-2">
      <input id="sf-{key}" class="input font-mono" bind:value={f[key]} minlength="6" maxlength="64" aria-invalid={invalid(key)} />
      <button type="button" class="btn-secondary" onclick={() => (f[key] = randomCode())}>{t('common.generate')}</button>
    </div>
    {#if hint}<p class="hint">{hint}</p>{/if}
  </div>
{/snippet}
