import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

const CREATION_KEY = process.env.E2E_CREATION_KEY ?? 'e2e-creation-key-123';
const SHOTS = resolve(import.meta.dirname, '../screenshots');
mkdirSync(SHOTS, { recursive: true });

/** Fail the test on any console error (CSP violations, Svelte runtime errors, ...). */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

/** Documentation screenshots, not assertions: Chromium in CI occasionally fails to capture one. */
async function shot(page: Page, name: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
      return;
    } catch (e) {
      if (attempt === 2) return console.warn(`screenshot '${name}' skipped: ${String(e)}`);
      await page.waitForTimeout(250);
    }
  }
}

interface Created {
  slug: string;
  adminLink: string;
  adminLinkWithPin: string;
  pin: string;
  accessCode: string;
  resultsCode: string;
  /** Full links including the #k= key; the slug alone no longer unlocks anything. */
  studentPath: string;
  resultsPath: string;
}

/** The form starts with three empty option rows; more are added as needed, empty ones are ignored. */
export async function fillOptions(page: Page, options: [string, number][]) {
  for (let i = 0; i < options.length; i++) {
    if (i >= 3) await page.getByRole('button', { name: '+ Add option' }).click();
    await page.getByRole('textbox', { name: 'Option title' }).nth(i).fill(options[i]![0]);
    await page.getByRole('spinbutton').nth(i).fill(String(options[i]![1]));
  }
}

async function createSurvey(
  page: Page,
  title: string,
  projects: [string, number][],
  attach?: { option: number; name: string; text: string },
): Promise<Created> {
  await page.goto('/new');
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Description', { exact: true }).fill('Rank the **projects** you like.\n\n- one\n- two');
  await expect(page.getByRole('textbox', { name: 'Option title' })).toHaveCount(3);
  // Details that need explaining are behind an (i): Markdown, for example.
  await page.getByRole('button', { name: 'What is Markdown?' }).first().click();
  await expect(page.getByRole('note')).toContainText('**bold**');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('note')).toHaveCount(0);
  await fillOptions(page, projects);
  if (attach) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '+ Attach file' }).nth(attach.option).click()]);
    await chooser.setFiles({ name: attach.name, mimeType: 'text/markdown', buffer: Buffer.from(attach.text) });
    await expect(page.getByText(attach.name)).toBeVisible();
  }
  await page.getByLabel('Minimum number of choices').fill('1');
  await page.getByLabel('Maximum number of choices').fill('2');
  const accessCode = await page.getByLabel('Access code', { exact: true }).inputValue();
  const resultsCode = await page.getByLabel('Results code').inputValue();
  await page.getByLabel('Creation key').fill(CREATION_KEY);
  await shot(page, 'create-form');
  await page.getByRole('button', { name: 'Create survey' }).click();
  await expect(page.getByRole('heading', { name: 'Survey created' })).toBeVisible();
  if (attach) await expect(page.getByText('All 1 files were uploaded.')).toBeVisible();
  await page.getByText('Show link and PIN separately').click();
  await page.getByRole('button', { name: 'Show' }).first().click();
  await page.getByRole('button', { name: 'Show' }).first().click();
  await page.getByRole('button', { name: 'Show' }).first().click();
  const adminLink = await page.getByRole('textbox', { name: 'Admin link', exact: true }).inputValue();
  const adminLinkWithPin = await page.getByRole('textbox', { name: 'Admin link with PIN' }).inputValue();
  const pin = await page.getByRole('textbox', { name: 'PIN', exact: true }).inputValue();
  const slug = /\/a\/([^#]+)#t=/.exec(adminLink)![1]!;
  expect(adminLinkWithPin).toBe(`${adminLink}&p=${pin}`);
  const toPath = (u: string) => {
    const url = new URL(u);
    return url.pathname + url.hash;
  };
  const studentLink = toPath(await page.getByRole('textbox', { name: 'Survey link' }).inputValue());
  const resultsLink = toPath(await page.getByRole('textbox', { name: 'Results link' }).inputValue());
  expect(studentLink).toMatch(/#k=[\w-]{43}$/);
  expect(resultsLink).toMatch(/#k=[\w-]{43}$/);
  return { slug, adminLink, adminLinkWithPin, pin, accessCode, resultsCode, studentPath: studentLink, resultsPath: resultsLink };
}

async function studentSubmit(browser: Browser, c: Created, name: string, picks: string[]) {
  const ctx = await browser.newContext({ locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = watchConsole(page);
  await page.goto(c.studentPath);
  await page.getByLabel('Access code').fill(c.accessCode);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  for (const p of picks) await page.getByRole('button', { name: `Add “${p}”` }).click();
  await page.getByRole('button', { name: 'Review & submit' }).click();
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  const thanks = page.getByText(`Thank you, ${name.trim()}!`);
  const taken = page.getByText('There is already an answer for this name');
  await expect(thanks.or(taken)).toBeVisible();
  const ok = await thanks.isVisible();
  expect(errors).toEqual([]);
  await ctx.close();
  return ok;
}

/** Builds the MATWA input in the advanced tools and pastes a greedy allocation (first free choice, one place each). */
async function pasteGreedy(admin: Page, name: string, students: number) {
  const advanced = admin.getByText('Advanced: MATWA tools');
  if (!(await admin.getByRole('button', { name: /Build instance|Rebuild/ }).isVisible())) await advanced.click();
  await admin.getByRole('button', { name: /Build instance|Rebuild/ }).click();
  const show = admin.getByRole('button', { name: 'Show instance' });
  await expect(show.or(admin.getByRole('button', { name: 'Hide', exact: true }))).toBeVisible();
  if (await show.isVisible()) await show.click();
  await expect(admin.locator('pre').first()).toHaveText(new RegExp(`^${students} 3 1\\n`));
  const instanceText = (await admin.locator('pre').first().textContent())!;
  const lines = instanceText.trim().split('\n');
  const n = Number(lines[0]!.split(' ')[0]);
  const used = new Set<number>();
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    const prefs = lines[i]!.split(':')[1]!.trim().split(/\s+/).map(Number);
    const p = prefs.find((x) => !used.has(x));
    if (p === undefined) continue;
    used.add(p);
    out.push(`Student ${i} matched with project ${p}, supervised by Lecturer 1`);
  }
  await admin.getByRole('button', { name: 'Paste result manually' }).click();
  await admin.getByLabel('Algorithm').fill(name);
  await admin.getByRole('dialog').getByRole('textbox').last().fill(out.join('\n'));
  await admin.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(admin.getByRole('dialog')).toBeHidden();
}

test('creator, students, matching (paste fallback), publish and results', async ({ page, browser }) => {
  const errors = watchConsole(page);
  const c = await createSurvey(
    page,
    'Seminar Winter 2026',
    [
      ['Robotics', 1],
      ['Compilers', 1],
      ['Databases', 1],
    ],
    { option: 0, name: 'robotics.md', text: '# Robotics\n\nBuild a robot.' },
  );

  // The fragment token logs us in via the creation cookie already; the dashboard must not keep the token in the URL.
  await page.getByLabel('I have saved my access details.').check();
  await page.getByRole('button', { name: 'Go to dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Seminar Winter 2026' })).toBeVisible();
  await expect(page).not.toHaveURL(/#t=/);

  // A fresh browser must log in with link + PIN.
  const adminCtx = await browser.newContext({ locale: 'en-US' });
  const admin = await adminCtx.newPage();
  const adminErrors = watchConsole(admin);
  await admin.goto(c.adminLink);
  await expect(admin.getByText('Admin link detected')).toBeVisible();
  await expect(admin).not.toHaveURL(/#t=/);
  await admin.getByLabel('PIN').fill('000000');
  await admin.getByRole('button', { name: 'Sign in' }).click();
  await expect(admin.getByText(/Wrong credentials/)).toBeVisible();
  await admin.goto(c.adminLink);
  await admin.getByLabel('PIN').fill(c.pin);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  await expect(admin.getByRole('heading', { name: 'Seminar Winter 2026' })).toBeVisible();

  // The link with the PIN signs in directly and leaves neither secret in the URL.
  const pinCtx = await browser.newContext({ locale: 'en-US' });
  const pinPage = await pinCtx.newPage();
  await pinPage.goto(c.adminLinkWithPin);
  await expect(pinPage.getByRole('heading', { name: 'Seminar Winter 2026' })).toBeVisible();
  await expect(pinPage).not.toHaveURL(/#/);
  await pinCtx.close();

  // Students cannot submit while in draft.
  const draftCtx = await browser.newContext({ locale: 'en-US' });
  const draft = await draftCtx.newPage();
  await draft.goto(c.studentPath);
  await draft.getByLabel('Access code').fill(c.accessCode);
  await draft.getByRole('button', { name: 'Continue' }).click();
  await expect(draft.getByText('This survey is not open yet.')).toBeVisible();
  await draftCtx.close();

  await admin.getByRole('button', { name: 'Start survey' }).click();
  await expect(admin.getByRole('button', { name: 'Close survey' })).toBeVisible();
  await shot(admin, 'admin-overview');

  // Wrong access code is rejected.
  const badCtx = await browser.newContext({ locale: 'en-US' });
  const bad = await badCtx.newPage();
  await bad.goto(c.studentPath);
  await bad.getByLabel('Access code').fill('WRONGCODE');
  await bad.getByRole('button', { name: 'Continue' }).click();
  await expect(bad.getByText('Wrong credentials.')).toBeVisible();
  // Without the #k= key the code alone is useless: no code field, just a hint.
  await bad.goto('about:blank');
  await bad.goto(`/s/${c.slug}`);
  await expect(bad.getByText('This link is incomplete')).toBeVisible();
  await expect(bad.getByLabel('Access code')).toHaveCount(0);
  await badCtx.close();

  expect(await studentSubmit(browser, c, 'Ada Lovelace', ['Robotics', 'Compilers'])).toBe(true);
  expect(await studentSubmit(browser, c, 'Alan Turing', ['Robotics', 'Databases'])).toBe(true);
  // Same name modulo case/whitespace is rejected.
  expect(await studentSubmit(browser, c, '  ada   LOVELACE ', ['Databases'])).toBe(false);

  // Step 2 (collect) lists both answers.
  const nav = admin.getByRole('navigation', { name: 'Sections' });
  await nav.getByRole('link', { name: /Collect answers/ }).click();
  await expect(admin.getByRole('button', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Alan Turing' })).toBeVisible();
  await shot(admin, 'admin-collect');

  // The attachment picked on the creation page arrived with its option.
  await nav.getByRole('link', { name: /Options/ }).click();
  await expect(admin.getByRole('row').filter({ hasText: 'Robotics' }).getByRole('button', { name: 'Files: 1' })).toBeVisible();
  await shot(admin, 'admin-options');

  // An interim allocation while the survey is still open (paste fallback: deterministic, no external network).
  await nav.getByRole('link', { name: /Allocate/ }).click();
  await expect(admin.getByText(/The survey is still running/)).toBeVisible();
  await pasteGreedy(admin, 'Hand-made', 2);
  // Alternatives are named by what they optimise; the name given when pasting is shown as a detail.
  const results = admin.getByText(/^Pasted result/);
  await expect(admin.getByTestId('alloc-origin')).toContainText('Pasted by hand · Hand-made');
  await expect(results).toHaveCount(1);
  await expect(admin.getByText('Recommended', { exact: true })).toBeVisible();

  // A new answer makes it outdated, but it is kept.
  expect(await studentSubmit(browser, c, 'Grace Hopper', ['Databases'])).toBe(true);
  await nav.getByRole('link', { name: /Allocate/ }).click();
  await expect(admin.getByText(/Outdated: since this calculation, answers have been added or changed \(1\)/)).toBeVisible();
  await expect(results).toHaveCount(1);
  await shot(admin, 'admin-allocate-outdated');

  // Recalculate (again by pasting); the new result is recommended.
  await pasteGreedy(admin, 'Hand-made 2', 3);
  await expect(admin.getByText('Recommended', { exact: true })).toBeVisible();
  await expect(admin.getByRole('button', { name: /Show 1 more alternatives/ })).toBeVisible();
  await shot(admin, 'admin-allocate');

  // Both perspectives on the result.
  await admin.getByRole('button', { name: 'View list' }).first().click();
  const dialog = admin.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'By option' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByRole('heading', { name: 'Robotics' })).toBeVisible();
  await expect(dialog.getByText('Grace Hopper')).toBeVisible();
  await shot(admin, 'admin-allocation-by-option');
  await dialog.getByRole('button', { name: 'By person' }).click();
  // The lottery order decides who goes first, but Ada always gets one of her two choices.
  await expect(dialog.getByRole('row').filter({ hasText: 'Ada Lovelace' }).getByRole('cell').nth(1)).toHaveText(/^(Robotics|Compilers)$/);
  await dialog.getByRole('button', { name: 'Close' }).click();

  // Publishing from an open survey closes it first.
  admin.once('dialog', (d) => d.accept());
  await admin.getByRole('button', { name: 'Close survey and publish' }).first().click();
  await expect(admin.getByText(/The allocation has been published since/)).toBeVisible();
  await expect(admin.getByRole('heading', { name: 'Published allocation' })).toBeVisible();
  await shot(admin, 'admin-publish');

  // Results page requires the results code.
  const resCtx = await browser.newContext({ locale: 'en-US' });
  const res = await resCtx.newPage();
  const resErrors = watchConsole(res);
  await res.goto(c.resultsPath);
  await res.getByLabel('Results code').fill(c.resultsCode);
  await res.getByRole('button', { name: 'Show results' }).click();
  await expect(res.getByRole('heading', { name: 'Seminar Winter 2026' })).toBeVisible();
  await res.getByLabel('Find yourself').fill('ada');
  await expect(res.getByText(/^Assigned: /)).toBeVisible();
  await shot(res, 'results');
  await resCtx.close();

  expect(errors).toEqual([]);
  expect(adminErrors).toEqual([]);
  expect(resErrors).toEqual([]);
  await adminCtx.close();
});

test('German UI and language switch', async ({ browser }) => {
  const ctx = await browser.newContext({ locale: 'de-DE' });
  const page = await ctx.newPage();
  const errors = watchConsole(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Neue Umfrage erstellen' })).toBeVisible();
  await shot(page, 'home-de');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Create a survey' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('link', { name: 'Create a survey' })).toBeVisible();
  expect(errors).toEqual([]);
  await ctx.close();
});

test('mobile ranking with buttons @mobile', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'mobile', 'mobile project only');
  const desk = await browser.newContext({ locale: 'en-US' });
  const creator = await desk.newPage();
  const c = await createSurvey(creator, 'Mobile test', [
    ['Alpha', 2],
    ['Beta', 2],
    ['Gamma', 2],
  ]);
  await creator.getByLabel('I have saved my access details.').check();
  await creator.getByRole('button', { name: 'Go to dashboard' }).click();
  await creator.getByRole('button', { name: 'Start survey' }).click();
  await expect(creator.getByRole('button', { name: 'Close survey' })).toBeVisible();
  await desk.close();

  const errors = watchConsole(page);
  await page.goto(c.studentPath);
  await page.getByLabel('Access code').fill(c.accessCode);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Grace Hopper');
  await page.getByRole('button', { name: 'Add “Alpha”' }).click();
  await page.getByRole('button', { name: 'Add “Gamma”' }).click();
  // Max is 2: the remaining add button is disabled.
  await expect(page.getByRole('button', { name: 'Add “Beta”' })).toBeDisabled();
  await page.getByRole('button', { name: 'Move “Gamma” up' }).click();
  const ranked = page.getByRole('list', { name: 'Your ranking' });
  await expect(ranked.getByRole('listitem').first()).toContainText('Gamma');
  await page.waitForTimeout(400); // let the reorder animation settle for the screenshot
  await shot(page, 'mobile-ranking');
  await page.getByRole('button', { name: 'Review & submit' }).click();
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(page.getByText('Thank you, Grace Hopper!')).toBeVisible();
  const receipt = page.locator('ol li');
  await expect(receipt.first()).toContainText('Gamma');
  expect(errors).toEqual([]);
});

test('live MATWS run from the browser (set E2E_MATWS=1)', async ({ page, browser }) => {
  test.skip(!process.env.E2E_MATWS, 'needs network access to matws.optimalmatching.com');
  const errors = watchConsole(page);
  const c = await createSurvey(page, 'Live MATWS', [
    ['P1', 1],
    ['P2', 2],
  ]);
  await page.getByLabel('I have saved my access details.').check();
  await page.getByRole('button', { name: 'Go to dashboard' }).click();
  await page.getByRole('button', { name: 'Start survey' }).click();
  await expect(page.getByRole('button', { name: 'Close survey' })).toBeVisible();
  for (const [name, picks] of [
    ['Stud One', ['P1', 'P2']],
    ['Stud Two', ['P1']],
    ['Stud Three', ['P2', 'P1']],
  ] as const) {
    expect(await studentSubmit(browser, c, name, [...picks])).toBe(true);
  }
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /Allocate/ }).click();
  await page.getByRole('button', { name: 'Calculate allocation' }).click();
  await expect(page.getByRole('button', { name: 'Recalculate' })).toBeEnabled({ timeout: 240_000 });
  await expect(page.getByText('Recommended', { exact: true })).toBeVisible();
  await shot(page, 'admin-matching-live');
  expect(errors).toEqual([]);
});
