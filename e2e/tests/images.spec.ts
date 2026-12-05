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

test('images can be pasted and dropped into Markdown descriptions, robustly and shrunk', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // Before the survey exists the image is held locally (blob:) and uploaded after creating.
  await page.goto('/new');
  await page.getByLabel('Title', { exact: true }).fill('Images');
  const desc = page.getByLabel('Description', { exact: true });
  await desc.fill('Intro');
  await sendImage(desc, 'paste');
  await expect(desc).toHaveValue(/^Intro\n!\[bild-\d{8}-\d{6}\]\(blob:/);
  await page.getByRole('textbox', { name: 'Option title' }).first().fill('Robotics');
  await page.getByRole('button', { name: '+ Description' }).first().click();
  await sendImage(page.getByRole('textbox', { name: 'Description (optional, Markdown)' }), 'drop', 'Lageplan.png');
  await expect(page.getByRole('textbox', { name: 'Description (optional, Markdown)' })).toHaveValue(/^!\[Lageplan\]\(blob:/);
  await page.getByLabel('Creation key').fill(CREATION_KEY);
  await page.getByRole('button', { name: 'Create survey' }).click();
  await expect(page.getByRole('heading', { name: 'Survey created' })).toBeVisible();
  await page.getByLabel('I have saved my access details.').check();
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

  // Option description (admin editor).
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /Options/ }).click();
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
  await dialog.getByText('Close', { exact: true }).click();

  // Robustness (same survey: creating surveys is rate-limited per IP).
  await page.getByRole('link', { name: /^Settings/ }).first().click();
  const desc2 = page.getByLabel('Description', { exact: true });

  // Two images over a selection land in order, each with its own link.
  await desc2.fill('a sel b');
  await desc2.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 5));
  await desc2.evaluate(
    (el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'Eins.png', { type: 'image/png' }));
      dt.items.add(new File([bytes, new Uint8Array([0])], 'Zwei.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    PNG_B64,
  );
  await expect(desc2).toHaveValue(/^a \n!\[Eins\]\(\/api\/files\/[0-9a-f-]{36}\)\n!\[Zwei\]\(\/api\/files\/[0-9a-f-]{36}\)\n b$/);

  // Office puts text and a picture of it on the clipboard: the text must win (no upload, default paste).
  const before = await desc2.inputValue();
  const notCancelled = await desc2.evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const dt = new DataTransfer();
    dt.setData('text/plain', 'Topic A\tTopic B');
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG_B64);
  expect(notCancelled).toBe(true);
  await expect(desc2).toHaveValue(before);

  // While an upload runs, Save is disabled; switching to the preview does not lose the result. Big images are shrunk.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let uploadedType = '';
  let uploadedSize = 0;
  await page.route('**/api/admin/*/files', async (route) => {
    uploadedType = route.request().headers()['content-type'] ?? '';
    uploadedSize = route.request().postDataBuffer()?.length ?? 0;
    await gate;
    await route.continue();
  });
  await desc2.fill('');
  await sendBigPng(desc2);
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Preview' }).first().click();
  await expect.poll(() => uploadedSize).toBeGreaterThan(0);
  release();
  await expect(save).toBeEnabled();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await expect(desc2).toHaveValue(/^!\[bild-\d{8}-\d{6}\]\(\/api\/files\/[0-9a-f-]{36}\)$/);
  expect(uploadedType).toBe('image/webp');
  const original = await page.evaluate(() => (window as unknown as { bigPngSize: number }).bigPngSize);
  expect(uploadedSize).toBeLessThan(original);
  await page.unroute('**/api/admin/*/files');

  // Images of a cancelled option edit are deleted again (they would use up the file quota).
  const count = async () => (await (await page.request.get(`/api/admin/${new URL(page.url()).pathname.split('/')[2]}`)).json()).files.length;
  const withSettingsImages = await count();
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: /Options/ }).click();
  // Leaving Settings without saving deletes the three images pasted there (Eins, Zwei and the big one).
  await expect.poll(count).toBe(withSettingsImages - 3);
  const filesBefore = await count();
  await page.getByRole('button', { name: 'Robotics', exact: true }).click();
  const dialog2 = page.getByRole('dialog');
  await sendImage(dialog2.getByLabel('Description (optional, Markdown)'), 'paste', 'Verworfen.png');
  await expect(dialog2.getByLabel('Description (optional, Markdown)')).toHaveValue(/Verworfen\]\(\/api\/files\//);
  expect(await count()).toBe(filesBefore + 1);
  await dialog2.getByText('Close', { exact: true }).click();
  await expect.poll(count).toBe(filesBefore);

  // An image pasted into a brand-new option belongs to that option and is not listed as a separate attachment.
  const slug = new URL(page.url()).pathname.split('/')[2];
  const surveyNow = async () => (await page.request.get(`/api/admin/${slug}`)).json();
  await page.getByRole('button', { name: /With description and attachments/ }).click();
  const dialog3 = page.getByRole('dialog');
  await dialog3.getByLabel('Option title').fill('Mit Bild');
  const filesBeforeNew = await count();
  await sendImage(dialog3.getByLabel('Description (optional, Markdown)'), 'paste', 'Neu.png');
  // Held locally until the option exists: nothing is uploaded yet, but the preview shows it.
  await expect(dialog3.getByLabel('Description (optional, Markdown)')).toHaveValue(/Neu\]\(blob:/);
  expect(await count()).toBe(filesBeforeNew);
  await dialog3.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog3.locator('img[src^="blob:"]')).toBeVisible();
  await dialog3.getByRole('button', { name: 'Edit', exact: true }).click();
  await dialog3.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog3).toBeHidden();
  await expect
    .poll(async () => {
      const s = await surveyNow();
      const opt = s.projects.find((x: { title: string }) => x.title === 'Mit Bild');
      const uuid = /\/api\/files\/([0-9a-f-]{36})/.exec(opt?.descriptionMd ?? '')?.[1];
      return s.files.find((f: { uuid: string }) => f.uuid === uuid)?.projectId === opt?.id;
    })
    .toBe(true);
  await expect(page.getByRole('row', { name: /Mit Bild/ }).getByRole('button', { name: 'Attach file' })).toBeVisible();

  // Closing a dialog while an image is still being shrunk must not leave the next dialog's Save disabled.
  await page.getByRole('button', { name: /With description and attachments/ }).click();
  await sendBigPng(page.getByRole('dialog').getByLabel('Description (optional, Markdown)'));
  await page.getByRole('dialog').getByText('Cancel', { exact: true }).click();
  await page.getByRole('button', { name: 'Mit Bild', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await page.getByRole('dialog').getByText('Close', { exact: true }).click();

  // Settings: an image pasted and then discarded with "Reset" is deleted again.
  await page.getByRole('link', { name: /^Settings/ }).first().click();
  const filesBeforeReset = await count();
  await sendImage(page.getByLabel('Description', { exact: true }), 'paste', 'Weg.png');
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue(/Weg\]\(\/api\/files\//);
  expect(await count()).toBe(filesBeforeReset + 1);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect.poll(count).toBe(filesBeforeReset);
  expect(errors).toEqual([]);
});

/** A canvas-generated PNG in the page: big and noisy, so shrinking it to WebP clearly pays off. */
async function sendBigPng(target: Locator) {
  await target.evaluate(async (el) => {
    const c = document.createElement('canvas');
    c.width = 2400;
    c.height = 1800;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(c.width, c.height);
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = (i * 7) % 255;
      img.data[i + 1] = (i * 13) % 255;
      img.data[i + 2] = (i >> 10) % 255;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
    (window as unknown as { bigPngSize: number }).bigPngSize = blob.size;
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
}

