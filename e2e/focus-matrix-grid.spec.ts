import { expect, test } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData } from './seed';

test('Focus importance and urgency grouping is a 2×2 grid when wide and a stack when narrow', async ({ page }, testInfo) => {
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
        settings: { language: 'en', gtd: { focusGroupBy: 'matrix' } },
    });
    await page.goto('/?view=agenda');

    const grid = page.getByTestId('focus-matrix-grid');
    await expect(grid).toBeVisible();
    await expect(page.locator('#agenda-section-schedule')).toHaveCount(0);
    const quadrants = grid.locator(':scope > div');
    await expect(quadrants).toHaveCount(4);
    expect(await quadrants.evaluateAll((nodes) => nodes.map((node) => [...node.querySelectorAll('[data-task-id]')]
        .map((row) => row.getAttribute('data-task-id')))))
        .toEqual([['tax', 'landlord'], ['quarter'], ['plumber'], ['plants']]);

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
