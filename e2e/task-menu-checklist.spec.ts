import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

const seed = async (page: Page) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'packing', title: 'Pack for the trip', status: 'next' },
            {
                id: 'groceries',
                title: 'Buy groceries',
                status: 'next',
                checklist: [{ id: 'milk', title: 'Milk', isCompleted: false }],
            },
        ],
        settings: { language: 'en' },
    });
};

const savedChecklist = (page: Page, id: string) => page.evaluate((taskId) => (
    JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks
        ?.find((task: { id: string }) => task.id === taskId)?.checklist
        ?.map((item: { title: string }) => item.title)
), id);

for (const [layout, width] of [['without the side pane', 900], ['with the side pane', 1400]] as const) {
    test(`one click on a task with no checklist shows the add field, ${layout} (#1692)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await seed(page);
        await page.goto('/?view=next');
        await page.getByText('Pack for the trip', { exact: true }).click();

        const add = page.getByRole('textbox', { name: 'Add Item' });
        await add.click();
        await page.keyboard.type('Passport');
        await page.keyboard.press('Enter');
        await expect(add).toBeFocused();
        await page.keyboard.type('Charger');
        await page.keyboard.press('Enter');
        await expect.poll(() => savedChecklist(page, 'packing')).toEqual(['Passport', 'Charger']);
        await expect(page.locator('[data-task-editor-pane]')).toHaveCount(0);
    });

    test(`Add checklist item… puts the cursor in the row's add field, ${layout} (#1692)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await seed(page);
        await page.goto('/?view=next');
        await page.getByText('Buy groceries', { exact: true }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Add checklist item…', exact: true }).click();

        const add = page.getByRole('textbox', { name: 'Add Item' });
        await expect(add).toBeFocused();
        await expect(add).toBeInViewport();
        await page.keyboard.type('Eggs');
        await page.keyboard.press('Enter');
        await expect(add).toBeFocused();
        await expect.poll(() => savedChecklist(page, 'groceries')).toEqual(['Milk', 'Eggs']);
        await page.keyboard.press('Escape');
        await expect(add).not.toBeFocused();
    });
}
