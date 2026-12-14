import { expect, test, type Page } from '@playwright/test';
import type { AppData } from '@mindwtr/core';
import { dismissOnboarding } from './seed';

const stamp = '2026-01-01T00:00:00.000Z';
const task = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id, title, status: 'next', tags: [], contexts: [], createdAt: stamp, updatedAt: stamp, rev: 1, ...extra,
});
const project = (id: string, title: string, order: number, extra: Record<string, unknown> = {}) => ({
    id, title, order, status: 'active', color: '#3b82f6', createdAt: stamp, updatedAt: stamp, rev: 1, ...extra,
});
const section = (id: string, title: string, order: number) => ({
    id, projectId: 'p', title, order, createdAt: stamp, updatedAt: stamp, rev: 1,
});

const seed = async (page: Page, keybindingStyle: string) => {
    const today = new Date().toISOString();
    const payload = JSON.stringify({
        tasks: [
            task('t1', 'First step', { projectId: 'p', sectionId: 's1', order: 0, orderNum: 0 }),
            task('t2', 'Second step', { projectId: 'p', sectionId: 's1', order: 1, orderNum: 1 }),
            task('t3', 'Third step', { projectId: 'p', sectionId: 's2', order: 0, orderNum: 0 }),
            task('f1', 'Focus one', { isFocusedToday: true, focusOrder: 0, updatedAt: today }),
            task('f2', 'Focus two', { isFocusedToday: true, focusOrder: 1, updatedAt: today }),
            task('f3', 'Focus three', { isFocusedToday: true, focusOrder: 2, updatedAt: today }),
        ],
        projects: [project('p', 'Launch plan', 0), project('q', 'Quiet project', 1), project('r', 'Rocket project', 2)],
        sections: [section('s1', 'Plan', 0), section('s2', 'Build', 1)],
        areas: [], people: [], settings: { keybindingStyle },
    } as unknown as AppData);
    await dismissOnboarding(page);
    await page.addInitScript((value) => {
        if (localStorage.getItem('mindwtr-data') === null) localStorage.setItem('mindwtr-data', value);
    }, payload);
};

const persistedTask = (page: Page, id: string) => page.evaluate((taskId) => (
    JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks?.find((entry: { id: string }) => entry.id === taskId)
), id);
const rowIds = (page: Page, scope: string) => page.locator(`${scope} [data-task-id]`).evaluateAll(
    (rows) => rows.map((row) => row.getAttribute('data-task-id')),
);

const openProject = async (page: Page) => {
    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="p"]').click({ timeout: 30_000 });
    await expect(page.locator('[data-project-workspace] [data-task-id="t1"]')).toBeVisible({ timeout: 30_000 });
    await page.locator('[data-project-workspace] [data-task-id="t1"] [data-task-view-toggle]').focus();
};

test('Shift+J moves a project task within and across sections, keeps focus, and Ctrl+Z undoes the run (#1683)', async ({ page }, testInfo) => {
    await seed(page, 'vim');
    await openProject(page);
    const toggle = page.locator('[data-project-workspace] [data-task-id="t1"] [data-task-view-toggle]');

    await page.keyboard.press('Shift+J');
    await expect.poll(() => rowIds(page, '[data-project-workspace]')).toEqual(['t2', 't1', 't3']);
    await expect(toggle).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('project-move-down.png') });

    await page.keyboard.press('Shift+J');
    await expect.poll(async () => (await persistedTask(page, 't1'))?.sectionId).toBe('s2');
    await expect.poll(() => rowIds(page, '[data-project-workspace]')).toEqual(['t2', 't1', 't3']);
    await expect(toggle).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('project-move-across-section.png') });

    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await persistedTask(page, 't1'))?.sectionId).toBe('s1');
    await expect.poll(() => rowIds(page, '[data-project-workspace]')).toEqual(['t1', 't2', 't3']);
});

test('three fast presses move the same task three places (#1683)', async ({ page }) => {
    await seed(page, 'standard');
    await openProject(page);
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(async () => (await persistedTask(page, 't1'))?.sectionId).toBe('s2');
    await expect.poll(() => rowIds(page, '[data-project-workspace]')).toEqual(['t2', 't3', 't1']);
});

test('a sorted project shows the sorted hint and keeps its order (#1683)', async ({ page }) => {
    await seed(page, 'vim');
    await page.addInitScript(() => {
        const data = JSON.parse(localStorage.getItem('mindwtr-data') || '{}');
        data.projects = data.projects.map((entry: { id: string }) => (entry.id === 'p' ? { ...entry, taskSortBy: 'title' } : entry));
        localStorage.setItem('mindwtr-data', JSON.stringify(data));
    });
    await openProject(page);
    const before = await rowIds(page, '[data-project-workspace]');
    await page.keyboard.press('Shift+J');
    await expect(page.getByText("This list is sorted, so tasks can't be moved here.")).toBeVisible();
    expect(await rowIds(page, '[data-project-workspace]')).toEqual(before);
});

test('Alt+Up reorders Today\'s Focus (#1683)', async ({ page }, testInfo) => {
    await seed(page, 'emacs');
    await page.goto('/?view=agenda');
    const row = page.getByRole('button', { name: 'Toggle task details: Focus three' }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.focus();
    await page.keyboard.press('Alt+ArrowUp');
    await expect.poll(async () => (await rowIds(page, '[data-main-content]')).slice(0, 3)).toEqual(['f1', 'f3', 'f2']);
    await expect(row).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('focus-move-up.png') });
});

test('Shift+K moves a project up in the projects panel (#1683)', async ({ page }, testInfo) => {
    await seed(page, 'vim');
    await page.goto('/?view=projects');
    const rocket = page.locator('[data-project-navigation-item][data-project-id="r"]');
    await expect(rocket).toBeVisible({ timeout: 30_000 });
    await rocket.focus();
    await page.keyboard.press('Shift+K');
    await expect.poll(() => page.locator('[data-project-navigation-item]').evaluateAll(
        (rows) => rows.map((row) => row.getAttribute('data-project-id')),
    )).toEqual(['p', 'r', 'q']);
    await expect(rocket).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('projects-panel-move-up.png') });
});

test('Shift+J moves a card within its Board column (#1683)', async ({ page }, testInfo) => {
    await seed(page, 'vim');
    await page.goto('/?view=board');
    const card = page.getByRole('button', { name: /Focus one/ }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.focus();
    await page.keyboard.press('Shift+J');
    await expect.poll(async () => {
        const ids = await rowIds(page, '[data-main-content]');
        return ids.indexOf('f1') > ids.indexOf('f2');
    }).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('board-move-down.png') });
});

test('o adds tasks right below the selected task in a project, Enter keeps adding, Esc stops (#1683)', async ({ page }, testInfo) => {
    await seed(page, 'vim');
    await openProject(page);
    await page.keyboard.press('o');
    const field = page.getByRole('combobox', { name: 'New task below' });
    await expect(field).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('insert-below-open.png') });
    await field.fill('Inserted one');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('combobox', { name: 'New task below' })).toHaveValue('');
    await page.getByRole('combobox', { name: 'New task below' }).fill('Inserted two');
    await page.keyboard.press('Enter');
    await expect.poll(async () => {
        const titles = await page.locator('[data-project-workspace] [data-task-id]').evaluateAll(
            (rows) => rows.map((row) => row.querySelector('[data-task-view-toggle]')?.textContent?.trim() ?? ''),
        );
        return titles.map((title) => title.replace(/^Toggle task details: /, ''));
    }).toEqual(['First step', 'Inserted one', 'Inserted two', 'Second step', 'Third step']);
    await page.screenshot({ path: testInfo.outputPath('insert-below-after-two.png') });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-inline-task-insert]')).toHaveCount(0);
});

test('Shift+O opens the field above the selected task (#1683)', async ({ page }) => {
    await seed(page, 'standard');
    await openProject(page);
    await page.keyboard.press('Shift+O');
    await expect(page.getByRole('combobox', { name: 'New task above' })).toBeFocused();
    const order = await page.locator('[data-project-workspace] [data-task-id], [data-project-workspace] [data-inline-task-insert]').evaluateAll(
        (rows) => rows.map((row) => row.getAttribute('data-task-id') ?? 'insert'),
    );
    expect(order.slice(0, 2)).toEqual(['insert', 't1']);
});

test('Save as manual order keeps the sorted order and switches the sort to Default (#1683)', async ({ page }, testInfo) => {
    await seed(page, 'vim');
    await page.addInitScript(() => {
        const data = JSON.parse(localStorage.getItem('mindwtr-data') || '{}');
        data.projects = data.projects.map((entry: { id: string }) => (entry.id === 'p' ? { ...entry, taskSortBy: 'title' } : entry));
        data.tasks = data.tasks.map((entry: { id: string }) => (
            entry.id === 't1' ? { ...entry, order: 1, orderNum: 1 } : entry.id === 't2' ? { ...entry, order: 0, orderNum: 0 } : entry
        ));
        localStorage.setItem('mindwtr-data', JSON.stringify(data));
    });
    await openProject(page);
    const before = await rowIds(page, '[data-project-workspace]');
    expect(before).toEqual(['t1', 't2', 't3']);
    await page.getByRole('button', { name: 'More options: Sections' }).click();
    await page.screenshot({ path: testInfo.outputPath('sort-once-menu.png') });
    await page.getByRole('menuitem', { name: 'Save as manual order' }).click();
    await expect.poll(async () => page.evaluate(() => (
        JSON.parse(localStorage.getItem('mindwtr-data') || '{}').projects?.find((entry: { id: string }) => entry.id === 'p')?.taskSortBy
    ))).toBe('default');
    expect(await rowIds(page, '[data-project-workspace]')).toEqual(before);
    await expect(page.getByText('This order is now the manual order.')).toBeVisible();
    await page.keyboard.press('Shift+J');
    await expect.poll(() => rowIds(page, '[data-project-workspace]')).toEqual(['t2', 't1', 't3']);
});

test('Emacs Ctrl+O opens the field below the selected task (#1683)', async ({ page }) => {
    await seed(page, 'emacs');
    await openProject(page);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('combobox', { name: 'New task below' })).toBeFocused();
});

test.describe('on macOS', () => {
    test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' });

    test('Ctrl+Cmd+Down moves the selected task (#1683)', async ({ page }) => {
        await seed(page, 'standard');
        await openProject(page);
        await page.keyboard.press('Control+Meta+ArrowDown');
        await expect.poll(() => rowIds(page, '[data-project-workspace]')).toEqual(['t2', 't1', 't3']);
    });
});
