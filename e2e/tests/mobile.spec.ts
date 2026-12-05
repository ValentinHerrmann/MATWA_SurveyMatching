import { expect, test, type Page } from '@playwright/test';

/**
 * Phone layout (runs in the `mobile` project): no element may stick out of the viewport, so nothing needs
 * sideways scrolling and nothing is cut off. Wide tables may scroll inside their own box.
 */
async function overflowing(page: Page): Promise<string[]> {
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === 'auto' || o === 'scroll' || o === 'hidden') return true;
      }
      return false;
    };
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || (r.right <= vw + 1 && r.left >= -1) || inScroller(el)) continue;
      out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(r.left)}..${Math.round(r.right)} / ${vw}`);
    }
    return out;
  });
}

async function openDemo(page: Page) {
  await expect(async () => {
    await page.goto('/');
    await expect(page.getByTestId('home-demo')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  expect(await overflowing(page)).toEqual([]);
  await page.getByTestId('home-demo').click();
  await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
}

test('@mobile admin and student pages fit a phone screen', async ({ page, context }) => {
  await openDemo(page);
  const admin = page.url().split('?')[0]!;
  for (const tab of ['options', 'collect', 'allocate', 'publish', 'files', 'settings']) {
    await page.goto(`${admin}?tab=${tab}`);
    await expect(page.getByRole('navigation', { name: 'Sections' })).toBeVisible();
    expect(await overflowing(page), tab).toEqual([]);
  }

  // Dialogs: full-screen on phones, with their buttons inside the screen.
  await page.goto(`${admin}?tab=allocate`);
  await page.getByRole('button', { name: 'Adjust' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await overflowing(page), 'adjust dialog').toEqual([]);
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.click();

  // Student view: rank a few options; the buttons must stay usable.
  const studentPromise = context.waitForEvent('page');
  await page.getByTestId('demo-banner').getByRole('link', { name: /Try it as a student/ }).click();
  const student = await studentPromise;
  await expect(student.getByLabel('Name', { exact: true })).toBeVisible();
  expect(await overflowing(student), 'student').toEqual([]);
  for (let i = 0; i < 3; i++) await student.getByRole('button', { name: /^Add “/ }).first().click();
  expect(await overflowing(student), 'student with ranking').toEqual([]);
});
