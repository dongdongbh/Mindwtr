import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

test('Create as one task keeps a pasted block after /note: as the description (#1686)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {});
    await page.goto('/?view=inbox');
    await page.getByRole('button', { name: 'Add Task (Inbox)' }).first().click();
    const input = page.getByRole('dialog').getByPlaceholder('Add Task');
    await input.fill('Weekly sync @office /note: ');
    await input.evaluate((element) => {
        const data = new DataTransfer();
        data.setData('text/plain', 'Agenda\r\n- budget #q3\r\n- hiring /due:never');
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });

    const confirm = page.getByRole('dialog', { name: 'Create 3 tasks?' });
    await expect(confirm.getByRole('button')).toHaveText(['Cancel', 'Create as one task', 'Create tasks']);
    await page.screenshot({ path: test.info().outputPath('quick-add-one-task-confirm.png') });
    await confirm.getByRole('button', { name: 'Create as one task' }).click();

    await expect(confirm).toBeHidden();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks
        ?.filter((task: { deletedAt?: string }) => !task.deletedAt)
        .map(({ title, description, contexts, tags, dueDate }: Record<string, unknown>) => ({ title, description, contexts, tags, dueDate }))))
        .toEqual([{ title: 'Weekly sync', description: 'Agenda\n- budget #q3\n- hiring /due:never', contexts: ['@office'], tags: [], dueDate: undefined }]);
    await expect(page.locator('[data-task-id]', { hasText: 'Weekly sync' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('quick-add-one-task-saved.png') });
});
