import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('a saved search keeps the filters picked with the filter buttons', async ({ page }, testInfo) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'inbox-home', title: 'Call plumber', status: 'inbox', contexts: ['@home'] },
            { id: 'inbox-office', title: 'Call printer vendor', status: 'inbox', contexts: ['@office'] },
            { id: 'waiting-home', title: 'Call landlord back', status: 'waiting', contexts: ['@home'] },
            { id: 'next-home', title: 'Call mom', status: 'next', contexts: ['@home'] },
        ],
    });
    await page.goto('/?view=inbox');
    await expect(page.locator('[data-task-id="inbox-home"]')).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog');
    await dialog.locator('input').first().fill('call');
    await dialog.getByRole('button', { name: 'Filters' }).click();
    await dialog.getByRole('button', { name: 'Inbox', exact: true }).click();
    await dialog.getByRole('button', { name: 'Waiting', exact: true }).click();
    await dialog.getByRole('button', { name: '@home', exact: true }).click();
    const rows = dialog.locator('[data-search-index]');
    await expect(rows).toHaveCount(2);
    const shownTitles = (await rows.locator('.font-medium').allTextContents()).sort();

    await dialog.getByRole('button', { name: 'Save Search' }).click();
    const prompt = page.getByRole('dialog', { name: 'Save Search' });
    await prompt.getByRole('combobox').fill('Home calls');
    await page.screenshot({ path: testInfo.outputPath('save-search-prompt.png') });
    await prompt.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page).toHaveURL(/view=savedSearch/);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') ?? '{}').settings?.savedSearches))
        .toEqual([expect.objectContaining({ name: 'Home calls', query: 'call status:inbox @home OR call status:waiting @home' })]);

    await page.goto('/?view=inbox');
    await page.getByRole('button', { name: 'Home calls' }).click();
    await expect(page.getByRole('heading', { name: 'Home calls', level: 2 })).toBeVisible();
    const listed = page.locator('main [data-task-id]');
    await expect.poll(async () => (await listed.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-task-id')))).sort()).toEqual(['inbox-home', 'waiting-home']);
    expect(shownTitles).toEqual(['Call landlord back', 'Call plumber']);
    await page.screenshot({ path: testInfo.outputPath('saved-search-reopened.png') });
});
