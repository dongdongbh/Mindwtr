import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('reopening a completed starred task after a reload brings back its status and Focus star (#1302)', async ({ page }) => {
    test.setTimeout(240_000);
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'starred', title: 'Starred waiting task', status: 'waiting', isFocusedToday: true },
            { id: 'other', title: 'Another next action', status: 'next' },
        ],
    });
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto('/?view=agenda');
    const row = page.locator('[data-task-id="starred"]').first();
    await row.waitFor({ timeout: 90_000 });
    await row.hover();
    await row.getByRole('button', { name: 'Mark Done' }).first().click();
    const readTask = () => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks.find((t: { id: string }) => t.id === 'starred'));
    await expect.poll(async () => (await readTask())?.status, { timeout: 30_000 }).toBe('done');
    expect(await readTask()).toMatchObject({ isFocusedToday: false });
    await page.goto('/?view=done');
    const done = page.locator('[data-task-id="starred"]').first();
    await done.waitFor({ timeout: 90_000 });
    await done.hover();
    await done.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(async () => (await readTask())?.status, { timeout: 30_000 }).toBe('waiting');
    expect(await readTask()).toMatchObject({ status: 'waiting', isFocusedToday: true });
    await page.goto('/?view=agenda');
    await page.locator('[data-task-id="starred"]').first().waitFor({ timeout: 90_000 });
});
