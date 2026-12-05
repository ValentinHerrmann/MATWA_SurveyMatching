import { expect, test, type Page } from '@playwright/test';

/** The server seeds the demo shortly after startup; wait until the home page offers it. */
async function openHome(page: Page) {
  await expect(async () => {
    await page.goto('/');
    await expect(page.getByTestId('home-demo')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
}

test('the read-only demo shows every step and saves nothing', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await openHome(page);
  await page.getByTestId('home-demo').click();
  const banner = page.getByTestId('demo-banner');
  await expect(banner).toContainText('Example survey – read-only');
  await expect(page.getByRole('heading', { name: /Project days – choose your workshop/ })).toBeVisible();
  // The token and PIN do not stay in the address bar.
  expect(page.url()).not.toContain('#t=');
  await expect(page.getByText('28 answers').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close survey' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Import answers' })).toHaveCount(0);

  // Allocate: stored results, one recommended, alternatives folded away, nothing can be calculated or published.
  const nav = page.getByRole('navigation', { name: 'Sections' });
  await nav.getByRole('link', { name: /Allocate/ }).click();
  await expect(page.getByText('Recommended', { exact: true })).toBeVisible();
  await expect(page.getByText('Most first choices', { exact: true })).toBeVisible();
  await expect(page.getByText('14 of 28 get their first choice')).toBeVisible();
  await expect(page.getByTestId('alloc-origin').filter({ hasText: 'MATWA: Greedy' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recalculate' })).toBeDisabled();
  await page.getByRole('button', { name: /Show 4 more alternatives/ }).click();
  for (const name of ['Nobody far down their list', 'Best on average', 'Lottery order (1)', 'Lottery order (2)']) await expect(page.getByText(name, { exact: true })).toBeVisible();
  // Both stable variants come out the same here, and the page says so.
  await expect(page.getByText('Same allocation as “Lottery order (1)”.')).toBeVisible();
  await expect(page.getByText(/^Based on “Most first choices”/)).toBeVisible();
  await expect(page.getByText('3 without a place').first()).toBeVisible();
  for (const b of await page.getByRole('button', { name: 'Close survey and publish' }).all()) await expect(b).toBeDisabled();

  // Options can be opened, not edited; settings are read-only.
  await nav.getByRole('link', { name: /Options/ }).click();
  await page.getByRole('button', { name: 'Robotics with Lego', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img', { name: 'Robotics with Lego' })).toBeVisible();
  await expect(dialog.getByLabel('Option title')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await dialog.getByText('Close', { exact: true }).click();
  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText('In the demo, the settings can only be viewed.')).toBeVisible();
  await expect(page.getByLabel('Title', { exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Delete survey' })).toBeDisabled();

  // The student view (opened from the teacher view, so already unlocked): choose, "send" – still 28 answers.
  const studentPromise = context.waitForEvent('page');
  await banner.getByRole('link', { name: /Try it as a student/ }).click();
  const student = await studentPromise;
  await expect(student.getByTestId('demo-banner')).toBeVisible();
  await student.getByLabel('Name', { exact: true }).fill('Demo visitor');
  const add = student.getByRole('button', { name: /^Add/ });
  await add.first().click();
  await add.first().click();
  await student.getByRole('button', { name: 'Review & submit' }).click();
  await student.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(student.getByTestId('demo-not-saved')).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('demo-banner')).toBeVisible();
  await page.getByRole('link', { name: /Collect answers/ }).click();
  await expect(page.getByText('28 answers').first()).toBeVisible();
  expect(errors).toEqual([]);
});
