/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from '@playwright/test';

const CREATION_KEY = process.env.E2E_CREATION_KEY ?? 'e2e-creation-key-123';
// 1x1 red PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

/** Simulates Ctrl+V of a screenshot (clipboard file named "image.png") or dropping a file. */
async function sendImage(target: Locator, how: 'paste' | 'drop', name = 'image.png') {
  await target.evaluate(
    (el, { b64, how, name }) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], name, { type: 'image/png' }));
      if (how === 'paste') el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      else {
        el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }
    },
    { b64: PNG_B64, how, name },
  );
}

async function expectImageLoads(page: Page, scope: Locator) {
  const img = scope.locator('img[src^="/api/files/"]').first();
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1);
  const res = await page.request.get((await img.getAttribute('src'))!);
  expect(res.headers()['content-type']).toBe('image/png');
}

test('images can be pasted and dropped into Markdown descriptions', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // Before the survey exists the image is held locally (blob:) and uploaded after creating.
  await page.goto('/new');
  await page.getByLabel('Title', { exact: true }).fill('Images');
  const desc = page.getByLabel('Description', { exact: true });
  await desc.fill('Intro');
  await sendImage(desc, 'paste');
  await expect(desc).toHaveValue(/^Intro\n!\[bild-\d{8}-\d{6}\]\(blob:/);
  await page.getByRole('textbox', { name: 'Project title' }).fill('Robotics');
  await sendImage(page.getByRole('textbox', { name: 'Description (optional, Markdown)' }), 'drop', 'Lageplan.png');
  await expect(page.getByRole('textbox', { name: 'Description (optional, Markdown)' })).toHaveValue(/^!\[Lageplan\]\(blob:/);
  await page.getByLabel('Creation key').fill(CREATION_KEY);
  await page.getByRole('button', { name: 'Create survey' }).click();
  await expect(page.getByRole('heading', { name: 'Survey created' })).toBeVisible();
  await page.getByLabel('I have saved the admin link and PIN.').check();
  await page.getByRole('button', { name: 'Go to dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Images' })).toBeVisible();

  // Survey description (Settings): the held image was uploaded and the link rewritten; paste one more.
  await page.getByRole('link', { name: /^Settings/ }).first().click();
  const settingsDesc = page.getByLabel('Description', { exact: true });
  await expect(settingsDesc).toHaveValue(/^Intro\n!\[bild-\d{8}-\d{6}\]\(\/api\/files\/[0-9a-f-]{36}\)$/);
  await sendImage(settingsDesc, 'paste');
  await expect(settingsDesc).toHaveValue(/\(\/api\/files\/[0-9a-f-]{36}\)\n!\[bild-\d{8}-\d{6}\]\(\/api\/files\/[0-9a-f-]{36}\)$/);
  await page.getByRole('button', { name: 'Preview' }).first().click();
  await expectImageLoads(page, page.locator('main'));

  // Project description (admin editor).
  await page.getByRole('link', { name: /^Projects/ }).first().click();
  await page.getByRole('button', { name: 'Robotics', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const projDesc = dialog.getByLabel('Description (optional, Markdown)');
  await expect(projDesc).toHaveValue(/^!\[Lageplan\]\(\/api\/files\/[0-9a-f-]{36}\)$/);
  await projDesc.fill('');
  await sendImage(projDesc, 'drop', 'Skizze.png');
  await expect(projDesc).toHaveValue(/^!\[Skizze\]\(\/api\/files\/[0-9a-f-]{36}\)$/);
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expectImageLoads(page, dialog);

  // Non-images are refused.
  await dialog.getByRole('button', { name: 'Edit' }).click();
  await dialog.getByLabel('Description (optional, Markdown)').evaluate((el) => {
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'a.txt', { type: 'text/plain' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(dialog.getByRole('alert')).toContainText('Only images');
  expect(errors).toEqual([]);
});
