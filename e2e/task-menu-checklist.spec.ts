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

for (const [layout, width] of [['in the row', 900], ['in the side pane', 1400]] as const) {
    test(`Checklist… adds the first checklist item without opening the details first, ${layout} (#1692)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await seed(page);
        await page.goto('/?view=next');
        await page.getByText('Pack for the trip', { exact: true }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Checklist…', exact: true }).click();

        const item = page.getByPlaceholder('Item name');
        await expect(item).toBeFocused();
        await expect(item).toBeInViewport();
        await page.keyboard.type('Passport');
        await page.keyboard.press('Enter');
        await page.keyboard.type('Charger');
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect.poll(() => savedChecklist(page, 'packing')).toEqual(['Passport', 'Charger']);
    });
}

test('a task with a checklist adds items from the expanded row (#1692)', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Buy groceries', { exact: true }).click();

    const add = page.getByPlaceholder('Add Item');
    await add.fill('Eggs');
    await add.press('Enter');
    await expect(add).toBeFocused();
    await expect.poll(() => savedChecklist(page, 'groceries')).toEqual(['Milk', 'Eggs']);
});
