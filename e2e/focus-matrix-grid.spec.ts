import { expect, test } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData } from './seed';

const quadrantIds = ['importantUrgent', 'importantNotUrgent', 'urgentNotImportant', 'neither'];

test('Focus Eisenhower matrix is a 2×2 grid by priority when wide and a stack when narrow (#1179)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'landlord', title: 'Call the landlord', status: 'next', priority: 'urgent' },
            { id: 'tax', title: 'Send the tax form', status: 'next', priority: 'high', dueDate: localDateKey() },
            { id: 'quarter', title: 'Plan next quarter', status: 'next', priority: 'high' },
            { id: 'plumber', title: 'Reply to the plumber', status: 'next', dueDate: localDateKey() },
            { id: 'plants', title: 'Water the plants', status: 'next' },
            { id: 'review', title: 'Check on the quote', status: 'waiting', reviewAt: localDateKey(-1) },
        ],
        settings: { language: 'en', gtd: { focusGroupBy: 'matrix' }, features: { matrix: true } },
    });
    await page.goto('/?view=agenda');

    const grid = page.getByTestId('focus-matrix-grid');
    await expect(grid).toBeVisible();
    await expect(page.locator('#agenda-section-schedule')).toHaveCount(0);
    const quadrants = grid.locator(':scope > div');
    await expect(quadrants).toHaveCount(4);
    expect(await quadrants.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid')))).toEqual(quadrantIds.map((id) => `focus-matrix-quadrant-${id}`));
    expect(await quadrants.evaluateAll((nodes) => nodes.map((node) => [...node.querySelectorAll('[data-task-id]')]
        .map((row) => row.getAttribute('data-task-id')))))
        .toEqual([['landlord'], ['tax', 'quarter'], ['plumber'], ['plants']]);
    await expect(page.getByTestId('focus-matrix-quadrant-importantUrgent')).toContainText('Do these first.');

    const boxes = await quadrants.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    expect(boxes[0].top).toBe(boxes[1].top);
    expect(boxes[1].left).toBeGreaterThan(boxes[0].left);
    expect(boxes[2].top).toBeGreaterThan(boxes[0].top);
    expect(boxes[2].left).toBe(boxes[0].left);
    expect(await page.locator('#agenda-section-reviewDue').evaluate((reviewDue, gridNode) => (
        Boolean(gridNode && (gridNode.compareDocumentPosition(reviewDue) & Node.DOCUMENT_POSITION_FOLLOWING))
    ), await grid.elementHandle())).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('focus-matrix-wide.png') });

    await page.setViewportSize({ width: 760, height: 1000 });
    await expect.poll(async () => {
        const narrow = await quadrants.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().left));
        return new Set(narrow).size;
    }).toBe(1);
});

test('dragging a task to another quadrant writes only its priority (#1179)', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'plumber', title: 'Reply to the plumber', status: 'next', dueDate: localDateKey() },
            { id: 'landlord', title: 'Call the landlord', status: 'next', priority: 'urgent' },
        ],
        settings: { language: 'en', gtd: { focusGroupBy: 'matrix' }, features: { matrix: true } },
    });
    await page.goto('/?view=agenda');
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).tasks
        .find((task: { id: string }) => task.id === 'plumber'));
    const before = await stored();

    const emptyQuadrant = page.getByTestId('focus-matrix-quadrant-importantNotUrgent');
    await expect(emptyQuadrant).toContainText('Drag a task here, or set its priority to this quadrant.');
    const handle = page.getByTestId('focus-matrix-quadrant-urgentNotImportant').getByRole('button', { name: 'Move to another quadrant' });
    const from = (await handle.boundingBox())!;
    const to = (await emptyQuadrant.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 20, { steps: 5 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await page.mouse.up();

    await expect(page.getByTestId('focus-matrix-quadrant-importantNotUrgent').locator('[data-task-id="plumber"]')).toBeVisible();
    await expect.poll(async () => (await stored()).priority).toBe('high');
    const after = await stored();
    expect(after.dueDate).toBe(before.dueDate);
    expect(after.startTime).toBe(before.startTime);
    expect(after.status).toBe(before.status);
});
