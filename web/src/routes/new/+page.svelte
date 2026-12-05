<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import type { AdminSurveyDto, CreatedSurveyDto, PublicConfigDto } from '@matwa/shared';
  import { api, ApiError, uploadImage } from '$lib/api';
  import { includedOptions, uploadPlanFiles, type ImportFile, type ImportPlan } from '$lib/importer';
  import ImportDialog from '$components/ImportDialog.svelte';
  import { downloadText, formatBytes } from '$lib/format';
  import { adminLink as buildAdminLink } from '$lib/links';
  import { t, tError } from '$lib/i18n/index.svelte';
  import { applyManifestSurvey, newSurveyForm, surveyPayload } from '$lib/surveyForm';
  import CopyField from '$components/CopyField.svelte';
  import InfoTip from '$components/InfoTip.svelte';
  import SurveyFields from '$components/SurveyFields.svelte';
  import MarkdownTextarea from '$components/MarkdownTextarea.svelte';
  import { blobUrls, removeImages, replaceUrls } from '$lib/markdownImages';
  import { fileHash } from '$lib/imageCompress';

  let config = $state<PublicConfigDto | null>(null);
  let creationKey = $state('');
  let f = $state(newSurveyForm());
  type Row = { key: number; title: string; descriptionMd: string; capacity: number; files?: ImportFile[]; showDescription?: boolean };
  // Stable row keys: removing a row must not shift another row's text field (and its running image uploads).
  let nextKey = 0;
  const emptyRow = (): Row => ({ key: nextKey++, title: '', descriptionMd: '', capacity: 1 });
  function removeRow(i: number) {
    const [row] = projects.splice(i, 1);
    if (row) delete imageBusy[`p${row.key}`];
  }
  /** Three empty rows to start with: the options are the heart of the survey and should be obvious. */
  let projects = $state<Row[]>([emptyRow(), emptyRow(), emptyRow()]);
  let attachInput: HTMLInputElement | undefined = $state();
  let attachRow = $state(0);
  let attachWarning = $state<string | null>(null);

  function pickAttachments(i: number) {
    attachRow = i;
    attachInput?.click();
  }
  /** Files picked for an option are kept in the browser and uploaded right after the survey has been created. */
  async function onAttach(e: Event) {
    const input = e.target as HTMLInputElement;
    const row = projects[attachRow];
    attachWarning = null;
    if (!row) return;
    const tooLarge: string[] = [];
    for (const file of Array.from(input.files ?? [])) {
      if (config && file.size > config.limits.fileMaxBytes) {
        tooLarge.push(file.name);
        continue;
      }
      const data = new Uint8Array(await file.arrayBuffer());
      row.files = [...(row.files ?? []), { path: file.name, name: file.name, data, include: true }];
    }
    if (tooLarge.length && config) attachWarning = `${tooLarge.join(', ')}: ${t('files.tooLarge', { size: formatBytes(config.limits.fileMaxBytes) })}`;
    input.value = '';
  }
  // Attachments from an import; uploaded right after the survey has been created.
  let surveyFiles = $state<ImportFile[]>([]);
  let importOpen = $state(false);
  let uploadStatus = $state<string | null>(null);
  let uploadFailed = $state<{ name: string; code: string }[]>([]);
  // Images pasted into descriptions before the survey exists: shown via blob: URLs, uploaded after creating.
  const heldImages = new Map<string, File>();
  let imagesFailed = $state<{ name: string; code: string }[]>([]);
  const holdImage = (file: File) => {
    const url = URL.createObjectURL(file);
    heldImages.set(url, file);
    return Promise.resolve(url);
  };
  let busy = $state(false);
  let error = $state<string | null>(null);
  let fieldErrors = $state<string[]>([]);
  let turnstileEl: HTMLDivElement | undefined = $state();
  let turnstileToken = $state('');
  let turnstileId: string | undefined;
  let created = $state<CreatedSurveyDto | null>(null);
  let saved = $state(false);

  onMount(async () => {
    config = await api.get<PublicConfigDto>('/api/config');
    if (config.turnstileSiteKey) loadTurnstile(config.turnstileSiteKey);
  });

  function loadTurnstile(sitekey: string) {
    const render = () => {
      if (!turnstileEl || !window.turnstile) return;
      turnstileId = window.turnstile.render(turnstileEl, {
        sitekey,
        action: 'create',
        callback: (tok: string) => (turnstileToken = tok),
        'expired-callback': () => (turnstileToken = ''),
      });
    };
    if (window.turnstile) return render();
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }

  const projectCount = $derived(projects.filter((p) => p.title.trim()).length);
  const pendingFiles = $derived(projects.filter((p) => p.title.trim()).reduce((n, p) => n + (p.files?.length ?? 0), 0) + surveyFiles.length);

  const pendingBytes = $derived(
    projects.filter((p) => p.title.trim()).reduce((n, p) => n + (p.files ?? []).reduce((m, x) => m + x.data.byteLength, 0), 0) +
      surveyFiles.reduce((n, x) => n + x.data.byteLength, 0),
  );

  function applyImport(plan: ImportPlan, opts: { append: boolean }) {
    // Each file keeps the visibility of its own import, also when several imports are appended.
    const withVisibility = (x: ImportFile): ImportFile => ({ ...x, visibility: x.visibility ?? plan.visibility });
    const rows: Row[] = includedOptions(plan).map((o) => ({
      key: nextKey++,
      showDescription: !!o.descriptionMd,
      title: o.title.trim(),
      descriptionMd: o.descriptionMd,
      capacity: Number(o.capacity) || 1,
      files: o.files.filter((x) => x.include).map(withVisibility),
    }));
    const filled = projects.filter((p) => p.title.trim() || p.descriptionMd.trim());
    const imported = plan.surveyFiles.filter((x) => x.include).map(withVisibility);
    if (opts.append) {
      projects = [...filled, ...rows];
      surveyFiles = [...surveyFiles, ...imported];
    } else {
      projects = rows;
      surveyFiles = imported;
    }
    // Rows that were replaced no longer upload anything.
    const keep = new Set(['survey', ...projects.map((p) => `p${p.key}`)]);
    for (const k of Object.keys(imageBusy)) if (!keep.has(k)) delete imageBusy[k];
    f = applyManifestSurvey(f, plan.survey);
    if (!f.title.trim() && plan.surveyTitle) f.title = plan.surveyTitle.slice(0, 200);
    importOpen = false;
  }

  /** Uploads the imported attachments; creating the survey already started an admin session. */
  async function uploadPending(c: { slug: string }, submitted: Row[]) {
    uploadFailed = [];
    try {
      const s = await api.get<AdminSurveyDto>(`/api/admin/${c.slug}`);
      const plan: ImportPlan = {
        source: 'manifest',
        visibility: 'both',
        options: submitted.map((p) => ({ ...p, include: true, files: p.files ?? [] })),
        surveyFiles,
        warnings: [],
      };
      uploadFailed = await uploadPlanFiles(c.slug, plan, s.projects.map((p) => p.id), (done, total) => {
        uploadStatus = done < total ? t('import.uploading', { done, total }) : t('import.uploadDone', { n: total });
      });
      if (uploadFailed.length) uploadStatus = null;
    } catch (err) {
      uploadStatus = null;
      uploadFailed = [{ name: '—', code: (err as ApiError).code ?? 'INTERNAL' }];
    }
  }

  /**
   * Uploads the held images that are still referenced and points the descriptions at the uploaded files.
   * Identical images (same bytes) are uploaded once; an image used by a single project only follows that
   * project's visibility.
   */
  async function uploadHeldImages(c: { slug: string }, submitted: Row[]) {
    imagesFailed = [];
    const surveyUrls = new Set(blobUrls(f.descriptionMd));
    const projectUrls = submitted.map((p) => new Set(blobUrls(p.descriptionMd)));
    const urls = [...heldImages.keys()].filter((u) => surveyUrls.has(u) || projectUrls.some((x) => x.has(u)));
    if (!urls.length) return;
    const map = new Map<string, string>();
    try {
      const s = await api.get<AdminSurveyDto>(`/api/admin/${c.slug}`);
      const byHash = new Map<string, string>();
      for (const [n, url] of urls.entries()) {
        uploadStatus = t('markdown.uploadingHeld', { done: n, total: urls.length });
        const file = heldImages.get(url)!;
        const users = projectUrls.flatMap((x, i) => (x.has(url) ? [i] : []));
        const projectId = !surveyUrls.has(url) && users.length === 1 ? (s.projects[users[0]!]?.id ?? null) : null;
        const hash = `${projectId}:${(await fileHash(file).catch(() => null)) ?? url}`;
        try {
          const known = byHash.get(hash);
          const uploaded = known ?? (await uploadImage(c.slug, file, projectId));
          byHash.set(hash, uploaded);
          map.set(url, uploaded);
        } catch (err) {
          imagesFailed.push({ name: file.name, code: (err as ApiError).code ?? 'INTERNAL' });
        }
      }
      uploadStatus = null;
      // The survey was created without the held images; put back the ones that uploaded (failed ones stay out).
      const survey = withUploaded(f.descriptionMd, map);
      if (survey !== withoutHeld(f.descriptionMd)) await api.patch(`/api/admin/${c.slug}`, { rev: s.rev, descriptionMd: survey });
      for (const [i, p] of submitted.entries()) {
        const md = withUploaded(p.descriptionMd, map);
        const id = s.projects[i]?.id;
        if (md !== withoutHeld(p.descriptionMd) && id !== undefined) await api.patch(`/api/admin/${c.slug}/projects/${id}`, { descriptionMd: md });
      }
    } catch (err) {
      uploadStatus = null;
      imagesFailed.push({ name: '—', code: (err as ApiError).code ?? 'INTERNAL' });
    } finally {
      releaseHeldImages();
    }
  }

  /** The text without the locally held images: what is stored when the survey is created. */
  const withoutHeld = (md: string) => removeImages(md, blobUrls(md));
  /** The text with the uploaded images linked; images that could not be uploaded are left out. */
  const withUploaded = (md: string, uploaded: Map<string, string>) => withoutHeld(replaceUrls(md, uploaded));

  function releaseHeldImages() {
    for (const url of heldImages.keys()) URL.revokeObjectURL(url);
    heldImages.clear();
  }
  onDestroy(releaseHeldImages);

  // Leaving while the images and attachments are still uploading would lose them.
  const finishing = $derived(created !== null && busy);
  $effect(() => {
    if (!finishing) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  // Images still being shrunk into the descriptions; creating now would miss them.
  let imageBusy = $state<Record<string, boolean>>({});
  const imagesBusy = $derived(Object.values(imageBusy).some(Boolean));

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (imagesBusy) return;
    error = null;
    fieldErrors = [];
    let payload: ReturnType<typeof surveyPayload>;
    try {
      payload = surveyPayload(f);
    } catch {
      error = t('create.badDate');
      return;
    }
    busy = true;
    try {
      const submitted = projects.filter((p) => p.title.trim());
      created = await api.post('/api/surveys', {
        creationKey,
        turnstileToken,
        ...payload,
        // Images pasted before the survey existed are added once they are uploaded (see uploadHeldImages).
        descriptionMd: withoutHeld(payload.descriptionMd),
        projects: submitted.map((p) => ({ title: p.title, descriptionMd: withoutHeld(p.descriptionMd), capacity: p.capacity })),
      });
      await tick();
      window.scrollTo({ top: 0 });
      if (heldImages.size) await uploadHeldImages(created!, submitted);
      if (pendingFiles) await uploadPending(created!, submitted);
    } catch (err) {
      const ae = err as ApiError;
      error = tError(ae.code);
      if (ae.code === 'VALIDATION' && Array.isArray(ae.details)) {
        fieldErrors = (ae.details as { path: (string | number)[] }[]).map((d) => d.path.join('.'));
      }
      if (turnstileId && window.turnstile) {
        window.turnstile.reset(turnstileId);
        turnstileToken = '';
      }
    } finally {
      busy = false;
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const adminLink = $derived(created ? buildAdminLink(origin, created.slug, created.adminToken) : '');
  const adminLinkWithPin = $derived(created ? buildAdminLink(origin, created.slug, created.adminToken, created.pin) : '');
  const studentLink = $derived(created ? `${origin}/s/${created.slug}#k=${created.studentLinkKey}` : '');
  const resultsLink = $derived(created ? `${origin}/r/${created.slug}#k=${created.resultsLinkKey}` : '');

  function downloadCredentials() {
    if (!created) return;
    downloadText(
      `survey-${created.slug}.txt`,
      [
        `${t('create.doneTitle')} – ${f.title}`,
        '',
        `${t('create.adminLink')}: ${adminLink}`,
        `${t('create.pin')}: ${created.pin}`,
        `${t('create.adminLinkWithPin')}: ${adminLinkWithPin}`,
        '',
        `${t('create.studentLink')}: ${studentLink}`,
        `${t('field.accessCode')}: ${f.accessCode}`,
        '',
        `${t('create.resultsLink')}: ${resultsLink}`,
        f.resultsMode === 'code' ? `${t('field.resultsCode')}: ${f.resultsCode}` : '',
      ].join('\n'),
    );
    saved = true;
  }
  const has = (f: string) => fieldErrors.some((p) => p === f || p.startsWith(f + '.'));
</script>

<svelte:head><title>{t('create.title')} · {t('app.name')}</title></svelte:head>

{#if created}
  <div class="mx-auto max-w-3xl space-y-8">
    <div>
      <h1 class="text-2xl font-semibold text-neutral-900 sm:text-3xl dark:text-white">{t('create.doneTitle')}</h1>
      <p class="mt-1 text-neutral-700 dark:text-neutral-300">{t('create.doneText')}</p>
    </div>
    {#if uploadStatus}<p class="text-sm" role="status">{uploadStatus}</p>{/if}
    {#if imagesFailed.length}
      <div class="alert-error" role="alert">
        <p>{t('markdown.pendingImagesFailed', { n: imagesFailed.length })}</p>
        <ul class="mt-1 list-disc pl-5 text-sm">{#each imagesFailed as x, i (i)}<li>{x.name}: {tError(x.code)}</li>{/each}</ul>
      </div>
    {/if}
    {#if uploadFailed.length}
      <div class="alert-error" role="alert">
        <p>{t('import.uploadFailed', { n: uploadFailed.length })}</p>
        <ul class="mt-1 list-disc pl-5 text-sm">{#each uploadFailed as x, i (i)}<li>{x.name}: {tError(x.code)}</li>{/each}</ul>
      </div>
    {/if}
    <section class="space-y-4 rounded-md border-2 border-amber-500 bg-white p-4 sm:p-6 dark:bg-neutral-900">
      <h2 class="section-title flex items-center gap-2">{t('create.forYou')} <InfoTip label={t('help.adminLink')} text={t('help.adminLinkText')} /></h2>
      <p class="text-neutral-800 dark:text-neutral-200">{t('create.saveWarning')}</p>
      <button class="btn-primary btn-lg" onclick={downloadCredentials}>{t('create.downloadTxt')}</button>
      <CopyField label={t('create.adminLinkWithPin')} value={adminLinkWithPin} secret hint={t('create.adminLinkWithPinHint')} />
      <details class="text-sm">
        <summary class="cursor-pointer text-neutral-600 dark:text-neutral-400">{t('create.separately')}</summary>
        <div class="mt-3 space-y-4">
          <CopyField label={t('create.adminLink')} value={adminLink} secret hint={t('create.adminLinkHint')} />
          <CopyField label={t('create.pin')} value={created.pin} secret />
        </div>
      </details>
    </section>
    <section class="space-y-3">
      <div class="section-head"><h2 class="section-title">{t('create.forStudents')}</h2></div>
      <p class="text-neutral-700 dark:text-neutral-300">{t('create.forStudentsHint')}</p>
      <div class="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <CopyField label={t('create.studentLink')} value={studentLink} />
        <CopyField label={t('field.accessCode')} value={f.accessCode} />
        <CopyField label={t('create.resultsLink')} value={resultsLink} />
        {#if f.resultsMode === 'code'}<CopyField label={t('field.resultsCode')} value={f.resultsCode} />{/if}
      </div>
    </section>
    <div class="space-y-3 border-t border-neutral-300 pt-6 dark:border-neutral-700">
      <label class="flex items-center gap-2">
        <input type="checkbox" bind:checked={saved} class="h-4 w-4" />
        {t('create.confirmSaved')}
      </label>
      <button class="btn-primary btn-lg" disabled={!saved || finishing} onclick={() => goto(`/a/${created!.slug}`)}>{t('create.toDashboard')} →</button>
    </div>
  </div>
{:else}
  <form class="mx-auto max-w-3xl space-y-10" onsubmit={submit} novalidate>
    <div>
      <h1 class="text-2xl font-semibold text-neutral-900 sm:text-3xl dark:text-white">{t('create.title')}</h1>
      <p class="mt-1 text-neutral-600 dark:text-neutral-400">{t('create.subtitle')}</p>
      {#if config?.demo}<p class="mt-2 text-sm text-neutral-600 dark:text-neutral-400">{t('create.demoHint')} <a class="link" href="/demo">{t('create.demoLink')}</a></p>{/if}
    </div>

    <SurveyFields bind:f mode="create" {projectCount} invalid={has} upload={holdImage} bind:busy={imageBusy.survey}>
      {#snippet afterBasics()}
      <section class="space-y-3">
        <div class="section-head">
          <h2 class="section-title">{t('create.projects')}</h2>
          {#if config}<button type="button" class="link" onclick={() => (importOpen = true)}>{t('import.button')}</button>{/if}
        </div>
        <p class="text-neutral-700 dark:text-neutral-300">{t('create.optionsIntro')} <InfoTip label={t('help.capacity')} text={t('help.capacityText')} /></p>
        <ol class="sheet rows">
          {#each projects as p, i (p.key)}
            <li class="px-3 py-3 sm:px-4">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span class="w-6 text-right font-serif text-lg font-semibold text-neutral-400 tabular-nums" aria-hidden="true">{i + 1}</span>
                <input
                  class="input min-w-0 flex-1 sm:min-w-48"
                  placeholder={t('create.optionPlaceholder', { n: i + 1 })}
                  bind:value={p.title}
                  maxlength="200"
                  aria-label={t('field.projectTitle')}
                />
                <label class="flex items-center gap-2 text-sm text-neutral-600 max-sm:order-last max-sm:pl-9 dark:text-neutral-400">
                  {t('field.capacity')}
                  <input type="number" class="input w-20" min="1" max="1000" bind:value={p.capacity} />
                </label>
                <button type="button" class="btn-ghost btn-sm text-neutral-400 hover:text-red-700" onclick={() => removeRow(i)} aria-label={t('create.removeOption', { n: i + 1 })} title={t('common.remove')}>✕</button>
              </div>
              <div class="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 pl-9">
                {#if !p.showDescription}
                  <button type="button" class="link" onclick={() => (p.showDescription = true)}>+ {t('create.addDescription')}</button>
                {/if}
                <button type="button" class="link" onclick={() => pickAttachments(i)}>+ {t('options.addAttachment')}</button>
                {#if p.showDescription}<span class="flex items-center gap-1.5 text-sm text-neutral-500">Markdown <InfoTip label={t('help.markdown')} text={t('help.markdownText')} example={t('help.markdownExample')} after={t('help.markdownAfter')} /></span>{/if}
              </div>
              {#if p.showDescription}
                <MarkdownTextarea
                  class="input mt-2 w-full font-mono sm:ml-9 sm:w-[calc(100%-2.25rem)]"
                  rows={3}
                  placeholder={t('field.projectDescription')}
                  ariaLabel={t('field.projectDescription')}
                  bind:value={p.descriptionMd}
                  upload={holdImage}
                  bind:busy={imageBusy[`p${p.key}`]}
                />
              {/if}
              {#if p.files?.length}
                <ul class="mt-2 space-y-0.5 text-sm sm:ml-9">
                  {#each p.files as file, k (k)}
                    <li class="flex items-center gap-2">
                      <span class="min-w-0 truncate text-neutral-700 dark:text-neutral-300">{file.name}</span>
                      <span class="text-neutral-500">· {formatBytes(file.data.byteLength)}</span>
                      <button type="button" class="link !text-red-700 dark:!text-red-400" onclick={() => (p.files = p.files!.filter((_, x) => x !== k))}>{t('common.remove')}</button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </li>
          {/each}
        </ol>
        <input bind:this={attachInput} type="file" multiple class="hidden" onchange={onAttach} aria-label={t('options.addAttachment')} />
        {#if attachWarning}<p class="alert-warn">{attachWarning}</p>{/if}
        <div class="flex flex-wrap items-center gap-4">
          <button type="button" class="btn-secondary" onclick={() => projects.push(emptyRow())}>+ {t('create.addProject')}</button>
          <span class="text-sm text-neutral-500">{t('create.projectsLater')}</span>
        </div>
        {#if pendingFiles}<p class="hint">{t('import.pendingFiles', { n: pendingFiles })}</p>{/if}
      </section>
      {/snippet}
    </SurveyFields>

    <section class="space-y-4 border-t border-neutral-300 pt-6 dark:border-neutral-700">
      {#if config?.creationKeyRequired}
        <div>
          <label class="label" for="ck">{t('field.creationKey')}</label>
          <input id="ck" type="password" class="input max-w-sm" bind:value={creationKey} autocomplete="off" />
          <p class="hint">{t('field.creationKeyHint')}</p>
        </div>
      {/if}
      {#if config?.turnstileSiteKey}<div bind:this={turnstileEl}></div>{/if}
      {#if error}<p class="alert-error" role="alert">{error}{#if fieldErrors.length} ({fieldErrors.join(', ')}){/if}</p>{/if}
      <button class="btn-primary btn-lg max-sm:w-full" disabled={busy || imagesBusy || !f.title.trim() || (!!config?.turnstileSiteKey && !turnstileToken)}>
        {busy ? t('common.saving') : t('create.submit')}
      </button>
      <p class="hint">{t('legal.createHint')} <a class="underline underline-offset-2" href="/datenschutz" target="_blank" rel="noopener">{t('legal.privacy')}</a></p>
    </section>
  </form>
{/if}

{#if config}
  <ImportDialog
    bind:open={importOpen}
    limits={config.limits}
    existing={{ projects: projectCount, files: pendingFiles, bytes: pendingBytes }}
    replaceable
    onapply={applyImport}
  />
{/if}
