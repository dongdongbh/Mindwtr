import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

const tasks = [
    { id: 'one', title: 'Task A', status: 'next' },
    { id: 'two', title: 'Task B', status: 'next' },
    { id: 'three', title: 'Task C', status: 'next' },
    { id: 'four', title: 'Task D', status: 'next' },
];

const rowOrder = (page: import('@playwright/test').Page) => page.locator('[data-task-id]')
    .evaluateAll((rows) => [...new Set(rows.map((row) => (row as HTMLElement).dataset.taskId ?? ''))]);

const storedStatus = (page: import('@playwright/test').Page, id: string) => page.evaluate((taskId) => (
    JSON.parse(localStorage.getItem('mindwtr-data') ?? '{}').tasks.find((task: { id: string }) => task.id === taskId)?.status
), id);

test('Vim visual selection completes a block, and undo and redo replay it', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, { tasks, settings: { language: 'en', keybindingStyle: 'vim' } });
    await page.goto('/?view=next');
    await expect(page.locator('[data-task-id="four"] [data-task-view-toggle]')).toBeVisible({ timeout: 30_000 });
    const order = await rowOrder(page);
    await page.locator(`[data-task-id="${order[0]}"] [data-task-view-toggle]`).focus();

    await page.keyboard.press('Shift+V');
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await expect(page.getByText('3 selected', { exact: false }).first()).toBeVisible();
    await page.keyboard.press('k');
    await expect(page.getByText('2 selected', { exact: false }).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('keyboard-multi-select-visual.png') });

    await page.keyboard.press('x');
    await expect(page.getByText('2 tasks marked Done')).toBeVisible();
    await expect.poll(() => storedStatus(page, order[1])).toBe('done');
    await expect.poll(() => storedStatus(page, order[2])).toBe('next');

    await page.keyboard.press('u');
    await expect.poll(() => storedStatus(page, order[1])).toBe('next');
    await page.keyboard.press('Control+r');
    await expect.poll(() => storedStatus(page, order[0])).toBe('done');
    await expect.poll(() => storedStatus(page, order[1])).toBe('done');
});

test('Standard style extends with Shift+Down, selects all with Ctrl+A and clears with Esc', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, { tasks, settings: { language: 'en', keybindingStyle: 'standard' } });
    await page.goto('/?view=next');
    await expect(page.locator('[data-task-id="four"] [data-task-view-toggle]')).toBeVisible({ timeout: 30_000 });
    const order = await rowOrder(page);
    await page.locator(`[data-task-id="${order[1]}"] [data-task-view-toggle]`).focus();

    await page.keyboard.press('Shift+ArrowDown');
    await expect(page.getByText('2 selected', { exact: false }).first()).toBeVisible();
    await page.keyboard.press('Control+a');
    await expect(page.getByText('4 selected', { exact: false }).first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('keyboard-multi-select-all.png') });
    await page.keyboard.press('Escape');
    await expect(page.getByText('selected', { exact: false })).toHaveCount(0);
});

test('Vim Shift+J moves a visual selection as one block and keeps it selected', async ({ page }) => {
    const stamp = '2026-01-01T00:00:00.000Z';
    const step = (id: string, title: string, order: number) => ({
        id, title, status: 'next', projectId: 'p', order, orderNum: order, tags: [], contexts: [], createdAt: stamp, updatedAt: stamp, rev: 1,
    });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [step('s1', 'Step one', 0), step('s2', 'Step two', 1), step('s3', 'Step three', 2)],
        projects: [{ id: 'p', title: 'Launch plan', order: 0, status: 'active', color: '#3b82f6', createdAt: stamp, updatedAt: stamp, rev: 1 }],
        settings: { language: 'en', keybindingStyle: 'vim' },
    });
    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="p"]').click({ timeout: 30_000 });
    const workspaceRows = () => page.locator('[data-project-workspace] [data-task-id]')
        .evaluateAll((rows) => [...new Set(rows.map((row) => (row as HTMLElement).dataset.taskId ?? ''))]);
    await expect(page.locator('[data-project-workspace] [data-task-id="s1"]')).toBeVisible({ timeout: 30_000 });
    await page.locator('[data-project-workspace] [data-task-id="s1"] [data-task-view-toggle]').focus();

    await page.keyboard.press('V');
    await page.keyboard.press('j');
    await expect(page.getByText('2 selected').first()).toBeVisible();
    await page.keyboard.press('Shift+J');

    await expect.poll(workspaceRows).toEqual(['s3', 's1', 's2']);
    await expect(page.getByText('2 selected').first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('keyboard-multi-select-block-move.png') });
});
