import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('Process Inbox keeps a half-typed answer and its step across a reload (#1302)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'leak', title: 'leak', status: 'inbox' },
            { id: 'taxes', title: 'taxes', status: 'inbox' },
        ],
        settings: { language: 'en' },
    });
    await page.goto('/?view=inbox');

    const main = page.getByRole('main');
    await page.getByRole('button', { name: 'Process Inbox (2)' }).click();
    const title = main.getByText('Title', { exact: true }).locator('..').getByRole('textbox');
    await expect(title).toHaveValue('leak');
    await title.fill('Call the plumber about the kitchen leak');
    await main.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(main.getByText('Is this actionable?', { exact: true })).toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Process Inbox (2)' }).click();
    await expect(main.getByText('Is this actionable?', { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(title).toHaveValue('Call the plumber about the kitchen leak');
});
