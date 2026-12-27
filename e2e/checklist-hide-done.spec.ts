import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('hides done checklist items on an expanded row and keeps the choice after a reload (#1690)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{
            id: 't-pack',
            title: 'Pack for the trip',
            status: 'next',
            checklist: [
                { id: 'c-1', title: 'Passport', isCompleted: true },
                { id: 'c-2', title: 'Charger', isCompleted: false },
                { id: 'c-3', title: 'Socks', isCompleted: false },
            ],
        }],
    });
    await page.goto('/?view=next');

    const row = page.locator('[data-task-id="t-pack"]').first();
    await row.getByRole('button', { name: /Toggle task details: Pack for the trip/ }).click();
    await expect(row.getByRole('button', { name: 'Passport', exact: true })).toBeVisible();

    const hideDone = row.getByRole('button', { name: 'Hide done (1)' });
    await hideDone.focus();
    await page.keyboard.press('Enter');
    await expect(row.getByRole('button', { name: 'Passport', exact: true })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Show done (1)' })).toBeFocused();

    await row.getByRole('button', { name: 'Socks', exact: true }).focus();
    await page.keyboard.press('Space');
    await expect(row.getByRole('button', { name: 'Show done (2)' })).toBeFocused();
    await expect(row.getByRole('button', { name: 'Charger', exact: true })).toHaveAttribute('aria-pressed', 'false');

    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).tasks[0].checklist.map((item: { isCompleted: boolean }) => item.isCompleted))).toEqual([true, false, true]);
    await page.reload();
    const reloadedRow = page.locator('[data-task-id="t-pack"]').first();
    const toggle = reloadedRow.getByRole('button', { name: /Toggle task details: Pack for the trip/ });
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await expect(reloadedRow.getByRole('button', { name: 'Show done (2)' })).toBeVisible();
    await reloadedRow.getByRole('button', { name: 'Show done (2)' }).click();
    await expect(reloadedRow.getByRole('button', { name: 'Passport', exact: true })).toBeVisible();
    await expect(reloadedRow.getByRole('button', { name: 'Socks', exact: true })).toHaveAttribute('aria-pressed', 'true');
});
