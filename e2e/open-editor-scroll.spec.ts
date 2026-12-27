import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData, seedTasks } from './seed';

const PROJECT = { id: 'garden', title: 'Plan the garden' };

const openView = async (page: Page, view: string, width: number) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto(`/?view=${view}`);
    await expect(page.locator('[data-task-id]').first()).toBeVisible({ timeout: 20_000 });
    await page.setViewportSize({ width, height: 800 });
};

const seedLists = async (page: Page, count: number) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            ...seedTasks('Inbox task', count, { status: 'inbox' }),
            ...seedTasks('Waiting task', count, { status: 'waiting' }),
            ...seedTasks('Garden task', count, { status: 'next', projectId: PROJECT.id }),
        ],
        projects: [PROJECT],
        settings: { gtd: { taskEditor: { presentation: 'inline' } } },
    });
};

const placeOfTitle = (page: Page) => page.evaluate(() => {
    const title = document.activeElement as HTMLInputElement | null;
    const form = title?.closest('form');
    if (!title || !form || title.getAttribute('role') !== 'combobox') return { title: 'without the cursor' };
    const box = title.getBoundingClientRect();
    const isInFront = [box.top + 2, box.bottom - 2].every((y) => title.contains(document.elementFromPoint(box.left + 20, y)));
    return { title: isInFront ? 'visible' : 'hidden', top: Math.round(box.top) };
});

const expectTitleStaysVisible = async (page: Page) => {
    await expect.poll(async () => (await placeOfTitle(page)).title).toBe('visible');
    await page.waitForTimeout(1500);
    const settled = await placeOfTitle(page);
    expect(settled.title).toBe('visible');
};

for (const width of [1200, 480]) {
    for (const count of [3, 8, 40]) {
        test.describe(`an editor opened in a list of ${count} at ${width} px`, () => {
            test.beforeEach(({ page }) => seedLists(page, count));

            test('Ctrl+Enter in the Inbox add field shows the title', async ({ page }) => {
                await openView(page, 'inbox', width);
                const field = page.locator('main form').getByRole('combobox').first();
                await field.fill('Plan the trip');
                await field.press('Control+Enter');
                await expectTitleStaysVisible(page);
            });

            test('Ctrl+Enter on the last task shows the title', async ({ page }) => {
                await openView(page, 'waiting', width);
                await page.locator('[data-task-id]').first().click();
                for (let step = 1; step < count; step += 1) await page.keyboard.press('ArrowDown');
                await expect(page.locator(`[data-task-id="waiting-task-${count}"]`)).toBeVisible();
                await page.keyboard.press('Control+Enter');
                await expectTitleStaysVisible(page);
            });

            test('a double click on the last task shows the title', async ({ page }) => {
                await openView(page, 'waiting', width);
                const list = page.getByRole('list', { name: 'Task list' });
                await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
                await page.waitForTimeout(300);
                await page.getByText(`Waiting task ${count}`, { exact: true }).dblclick();
                await expectTitleStaysVisible(page);
            });

            test('a double click on the last task of a project shows the title', async ({ page }) => {
                await page.setViewportSize({ width: 1200, height: 800 });
                await page.goto('/?view=projects');
                await page.getByText(PROJECT.title, { exact: true }).first().click();
                const last = page.getByText(`Garden task ${count}`, { exact: true });
                await expect(page.getByText('Garden task 1', { exact: true })).toBeVisible();
                await page.setViewportSize({ width, height: 800 });
                await expect(async () => {
                    await page.locator('[data-project-task-toolbar]').evaluate((toolbar) => {
                        for (let parent = toolbar.parentElement; parent; parent = parent.parentElement) parent.scrollTop = parent.scrollHeight;
                    });
                    await expect(last).toBeVisible({ timeout: 300 });
                }).toPass();
                await last.dblclick();
                await expectTitleStaysVisible(page);
            });
        });
    }
}
