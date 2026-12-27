import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding } from './seed';

const STAMP = '2026-09-15T12:00:00.000Z';
const BASE = { createdAt: STAMP, updatedAt: STAMP };
const WEDNESDAY = '2026-09-16';

const open = async (page: Page, view: string) => {
    await page.clock.setFixedTime(`${WEDNESDAY}T12:00:00`);
    await dismissOnboarding(page);
    await page.addInitScript((data) => {
        localStorage.setItem('mindwtr:view:projects:v1', JSON.stringify({ showDeferredProjects: true, showArchivedProjects: true }));
        if (!localStorage.getItem('mindwtr-data')) localStorage.setItem('mindwtr-data', data);
    }, JSON.stringify({
        projects: [
            { ...BASE, id: 'alpha', title: 'Alpha', status: 'active', order: 0, color: '#4f8cf7', tagIds: [] },
            { ...BASE, id: 'beta', title: 'Beta', status: 'active', order: 1, color: '#4f8cf7', tagIds: [] },
            { ...BASE, id: 'later', title: 'Later', status: 'someday', order: 2, color: '#4f8cf7', tagIds: [] },
            { ...BASE, id: 'old', title: 'Old', status: 'archived', order: 3, color: '#4f8cf7', tagIds: [] },
        ],
        tasks: ['First', 'Second'].map((title, order) => ({
            ...BASE, id: title.toLowerCase(), title, order, status: 'next', projectId: 'alpha', dueDate: WEDNESDAY, tags: [], contexts: [],
        })),
        sections: [], areas: [], people: [], settings: { gtd: { autoArchiveDays: 0 } },
    }));
    await page.goto(`/?view=${view}`);
};

const projectRow = (page: Page, id: string) => page.locator(`[data-project-navigation-item][data-project-id="${id}"]`);
const duplicateItem = (page: Page) => page.getByRole('menuitem', { name: 'Duplicate', exact: true });

test('a right click on a project row opens its menu, and one on a second row replaces it', async ({ page }) => {
    await open(page, 'projects');
    await projectRow(page, 'beta').click({ button: 'right' });
    await expect(duplicateItem(page)).toBeFocused();
    const firstMenu = await page.getByRole('menu').boundingBox();

    await projectRow(page, 'alpha').click({ button: 'right' });

    await expect(page.getByRole('menu')).toHaveCount(1);
    await expect.poll(async () => (await page.getByRole('menu').boundingBox())?.y).toBeLessThan(firstMenu!.y);
    await page.waitForTimeout(100);
    await expect(duplicateItem(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).projects
        .filter(({ title }: { title: string }) => title.startsWith('Alpha')).length)).toBe(2);
});

test('Escape and an outside click close the project menu', async ({ page }) => {
    await open(page, 'projects');
    await projectRow(page, 'beta').click({ button: 'right' });
    await expect(duplicateItem(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(projectRow(page, 'beta')).toBeFocused();

    await projectRow(page, 'beta').click({ button: 'right' });
    await expect(duplicateItem(page)).toBeVisible();
    await projectRow(page, 'alpha').click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.waitForTimeout(100);
    await expect(projectRow(page, 'alpha')).toBeFocused();
    await expect(projectRow(page, 'alpha')).toHaveAttribute('aria-pressed', 'true');
});

for (const key of ['Shift+F10', 'ContextMenu']) {
    test(`${key} opens the project menu at the focused row`, async ({ page }) => {
        await open(page, 'projects');
        const row = projectRow(page, 'beta');
        await row.focus();
        await page.keyboard.press(key);
        await expect(duplicateItem(page)).toBeFocused();
        const [menuBox, rowBox] = [await page.getByRole('menu').boundingBox(), await row.boundingBox()];
        expect(Math.abs(menuBox!.y - rowBox!.y)).toBeLessThan(80);
        await page.keyboard.press('Escape');
        await expect(row).toBeFocused();
    });
}

test('the project menu opens from a listed task and from deferred and archived rows', async ({ page }) => {
    await open(page, 'projects');
    await page.locator('button[aria-label="Alpha (2)"]').click();
    const listed = page.locator('[data-project-navigation-root]').getByRole('button', { name: 'First', exact: true });
    for (const [target, row] of [[listed, 'alpha'], [projectRow(page, 'later'), 'later'], [projectRow(page, 'old'), 'old']] as const) {
        await target.click({ button: 'right' });
        await expect(duplicateItem(page)).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toHaveCount(0);
        await expect(projectRow(page, row)).toBeFocused();
    }
});

for (const view of ['next', 'calendar']) {
    test(`a right click on a second task replaces the task menu (${view})`, async ({ page }) => {
        await open(page, view);
        const task = (id: string) => page.locator(`[data-main-content] [data-task-id="${id}"]`).first();
        const menu = page.locator('[role="menu"]').first();
        const [top, bottom] = (await task('first').boundingBox())!.y < (await task('second').boundingBox())!.y ? ['first', 'second'] : ['second', 'first'];
        await task(bottom).click({ button: 'right' });
        await expect(menu).toBeVisible();
        const firstMenuLeft = (await menu.boundingBox())!.x;
        await task(top).click({ button: 'right', position: { x: 12, y: 8 } });
        await expect.poll(async () => (await menu.boundingBox())?.x).toBeLessThan(firstMenuLeft);
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);

        await task(top).click({ button: 'right', position: { x: 12, y: 8 } });
        await expect(menu).toBeVisible();
        await page.mouse.click(4, 4);
        await expect(menu).toHaveCount(0);
    });

    for (const key of ['Shift+F10', 'ContextMenu']) {
        test(`${key} opens the task menu (${view})`, async ({ page }) => {
            await open(page, view);
            const task = page.locator('[data-main-content] [data-task-id="first"]').first();
            const focusable = view === 'calendar' ? task : task.locator('[data-task-edit-trigger], [data-task-view-toggle]').first();
            await focusable.focus();
            await page.keyboard.press(key);
            await expect(page.locator('[role="menu"]').first()).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.locator('[role="menu"]')).toHaveCount(0);
        });
    }
}
