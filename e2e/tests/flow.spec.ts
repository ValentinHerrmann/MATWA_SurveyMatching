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

async function createSurvey(page: Page, title: string, projects: [string, number][]): Promise<Created> {
  await page.goto('/new');
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Description', { exact: true }).fill('Rank the **projects** you like.\n\n- one\n- two');
  for (let i = 0; i < projects.length; i++) {
    if (i > 0) await page.getByRole('button', { name: '+ Add project' }).click();
    await page.getByRole('textbox', { name: 'Project title' }).nth(i).fill(projects[i]![0]);
    await page.getByRole('spinbutton').nth(i).fill(String(projects[i]![1]));
  }
  await page.getByLabel('Minimum number of choices').fill('1');
  await page.getByLabel('Maximum number of choices').fill('2');
  const accessCode = await page.getByLabel('Access code').inputValue();
  const resultsCode = await page.getByLabel('Results code').inputValue();
  await page.getByLabel('Creation key').fill(CREATION_KEY);
  await shot(page, 'create-form');
  await page.getByRole('button', { name: 'Create survey' }).click();
  await expect(page.getByRole('heading', { name: 'Survey created' })).toBeVisible();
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
  const taken = page.getByText('There is already a submission for this name');
  await expect(thanks.or(taken)).toBeVisible();
  const ok = await thanks.isVisible();
  expect(errors).toEqual([]);
  await ctx.close();
  return ok;
}

test('creator, students, matching (paste fallback), publish and results', async ({ page, browser }) => {
  const errors = watchConsole(page);
  const c = await createSurvey(page, 'Seminar Winter 2026', [
    ['Robotics', 1],
    ['Compilers', 1],
    ['Databases', 1],
  ]);

  // The fragment token logs us in via the creation cookie already; the dashboard must not keep the token in the URL.
  await page.getByLabel('I have saved the admin link and PIN.').check();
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

  await admin.getByRole('button', { name: 'Open survey' }).click();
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

  // The submissions section lists both.
  const nav = admin.getByRole('navigation', { name: 'Sections' });
  await nav.getByRole('link', { name: /^Submissions/ }).click();
  await expect(admin.getByRole('button', { name: 'Ada Lovelace' })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Alan Turing' })).toBeVisible();
  await shot(admin, 'admin-submissions');

  // Close, then match using the paste fallback (deterministic; no external network needed).
  await nav.getByRole('link', { name: 'Overview' }).click();
  await admin.getByRole('button', { name: 'Close survey' }).click();
  await admin.getByRole('button', { name: 'Go to matching' }).click();
  await admin.getByRole('button', { name: 'Build instance' }).click();
  await admin.getByRole('button', { name: 'Show instance' }).click();
  const instanceText = await admin.locator('pre').first().textContent();
  expect(instanceText).toMatch(/^2 3 1\n/);
  await admin.getByRole('button', { name: 'Paste result manually' }).click();
  // Student 1 -> project 1 (Robotics); Student 2 -> project 3 (Databases) or project 2 (Compilers), always within their ranking.
  const lines = instanceText!.trim().split('\n');
  const prefs = (i: number) => lines[i]!.split(':')[1]!.trim().split(/\s+/).map(Number);
  const [s1, s2] = [prefs(1), prefs(2)];
  const matching = `Student 1 matched with project ${s1[0]}, supervised by Lecturer 1\nStudent 2 matched with project ${s2.find((p) => p !== s1[0])}, supervised by Lecturer 1`;
  await admin.getByLabel('Algorithm').fill('Hand-made');
  await admin.getByRole('textbox').last().fill(matching);
  await admin.getByRole('button', { name: 'Save' }).click();
  await expect(admin.getByText('1 allocations stored.')).toBeVisible();
  await shot(admin, 'admin-matching');
  await admin.getByRole('button', { name: /Compare and publish allocations/ }).click();
  await expect(admin.getByText('#1 · Hand-made')).toBeVisible();
  await shot(admin, 'admin-results');

  admin.once('dialog', (d) => d.accept());
  await admin.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(admin.getByText(/^Published on/)).toBeVisible();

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
  await creator.getByLabel('I have saved the admin link and PIN.').check();
  await creator.getByRole('button', { name: 'Go to dashboard' }).click();
  await creator.getByRole('button', { name: 'Open survey' }).click();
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
  await page.getByLabel('I have saved the admin link and PIN.').check();
  await page.getByRole('button', { name: 'Go to dashboard' }).click();
  await page.getByRole('button', { name: 'Open survey' }).click();
  await expect(page.getByRole('button', { name: 'Close survey' })).toBeVisible();
  for (const [name, picks] of [
    ['Stud One', ['P1', 'P2']],
    ['Stud Two', ['P1']],
    ['Stud Three', ['P2', 'P1']],
  ] as const) {
    expect(await studentSubmit(browser, c, name, [...picks])).toBe(true);
  }
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /^Matching/ }).click();
  await page.getByRole('button', { name: 'Build instance' }).click();
  await page.getByRole('button', { name: 'Check instance' }).click();
  await expect(page.getByText('Algorithms', { exact: true })).toBeVisible({ timeout: 60_000 });
  const n = await page.locator('fieldset input[type=checkbox]').count();
  expect(n).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Run selected' }).click();
  await expect(page.getByRole('button', { name: 'Run selected' })).toBeEnabled({ timeout: 240_000 });
  await expect(page.getByText(/^✓ Done$/)).toHaveCount(n);
  await expect(page.getByText(`${n} allocations stored.`)).toBeVisible();
  await shot(page, 'admin-matching-live');
  expect(errors).toEqual([]);
});
