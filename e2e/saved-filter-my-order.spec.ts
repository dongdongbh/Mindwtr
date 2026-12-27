import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedTheme } from './seed';

const stamp = '2026-01-01T00:00:00.000Z';
const shopTask = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id, title, status: 'next', tags: [], contexts: ['@shop'], createdAt: stamp, updatedAt: stamp, rev: 1, ...extra,
});
const groceries = [
    shopTask('milk', 'Milk'),
    shopTask('bread', 'Bread'),
    shopTask('apples', 'Apples', { energyLevel: 'low' }),
    shopTask('rice', 'Rice', { energyLevel: 'low' }),
    shopTask('soap', 'Soap', { energyLevel: 'low' }),
];
const manyTasks = Array.from({ length: 34 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0');
    return shopTask(`item-${number}`, `Item ${number}`);
});

const seed = async (page: Page, tasks: unknown[], view: 'focus' | 'contexts', extra: Record<string, unknown> = {}) => {
    await dismissOnboarding(page);
    const payload = JSON.stringify({
        tasks: [...tasks, shopTask('office', 'Office paper', { contexts: ['@office'] })],
        projects: [], sections: [], areas: [], people: [],
        settings: { savedFilters: [{ id: 'shop', name: 'Groceries', view, criteria: { contexts: ['@shop'] }, createdAt: stamp, updatedAt: stamp, ...extra }] },
    });
    await page.addInitScript((value) => {
        if (localStorage.getItem('mindwtr-data') === null) localStorage.setItem('mindwtr-data', value);
    }, payload);
};
const openFilter = async (page: Page, view: 'agenda' | 'contexts') => {
    await page.goto(`/?view=${view}`);
    await page.getByRole('button', { name: 'Groceries', exact: true }).click({ timeout: 30_000 });
    await expect(page.locator('[data-task-id="office"]')).toHaveCount(0);
};
const chooseSort = async (page: Page, name: string) => {
    await page.getByRole('combobox', { name: 'Sort' }).click();
    await page.getByRole('option', { name, exact: true }).click();
};
const rowIds = (page: Page) => page.locator('[data-main-content] [data-task-id]').evaluateAll(
    (rows) => rows.map((row) => row.getAttribute('data-task-id')),
);
const storedOrder = (page: Page): Promise<string[] | undefined> => page.evaluate(() => (
    JSON.parse(localStorage.getItem('mindwtr-data') || '{}').settings.savedFilters
        .find((entry: { id: string }) => entry.id === 'task-order:shop')?.taskKeys
));
const handle = (page: Page, id: string) => page.locator(`[data-task-id="${id}"]`).getByRole('button', { name: 'Reorder' });
const pickUp = async (page: Page, id: string) => {
    const box = (await handle(page, id).boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + 10, { steps: 3 });
    return from;
};
const moveOver = async (page: Page, x: number, id: string) => {
    const box = (await page.locator(`[data-task-id="${id}"]`).boundingBox())!;
    await page.mouse.move(x, box.y + box.height / 2, { steps: 12 });
};

for (const theme of ['light', 'dark']) {
    test(`a saved Focus filter keeps the order the user drags it into (#1590, ${theme})`, async ({ page }, testInfo) => {
        await seedTheme(page, theme);
        await seed(page, groceries, 'focus');
        await openFilter(page, 'agenda');
        await page.getByRole('combobox', { name: 'Sort' }).click();
        await expect(page.getByRole('option', { name: 'My order', exact: true })).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath('sort-menu.png') });
        await page.getByRole('option', { name: 'My order', exact: true }).click();
        const first = await rowIds(page);
        await expect.poll(() => storedOrder(page)).toEqual(first);

        const start = await pickUp(page, first[3]!);
        await moveOver(page, start.x, first[1]!);
        await page.waitForTimeout(300);
        await page.screenshot({ path: testInfo.outputPath('during-drag.png') });
        await page.mouse.up();
        const next = [first[0], first[3], first[1], first[2], first[4]];
        await expect.poll(() => rowIds(page)).toEqual(next);
        await expect.poll(() => storedOrder(page)).toEqual(next);

        await page.reload();
        await page.getByRole('button', { name: 'Groceries', exact: true }).click({ timeout: 30_000 });
        await expect.poll(() => rowIds(page)).toEqual(next);
        await expect(page.getByRole('combobox', { name: 'Sort' })).toContainText('My order');
    });
}

test('a drop on another group changes nothing (#1590)', async ({ page }) => {
    await seed(page, groceries, 'focus', { groupBy: 'energy' });
    await openFilter(page, 'agenda');
    await chooseSort(page, 'My order');
    await expect.poll(() => storedOrder(page)).toHaveLength(5);
    const before = await rowIds(page);
    const stored = await storedOrder(page);
    const start = await pickUp(page, before[0]!);
    await moveOver(page, start.x, before[before.length - 1]!);
    await page.waitForTimeout(200);
    await page.mouse.up();
    await page.waitForTimeout(500);
    expect(await rowIds(page)).toEqual(before);
    expect(await storedOrder(page)).toEqual(stored);
});

test('the keyboard picks up a row by its handle and says where it is (#1590)', async ({ page }) => {
    await seed(page, groceries, 'contexts');
    await openFilter(page, 'contexts');
    await chooseSort(page, 'My order');
    const before = await rowIds(page);
    await handle(page, before[0]!).focus();
    await page.keyboard.press('Space');
    const liveRegion = page.locator('[id^="DndLiveRegion"]');
    await expect(liveRegion).toContainText('Position 1 of 5');
    await page.waitForTimeout(200);
    await page.keyboard.press('ArrowDown');
    await expect(liveRegion).toContainText('Position 2 of 5');
    await page.waitForTimeout(200);
    await page.keyboard.press('Space');
    await expect.poll(() => rowIds(page)).toEqual([before[1], before[0], ...before.slice(2)]);
});

for (const [view, filterView] of [['agenda', 'focus'], ['contexts', 'contexts']] as const) {
    test(`a drag reaches the end of a long list in ${view} (#1590)`, async ({ page }) => {
        test.setTimeout(90_000);
        await seed(page, manyTasks, filterView);
        await openFilter(page, view);
        await chooseSort(page, 'My order');
        await expect.poll(() => storedOrder(page)).toHaveLength(34);
        const before = (await storedOrder(page))!;
        const last = before[before.length - 1];
        const start = await pickUp(page, before[1]);
        const bottom = page.viewportSize()!.height - 12;
        await page.mouse.move(start.x, bottom, { steps: 12 });
        await expect(page.locator(`[data-task-id="${last}"]`)).toBeInViewport({ timeout: 40_000 });
        await expect(page.locator(`[data-task-id="${before[0]}"]`)).toHaveCount(0);
        await expect(page.locator(`[data-task-id="${before[1]}"]`)).toHaveCount(1);
        await page.waitForTimeout(500);
        await moveOver(page, start.x, last);
        await page.waitForTimeout(300);
        await page.mouse.up();
        await expect.poll(async () => (await storedOrder(page))?.indexOf(before[1])).toBeGreaterThan(29);
        const after = (await storedOrder(page))!;
        expect(after.filter((id) => id !== before[1])).toEqual(before.filter((id) => id !== before[1]));
    });
}

test('a drag in one Contexts group moves the task, also when both tasks are shown in two groups (#1590)', async ({ page }) => {
    const both = { contexts: ['@shop', '@town'] };
    await seed(page, [shopTask('milk', 'Milk', both), shopTask('bread', 'Bread', both), shopTask('soap', 'Soap')], 'contexts');
    await openFilter(page, 'contexts');
    await page.getByRole('combobox', { name: 'Group' }).click();
    await page.getByRole('option', { name: 'Context', exact: true }).click();
    await chooseSort(page, 'My order');
    await expect.poll(() => storedOrder(page)).toHaveLength(3);
    const before = (await storedOrder(page))!;
    const [first, second] = before.filter((id) => id !== 'soap');
    const grip = (await handle(page, first).nth(1).boundingBox())!;
    const target = (await page.locator(`[data-task-id="${second}"]`).nth(1).boundingBox())!;
    const x = grip.x + grip.width / 2;
    await page.mouse.move(x, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, target.y + target.height / 2, { steps: 12 });
    await page.waitForTimeout(200);
    await page.mouse.up();
    await expect.poll(async () => (await storedOrder(page))?.filter((id) => id !== 'soap')).toEqual([second, first]);
});
