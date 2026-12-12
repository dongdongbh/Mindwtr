import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('Focus mode shows only the list and keeps keyboard capture working (#1302)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        projects: [{ id: 'home', title: 'Home repairs' }],
        tasks: [
            { id: 'inbox-a', title: 'Reply to Sam', status: 'inbox' },
            { id: 'inbox-b', title: 'Buy milk', status: 'inbox' },
            { id: 'tap', title: 'Check the leaking tap', status: 'next', projectId: 'home' },
        ],
        settings: { language: 'en' },
    });
    await page.goto('/?view=inbox');
    const main = page.locator('[data-main-content]');
    await expect(page.getByRole('button', { name: /Process Inbox/ })).toBeVisible({ timeout: 30_000 });
    await main.getByRole('textbox', { name: 'Search...' }).fill('milk');
    await main.getByRole('button', { name: 'Filters' }).focus();
    await page.keyboard.press('Control+Shift+Backslash');

    await expect(main).toBeFocused();
    await expect(main.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Process Inbox/ })).toHaveCount(0);
    await expect(main.getByRole('textbox', { name: 'Search...' })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Filters' })).toHaveCount(0);
    await expect(main.getByPlaceholder(/^Add Task\.\.\./)).toHaveCount(0);
    await expect(main.locator('[data-task-id="inbox-a"]')).toHaveCount(0);
    const chip = main.getByTestId('focus-mode-filter-chip');
    await chip.getByRole('button', { name: /^Clear/ }).click();
    await expect(main.locator('[data-task-id="inbox-a"]')).toBeVisible();
    await expect(chip).toHaveCount(0);

    await main.focus();
    await page.keyboard.press('j');
    await page.keyboard.press('e');
    await expect(page.locator(':focus')).toHaveValue(/^(Reply to Sam|Buy milk)$/);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => (
        document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement
    ))).toBe(false);

    await main.focus();
    await page.keyboard.press('Control+Shift+Backslash');
    await expect(page.getByRole('button', { name: /Process Inbox/ })).toBeVisible();
    await expect(main.getByRole('textbox', { name: 'Search...' })).toHaveValue('');

    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="home"]').click();
    await expect(page.locator('[data-project-workspace] [data-task-id="tap"]')).toBeVisible();
    await main.focus();
    await page.keyboard.press('Control+Shift+Backslash');
    await expect(main.getByRole('button', { name: 'Add Task' })).toHaveCount(0);
    await expect(main.getByRole('button', { name: /Project Notes/ })).toHaveCount(0);
    await expect(page.locator('[data-project-navigation-item]')).toHaveCount(0);
    await expect(main.getByText(/^0\/1 Done • /)).toBeVisible();

    await main.focus();
    await page.keyboard.press('a');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('input:focus, textarea:focus')).toHaveCount(1);
    await expect(dialog.getByText('Home repairs')).toBeVisible();
    await page.keyboard.type('Buy washers');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-project-workspace]').getByText('Buy washers')).toBeVisible();
});
