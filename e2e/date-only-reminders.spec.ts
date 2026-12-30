import { expect, test } from '@playwright/test';
import { dismissOnboarding, localDateKey, seedAppData } from './seed';

const EDITORS = [
    { name: 'inline', presentation: 'inline', width: 1000 },
    { name: 'side pane', presentation: 'inline', width: 1280 },
    { name: 'modal', presentation: 'modal', width: 1280 },
] as const;

for (const { name, presentation, width } of EDITORS) {
    test(`date-only reminders remain date-only in the ${name} editor`, async ({ page }, testInfo) => {
        const dueDate = localDateKey(7);
        await page.setViewportSize({ width, height: 720 });
        await dismissOnboarding(page);
        await seedAppData(page, {
            tasks: [{ id: 'date-only', title: 'Date-only appointment', status: 'inbox', dueDate }],
            settings: { dateOnlyDueReminderTime: '09:00', gtd: { taskEditor: { presentation } } },
        });
        await page.goto('/');
        await page.locator('[data-sidebar-item][data-view="inbox"]').click();
        await page.getByText('Date-only appointment', { exact: true }).dblclick();
        await page.getByRole('button', { name: /^Due Date/ }).click();
        const policy = page.getByRole('combobox', { name: 'Start/due reminders', exact: true });
        if (!await policy.isVisible()) await page.getByRole('button', { name: /^Start\/due reminders:/ }).click();
        await expect(page.getByText(/Due reminder: 09:00 · date-only default/)).toBeVisible();
        const advance = page.getByRole('combobox', { name: 'Advance reminder', exact: true });
        await expect(advance).toBeEnabled();
        await advance.selectOption('1440');
        await policy.selectOption('skip');
        await expect(advance).toBeDisabled();
        await policy.scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`date-only-${name.replace(' ', '-')}.png`) });
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => page.evaluate(() => {
            const task = JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks?.find((entry: { id: string }) => entry.id === 'date-only');
            return { dueDate: task?.dueDate, reminderPolicy: task?.reminderPolicy, lead: task?.dueReminderLeadMinutes };
        })).toEqual({ dueDate, reminderPolicy: 'skip', lead: 1440 });
    });
}

test('date-only reminder settings persist independently without editing tasks', async ({ page }, testInfo) => {
    const dueDate = localDateKey(7);
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'unchanged', title: 'Leave dates alone', status: 'inbox', dueDate }],
        settings: { timeFormat: '24h' },
    });
    await page.goto('/?view=settings');
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    const start = page.getByRole('textbox', { name: 'Date-only start reminders', exact: true });
    const due = page.getByRole('textbox', { name: 'Date-only due reminders', exact: true });
    await expect(start).toHaveValue('');
    await expect(due).toHaveValue('');
    await due.fill('09:00');
    await due.press('Tab');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data') || '{}').settings?.dateOnlyDueReminderTime)).toBe('09:00');
    await start.fill('08:00');
    await start.press('Tab');
    await page.getByRole('button', { name: 'Date-only due reminders: Off', exact: true }).click();
    await expect.poll(() => page.evaluate(() => {
        const data = JSON.parse(localStorage.getItem('mindwtr-data') || '{}');
        return { start: data.settings?.dateOnlyStartReminderTime, due: data.settings?.dateOnlyDueReminderTime, date: data.tasks?.find((entry: { id: string }) => entry.id === 'unchanged')?.dueDate };
    })).toEqual({ start: '08:00', due: '', date: dueDate });
    await page.screenshot({ path: testInfo.outputPath('date-only-settings.png') });
});

test('a reminder that came due while the app was closed shows once at the next start', async ({ page }) => {
    const now = Date.now();
    await page.addInitScript(() => {
        const shown = () => JSON.parse(sessionStorage.getItem('shown-notifications') || '[]') as string[];
        class RecordedNotification {
            static permission = 'granted';
            constructor(title: string) {
                sessionStorage.setItem('shown-notifications', JSON.stringify([...shown(), title]));
            }
        }
        Object.defineProperty(window, 'Notification', { configurable: true, value: RecordedNotification });
    });
    await page.addInitScript((at) => {
        const name = 'mindwtr:reminders:last-check:v1';
        if (!localStorage.getItem(name)) localStorage.setItem(name, JSON.stringify({ at, dateOnly: {} }));
    }, now - 2 * 60 * 60_000);
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [{ id: 'missed', title: 'Call the dentist', status: 'next', dueDate: new Date(now - 60 * 60_000).toISOString() }],
        settings: { notificationsEnabled: true },
    });
    const shown = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('shown-notifications') || '[]'));
    const lastCheck = () => page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr:reminders:last-check:v1') || '{}').at);
    await page.goto('/');
    await expect(page.locator('[data-sidebar-item][data-view="inbox"]')).toBeVisible({ timeout: 20_000 });
    await expect.poll(shown).toEqual(['Call the dentist']);
    await expect.poll(lastCheck).toBeGreaterThanOrEqual(now);
    await page.reload();
    await expect(page.locator('[data-sidebar-item][data-view="inbox"]')).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(await shown()).toEqual(['Call the dentist']);
});
