import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const CREATION_KEY = process.env.E2E_CREATION_KEY ?? 'e2e-creation-key-123';
const PROJECTS = ['Robotics', 'Compilers', 'Databases', 'Networks', 'Graphics', 'Security'];

test('imports 120 submissions, handles problems, bulk actions and exports', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto('/new');
  await page.getByLabel('Title', { exact: true }).fill('Large course');
  for (let i = 0; i < PROJECTS.length; i++) {
    if (i > 0) await page.getByRole('button', { name: '+ Add project' }).click();
    await page.getByRole('textbox', { name: 'Project title' }).nth(i).fill(PROJECTS[i]!);
    await page.getByRole('spinbutton').nth(i).fill('25');
  }
  await page.getByLabel('Creation key').fill(CREATION_KEY);
  await page.getByRole('button', { name: 'Create survey' }).click();
  await page.getByLabel('I have saved the admin link and PIN.').check();
  await page.getByRole('button', { name: 'Go to dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Large course' })).toBeVisible();

  // 120 valid rows (one with a project number, one with an unknown title) plus a duplicate name.
  const rows = ['Name;Comment;Choice 1;Choice 2;Choice 3'];
  for (let i = 1; i <= 120; i++) {
    const p = (k: number) => PROJECTS[(i + k) % PROJECTS.length]!;
    rows.push(`Student ${String(i).padStart(3, '0')};${i % 10 === 0 ? 'note' : ''};${p(0)};${p(1)};${i === 7 ? 'Physics' : i === 8 ? '1' : p(2)}`);
  }
  rows.push('student 001;;Robotics;;');
  const nav = page.getByRole('navigation', { name: 'Sections' });
  await nav.getByRole('link', { name: /^Submissions/ }).click();
  await page.getByRole('button', { name: 'Import submissions' }).click();
  await page.getByLabel('… or paste rows here').fill(rows.join('\n'));
  await expect(page.getByText('119 will be imported · 0 skipped · 2 with errors')).toBeVisible();
  await page.getByLabel('Physics').selectOption({ label: 'Security' });
  await expect(page.getByText('120 will be imported · 0 skipped · 1 with errors')).toBeVisible();
  await page.getByRole('button', { name: 'Import 120' }).click();
  await expect(page.getByText('Import finished: 120 new, 0 updated, 0 skipped.')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();

  await expect(page.getByText('120 submissions').first()).toBeVisible();
  await expect(nav.getByRole('link', { name: /^Submissions/ })).toContainText('120');

  // Filter, select and unlock in bulk.
  await page.getByLabel('Search …').fill('Student 01');
  await expect(page.getByText('10 of 120')).toBeVisible();
  await page.getByLabel('Select all shown').check();
  await expect(page.getByText('10 selected', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.locator('td .badge', { hasText: 'Unlocked' })).toHaveCount(10);
  await expect(nav.getByText('10 unlocked')).toBeAttached();

  // Export round trip: the CSV export contains every person and re-reads without errors.
  await page.getByLabel('Search …').fill('');
  await page.locator('summary', { hasText: 'Export' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Submissions as CSV (Excel)' }).click()]);
  const csv = readFileSync((await download.path())!, 'utf8');
  expect(csv.trim().split(/\r\n/)).toHaveLength(121);
  expect(csv).toContain('Student 007;;Compilers;Databases;Security');
  expect(csv).toContain('Student 008;;Databases;Networks;Robotics');
  await page.getByRole('button', { name: 'Import submissions' }).click();
  await page.getByLabel('… or paste rows here').fill(csv);
  await expect(page.getByText('0 will be imported · 120 skipped · 0 with errors')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Overview shows the demand table.
  await nav.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('heading', { name: 'Demand per project' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('imprint and privacy pages', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.getByRole('link', { name: 'Imprint' }).click();
  await expect(page.getByRole('heading', { name: 'Imprint' })).toBeVisible();
  await expect(page.getByText('Arcisstraße 21')).toBeVisible();
  await page.getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy notice' })).toBeVisible();
  await page.getByRole('button', { name: 'DE', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Datenschutzerklärung' })).toBeVisible();
});
