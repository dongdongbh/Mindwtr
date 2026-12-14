import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

const keptRows = (page: Page) => page.locator('[data-recently-completed="true"]');

test.beforeEach(async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        projects: [{ id: 'garden', title: 'Garden' }],
        tasks: [
            { id: 'focus-1', title: 'Call the plumber', status: 'next', isFocusedToday: true },
            { id: 'focus-2', title: 'Pay the electricity bill', status: 'next', isFocusedToday: true },
            { id: 'focus-3', title: 'Book the dentist', status: 'next', isFocusedToday: true },
            { id: 'garden-1', title: 'Buy tomato seedlings', status: 'next', projectId: 'garden' },
            { id: 'garden-2', title: 'Fix the fence gate', status: 'next', projectId: 'garden' },
            { id: 'garden-3', title: 'Water the herbs', status: 'next', projectId: 'garden' },
        ],
    });
});

test('completed tasks stay checked and dimmed in Focus until you leave (#1302)', async ({ page }, testInfo) => {
    await page.goto('/?view=agenda');
    const focusSection = page.getByTestId('todays-focus-section');
    await focusSection.locator('[data-task-id="focus-2"] [data-task-complete]').click();

    const kept = focusSection.locator('[data-task-id="focus-2"]');
    await expect(kept).toHaveAttribute('data-recently-completed', 'true');
    await expect(kept.locator('[data-task-restore-completed]')).toHaveAttribute('aria-checked', 'true');
    await expect(focusSection.locator('[data-task-id]')).toHaveCount(3);
    await expect(kept).toHaveCSS('opacity', '0.6');
    await page.screenshot({ path: testInfo.outputPath('focus-kept.png') });

    await page.locator('[data-sidebar-item][data-view="inbox"]').click();
    await expect(page.locator('[data-task-id="focus-1"]')).toHaveCount(0);
    await page.locator('[data-sidebar-item][data-view="agenda"]').click();
    await expect(page.getByTestId('todays-focus-section')).toBeVisible();
    await expect(page.getByText('Pay the electricity bill')).toHaveCount(0);
    await expect(keptRows(page)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('focus-after-return.png') });
});

test('completed tasks stay in a project until another view opens (#1302)', async ({ page }, testInfo) => {
    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="garden"]').click();
    await page.locator('[data-task-id="garden-1"] [data-task-complete]').click();
    await page.locator('[data-task-id="garden-3"] [data-task-complete]').click();

    await expect(keptRows(page)).toHaveCount(2);
    const ids = await page.locator('[data-task-id]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-task-id')));
    expect(ids).toEqual(['garden-1', 'garden-2', 'garden-3']);
    await page.screenshot({ path: testInfo.outputPath('project-kept.png') });

    await page.locator('[data-task-id="garden-3"] [data-task-restore-completed]').click();
    await expect(page.locator('[data-task-id="garden-3"]')).not.toHaveAttribute('data-recently-completed', 'true');

    await page.locator('[data-sidebar-item][data-view="waiting"]').click();
    await expect(page.locator('[data-task-id="garden-2"]')).toHaveCount(0);
    await page.locator('[data-sidebar-item][data-view="projects"]').click();
    await page.locator('[data-project-navigation-item][data-project-id="garden"]').click();
    await expect(page.locator('[data-task-id="garden-2"]')).toBeVisible();
    await expect(page.locator('[data-task-id="garden-1"]')).toHaveCount(0);
    await expect(page.locator('[data-task-id="garden-3"]')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('project-after-return.png') });
});

test('completing the last open task keeps the rows instead of an empty project (#1302)', async ({ page }) => {
    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="garden"]').click();
    for (const id of ['garden-1', 'garden-2', 'garden-3']) {
        await page.locator(`[data-task-id="${id}"] [data-task-complete]`).click();
    }
    await expect(keptRows(page)).toHaveCount(3);
});
