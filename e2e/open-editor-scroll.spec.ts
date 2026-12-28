import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData, seedTasks } from './seed';

const PROJECT = { id: 'garden', title: 'Plan the garden' };

const openView = async (page: Page, view: string, width: number) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto(`/?view=${view}`);
    await expect(page.locator('[data-task-id]').first()).toBeVisible({ timeout: 20_000 });
    await page.setViewportSize({ width, height: 800 });
};

const seedLists = async (page: Page, count: number, presentation: 'inline' | 'modal' = 'inline') => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            ...seedTasks('Inbox task', count, { status: 'inbox' }),
            ...seedTasks('Waiting task', count, { status: 'waiting' }),
            ...seedTasks('Garden task', count, { status: 'next', projectId: PROJECT.id }).map((task, order) => ({ ...task, order })),
        ],
        projects: [PROJECT],
        settings: { gtd: { taskEditor: { presentation } } },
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

const saveAndEditInProject = async (page: Page, width: number) => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto('/?view=projects');
    await page.getByText(PROJECT.title, { exact: true }).first().click();
    await expect(page.getByText('Garden task 1', { exact: true })).toBeVisible();
    await expect(page.locator('[data-virtualized-task-list="true"]')).toBeVisible();
    await page.setViewportSize({ width, height: 800 });
    await page.locator('[data-project-workspace]').getByRole('button', { name: 'Add Task', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox').first().fill('Order the seeds');
    await dialog.getByRole('button', { name: 'Save & edit', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Save & edit', exact: true })).toHaveCount(0);
    await expect(page.locator('[data-index="130"] [data-task-id]')).toBeVisible();
};

for (const width of [1200, 480]) {
    test(`Save & edit in a project with 130 tasks shows the title at ${width} px`, async ({ page }) => {
        await seedLists(page, 130);
        await saveAndEditInProject(page, width);
        await expectTitleStaysVisible(page);
        await expect(page.locator('main form').getByRole('combobox', { name: 'Title', exact: true })).toHaveValue('Order the seeds');
    });
}

for (const [place, presentation, width] of [['side pane', 'inline', 1700], ['dialog', 'modal', 1200]] as const) {
    test.describe(`a new task that opens in the ${place}`, () => {
        test.beforeEach(({ page }) => seedLists(page, 130, presentation));

        test('has its row in view in a long project', async ({ page }) => {
            await saveAndEditInProject(page, width);
            await expect(page.getByRole('combobox', { name: 'Title', exact: true })).toHaveValue('Order the seeds');
            await expect(page.locator('main [data-task-id]', { hasText: 'Order the seeds' })).toBeInViewport({ ratio: 0.9 });
        });

        test('has its row in view in a long Inbox', async ({ page }) => {
            await openView(page, 'inbox', width);
            const field = page.locator('main form').getByRole('combobox').first();
            await field.fill('Order the seeds');
            await field.press('Control+Enter');
            await expect(page.getByRole('combobox', { name: 'Title', exact: true })).toHaveValue('Order the seeds');
            await expect(page.locator('main [data-task-id]', { hasText: 'Order the seeds' })).toBeInViewport({ ratio: 0.9 });
        });
    });
}
