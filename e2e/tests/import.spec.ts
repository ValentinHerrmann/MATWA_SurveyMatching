import { strToU8, zipSync } from 'fflate';
import { expect, test } from '@playwright/test';

const CREATION_KEY = process.env.E2E_CREATION_KEY ?? 'e2e-creation-key-123';
const PDF = strToU8('%PDF-1.4\n%e2e\n');

test('create a survey from an Artemis-style ZIP and add options from a Moodle-style ZIP', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // Artemis: flat ZIP, one option per file.
  const artemis = zipSync({
    'Abgabe_Lastenheft-nilssamuel-12153513.pdf': PDF,
    'Abgabe_Lastenheft-annamaria-12153514.pdf': PDF,
  });
  await page.goto('/new');
  await page.getByLabel('Title', { exact: true }).fill('Imported survey');
  await page.getByRole('button', { name: 'Import from file' }).click();
  await page.getByLabel('Choose file').setInputFiles({ name: 'artemis.zip', mimeType: 'application/zip', buffer: Buffer.from(artemis) });
  await expect(page.getByText('Plain files detected')).toBeVisible();
  await page.getByRole('button', { name: 'Apply 2 options' }).click();
  await expect(page.getByRole('textbox', { name: 'Option title' })).toHaveCount(2);
  await expect(page.getByRole('textbox', { name: 'Option title' }).first()).toHaveValue('annamaria');
  await expect(page.getByText('2 files will be uploaded after the survey is created.')).toBeVisible();

  await page.getByLabel('Creation key').fill(CREATION_KEY);
  await page.getByRole('button', { name: 'Create survey' }).click();
  await expect(page.getByText('All 2 files were uploaded.')).toBeVisible();
  await page.getByLabel('I have saved my access details.').check();
  await page.getByRole('button', { name: 'Go to dashboard' }).click();

  const nav = page.getByRole('navigation', { name: 'Sections' });
  await nav.getByRole('link', { name: /Options/ }).click();
  /** Attachments column of an option's row in the options table. */
  const files = (title: string) => page.getByRole('row').filter({ hasText: title }).getByRole('cell').nth(3);
  await expect(files('annamaria')).toHaveText('Files: 1');
  await expect(files('nilssamuel')).toHaveText('Files: 1');

  // Moodle: folder ZIP, one option per subfolder, added to the existing survey.
  const moodle = zipSync({
    'Themen/Topic C/brief.pdf': PDF,
    'Themen/Topic C/description.md': strToU8('About **C**'),
    'Themen/Topic D/a.pdf': PDF,
    'Themen/Topic D/b.pdf': PDF,
  });
  await page.getByRole('button', { name: 'Import from file' }).click();
  await page.getByLabel('Choose file').setInputFiles({ name: 'moodle.zip', mimeType: 'application/zip', buffer: Buffer.from(moodle) });
  await expect(page.getByText('Folder structure detected')).toBeVisible();
  await page.getByRole('button', { name: 'Apply 2 options' }).click();
  await expect(page.getByRole('button', { name: 'Topic D', exact: true })).toBeVisible();
  await expect(files('Topic D')).toHaveText('Files: 2');
  await expect(files('Topic C')).toHaveText('Files: 1');
  expect(errors).toEqual([]);
});
