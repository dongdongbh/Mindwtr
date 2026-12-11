import { expect, test } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

for (const [field, label] of [
    ['startTime', 'Start Date'],
    ['dueDate', 'Due Date'],
    ['reviewAt', 'Review Date'],
] as const) {
    test.describe(label, () => {
        test.beforeEach(async ({ page }) => {
            await dismissOnboarding(page);
            await seedAppData(page, {
                projects: [{ id: 'garden', title: 'Garden project' }],
                tasks: [{ id: 'dated-task', title: 'Order seeds', status: 'next', projectId: 'garden', [field]: '2026-09-01' }],
                settings: { language: 'en', dateFormat: 'ymd' },
            });
            await page.goto('/?view=projects');
            await page.locator('[data-project-navigation-item][data-project-id="garden"]').click();
            await page.getByText('Order seeds', { exact: true }).click({ button: 'right' });
            await page.getByRole('menuitem', { name: `${label}…`, exact: true }).click();
        });

        test(`${label} calendar opens inline and stays open while choosing a date`, async ({ page }) => {
            const dialog = page.getByRole('dialog', { name: label, exact: true });
            const input = dialog.getByRole('textbox', { name: label, exact: true });
            await expect(input).toBeFocused();
            const calendar = dialog.getByRole('group', { name: `${label} Calendar`, exact: true });
            await expect(calendar).toBeVisible();
            await expect(page.getByRole('dialog', { name: `${label} Calendar`, exact: true })).toHaveCount(0);
            await calendar.getByRole('button', { name: 'Calendar: Next month', exact: true }).click();
            await expect(calendar).toBeVisible();
            await calendar.getByRole('button', { name: 'Calendar: Previous month', exact: true }).click();
            await expect(calendar).toBeVisible();
            await calendar.getByRole('button', { name: 'Wednesday, September 2, 2026', exact: true }).click();
            await expect(input).toHaveValue('2026-09-02');
            await dialog.getByRole('button', { name: 'Save', exact: true }).click();
            await expect.poll(() => page.evaluate((field) => {
                const data = JSON.parse(localStorage.getItem('mindwtr-data')!);
                return data.tasks.find((task: { id: string }) => task.id === 'dated-task')[field];
            }, field)).toBe('2026-09-02');
        });

        test(`${label} clears visibly before Save and remains cleared after reload`, async ({ page }) => {
            const input = page.getByRole('textbox', { name: label, exact: true });
            await expect(input).toHaveValue('2026-09-01');
            await expect(input).toBeFocused();
            await page.getByRole('button', { name: `Clear ${label}`, exact: true }).click();
            await page.waitForTimeout(150);
            await expect(input).toHaveValue('');
            const savedDate = () => page.evaluate(({ field }) => {
                const data = JSON.parse(localStorage.getItem('mindwtr-data')!);
                return data.tasks.find((task: { id: string }) => task.id === 'dated-task')[field] ?? null;
            }, { field });
            expect(await savedDate()).toBe('2026-09-01');
            await page.getByRole('button', { name: 'Save', exact: true }).click();
            await expect.poll(savedDate).toBeNull();
            await page.reload();
            await expect(page.getByText('Order seeds', { exact: true })).toBeVisible();
            expect(await savedDate()).toBeNull();
        });
    });
}

test('mouse hover opens panels without focus changes or saving a date draft', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        projects: [{ id: 'garden', title: 'Garden project' }],
        tasks: [{ id: 'dated-task', title: 'Order seeds', status: 'next', projectId: 'garden', dueDate: '2026-09-01' }],
        settings: { language: 'en', dateFormat: 'ymd' },
    });
    await page.goto('/?view=projects');
    await page.locator('[data-project-navigation-item][data-project-id="garden"]').click();
    await page.getByText('Order seeds', { exact: true }).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'More options', exact: true });
    const copy = page.getByRole('menuitem', { name: 'Copy…', exact: true });
    await copy.hover();
    await expect(copy).toHaveAttribute('aria-expanded', 'false');
    const copyPanel = page.getByRole('dialog', { name: 'Copy…', exact: true });
    await expect(copyPanel).toBeVisible();
    await expect(menu).toBeFocused();
    await page.getByRole('menuitem', { name: 'Move to…', exact: true }).hover();
    await copyPanel.hover();
    await page.waitForTimeout(350);
    await expect(copyPanel).toBeVisible();
    await page.getByRole('menuitem', { name: 'Due Date…', exact: true }).click();
    const dueDialog = page.getByRole('dialog', { name: 'Due Date', exact: true });
    const calendar = dueDialog.getByRole('group', { name: 'Due Date Calendar', exact: true });
    await expect(calendar).toBeVisible();
    await calendar.getByRole('button', { name: 'Wednesday, September 2, 2026', exact: true }).click();
    const input = dueDialog.getByRole('textbox', { name: 'Due Date', exact: true });
    await expect(input).toHaveValue('2026-09-02');
    await page.getByRole('menuitem', { name: 'Move to…', exact: true }).hover();
    await page.waitForTimeout(350);
    await expect(input).toHaveValue('2026-09-02');
    const savedDate = () => page.evaluate(() => {
        const data = JSON.parse(localStorage.getItem('mindwtr-data')!);
        return data.tasks.find((task: { id: string }) => task.id === 'dated-task').dueDate;
    });
    expect(await savedDate()).toBe('2026-09-01');
    await dueDialog.getByRole('textbox', { name: 'Due time', exact: true }).fill('09:30');
    await dueDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(savedDate).toBe('2026-09-02T09:30');
});

test('keyboard reaches every date submenu control in a short Tab cycle and Escape steps back one level (#1660)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'dated-task', title: 'Order seeds', status: 'next', dueDate: '2026-09-15' }],
        settings: { language: 'en', dateFormat: 'ymd', keybindingStyle: 'standard' },
    });
    await page.goto('/?view=next');
    await page.locator('[data-task-id="dated-task"] [data-task-view-toggle]').focus();
    await page.keyboard.press('.');
    const menu = page.getByRole('menu', { name: 'More options', exact: true });
    await expect(menu).toBeVisible();
    await page.keyboard.press('d');
    const dialog = page.getByRole('dialog', { name: 'Due Date', exact: true });
    const dateInput = dialog.getByRole('textbox', { name: 'Due Date', exact: true });
    await expect(dateInput).toBeFocused();

    for (let step = 0; step < 5; step += 1) await page.keyboard.press('Tab');
    const selectedDay = dialog.getByRole('button', { name: 'Tuesday, September 15, 2026', exact: true });
    await expect(selectedDay).toBeFocused();
    await page.keyboard.press('ArrowRight');
    const nextDay = dialog.getByRole('button', { name: 'Wednesday, September 16, 2026', exact: true });
    await expect(nextDay).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dateInput).toHaveValue('2026-09-16');

    for (let step = 0; step < 9; step += 1) await page.keyboard.press('Tab');
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dateInput).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Due Date…', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
});

test('date submenu keeps the date field compact and spaces the calendar below the date row (#1661)', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'dated-task', title: 'Order seeds', status: 'next', dueDate: '2026-09-01T09:30' }],
        settings: { language: 'en', dateFormat: 'ymd' },
    });
    await page.goto('/?view=next');
    await page.getByText('Order seeds', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Due Date…', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Due Date', exact: true });
    const calendar = dialog.getByRole('group', { name: 'Due Date Calendar', exact: true });
    await expect(calendar).toBeVisible();
    const dateBox = await dialog.getByRole('textbox', { name: 'Due Date', exact: true }).boundingBox();
    const timeBox = await dialog.getByRole('textbox', { name: 'Due time', exact: true }).boundingBox();
    const calendarBox = await calendar.boundingBox();
    expect(dateBox).not.toBeNull();
    expect(timeBox).not.toBeNull();
    expect(calendarBox).not.toBeNull();
    expect(dateBox!.width).toBeLessThanOrEqual(timeBox!.width * 1.5);
    expect(calendarBox!.y - Math.max(dateBox!.y + dateBox!.height, timeBox!.y + timeBox!.height)).toBeGreaterThanOrEqual(10);
});

test('hovering a date row opens its inline calendar beside the menu without overlapping it', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 640 });
    await dismissOnboarding(page);
    await seedAppData(page, {
        projects: [{ id: 'garden', title: 'Garden project' }],
        tasks: [{ id: 'dated-task', title: 'Order seeds', status: 'next', projectId: 'garden', startTime: '2026-09-01' }],
        settings: { language: 'en', dateFormat: 'ymd' },
    });
    await page.goto('/?view=next');
    const row = page.locator('[data-task-id="dated-task"]');
    const rowBox = await row.boundingBox();
    expect(rowBox).not.toBeNull();
    await row.click({ button: 'right', position: { x: Math.max(10, Math.floor(rowBox!.width - 20)), y: 12 } });
    const menu = page.getByRole('menu', { name: 'More options', exact: true });
    await menu.getByRole('menuitem', { name: 'Start Date…', exact: true }).hover();
    const dialog = page.getByRole('dialog', { name: 'Start Date', exact: true });
    const calendar = dialog.getByRole('group', { name: 'Start Date Calendar', exact: true });
    await expect(calendar).toBeVisible();
    const menuBox = await menu.boundingBox();
    const dialogBox = await dialog.boundingBox();
    const calendarBox = await calendar.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(dialogBox).not.toBeNull();
    expect(calendarBox).not.toBeNull();
    const separatedHorizontally = dialogBox!.x >= menuBox!.x + menuBox!.width - 1
        || dialogBox!.x + dialogBox!.width <= menuBox!.x + 1;
    expect(separatedHorizontally).toBe(true);
    expect(calendarBox!.x).toBeGreaterThanOrEqual(dialogBox!.x);
    expect(calendarBox!.x + calendarBox!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 1);
    expect(calendarBox!.y).toBeGreaterThanOrEqual(dialogBox!.y);
    expect(calendarBox!.y + calendarBox!.height).toBeLessThanOrEqual(dialogBox!.y + dialogBox!.height + 1);
    await calendar.getByRole('button', { name: 'Wednesday, September 2, 2026', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => page.evaluate(() => {
        const data = JSON.parse(localStorage.getItem('mindwtr-data')!);
        return data.tasks.find((task: { id: string }) => task.id === 'dated-task').startTime;
    })).toBe('2026-09-02');
});
