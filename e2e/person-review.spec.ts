import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding } from './seed';

const timestamp = '2026-09-01T00:00:00.000Z';

const seedPeople = async (page: Page) => {
    await dismissOnboarding(page);
    await page.addInitScript((at) => {
        if (localStorage.getItem('mindwtr-data')) return;
        const waitingSince = new Date(Date.now() - 12 * 24 * 60 * 60 * 1000).toISOString();
        localStorage.setItem('mindwtr-data', JSON.stringify({
            tasks: [
                { id: 'assigned', title: 'Await the budget', status: 'waiting', assignedTo: 'Alex', waitingSince },
                { id: 'context', title: 'Discuss the design', status: 'next', contexts: ['@Alex'] },
                { id: 'both', title: 'Confirm the dates', status: 'waiting', assignedTo: 'Alex', contexts: ['@Alex'] },
                { id: 'captured', title: 'Ask about the venue', status: 'inbox', assignedTo: 'Alex' },
                { id: 'finished', title: 'Previous meeting', status: 'done', assignedTo: 'Alex', completedAt: at },
                { id: 'other', title: 'Unrelated action', status: 'next', contexts: ['@Alexander'] },
                { id: 'sam', title: 'Signed lease', status: 'waiting', assignedTo: 'Sam' },
            ].map(task => ({ createdAt: at, updatedAt: at, tags: [], contexts: [], ...task })),
            people: [
                { id: 'alex', name: 'Alex', createdAt: at, updatedAt: at },
                { id: 'sam', name: 'Sam', createdAt: at, updatedAt: at },
            ],
            projects: [], areas: [], sections: [],
            settings: { gtd: { autoArchiveDays: 0 } },
        }));
    }, timestamp);
};

const expectAlexPage = async (page: Page) => {
    await expect(page.getByRole('heading', { level: 2, name: 'Alex' })).toBeVisible();
    const waiting = page.getByRole('region', { name: /^Waiting For/ });
    const discuss = page.getByRole('region', { name: /^To discuss/ });
    for (const title of ['Await the budget', 'Confirm the dates']) {
        await expect(waiting.getByText(title, { exact: true })).toHaveCount(1);
    }
    await expect(waiting.getByText(/Waiting since .* · 12 days/)).toBeVisible();
    for (const title of ['Discuss the design', 'Ask about the venue']) {
        await expect(discuss.getByText(title, { exact: true })).toHaveCount(1);
    }
    for (const title of ['Previous meeting', 'Unrelated action', 'Signed lease']) {
        await expect(page.getByText(title, { exact: true })).toHaveCount(0);
    }
};

test('Manage People opens the person page with what you wait for and what to discuss', async ({ page }, testInfo) => {
    await seedPeople(page);
    await page.goto('/?view=settings');
    await page.getByRole('button', { name: 'Manage', exact: true }).click();
    await page.locator('[data-settings-key="managePeople"]').click();
    const open = page.getByRole('button', { name: /Open the page for Alex: 5 tasks/ });
    await expect(open).toBeVisible();
    await open.focus();
    await open.press('Enter');

    await expectAlexPage(page);
    await page.screenshot({ path: testInfo.outputPath('person-page.png'), fullPage: true });

    await page.getByRole('button', { name: 'All tasks', exact: true }).click();
    const search = page.getByRole('dialog');
    await expect(search.getByRole('textbox', { name: 'Search', exact: true })).toHaveValue('person:"Alex"');
    for (const title of ['Await the budget', 'Discuss the design', 'Confirm the dates', 'Previous meeting']) {
        await expect(search.getByText(title, { exact: true })).toHaveCount(1);
    }
    await expect(search.getByText('Unrelated action', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr-data')!).tasks);
    expect(persisted.find((task: { id: string }) => task.id === 'context').assignedTo).toBeUndefined();
    expect(persisted.find((task: { id: string }) => task.id === 'both').contexts).toEqual(['@Alex']);
});

test('the person page works from the keyboard, survives a reload and goes Back to Waiting For', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Mouse side buttons are dispatched through Chromium DevTools.');
    await seedPeople(page);
    await page.goto('/?view=waiting');
    await page.getByRole('combobox', { name: 'Group' }).click();
    await page.getByRole('option', { name: 'People' }).click();
    await page.getByRole('button', { name: 'Open the page for Alex' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/view=person(%3A|:)Alex/);
    await expectAlexPage(page);

    const main = page.locator('main');
    await main.focus();
    await page.keyboard.press('j');
    await page.keyboard.press('e');
    await expect(page.locator(':focus')).toHaveValue('Await the budget');
    await page.keyboard.press('Escape');

    await page.reload();
    await expectAlexPage(page);

    const mouse = await page.context().newCDPSession(page);
    const point = { x: 900, y: 500, button: 'back' as const, clickCount: 1 };
    await mouse.send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', buttons: 8 });
    await mouse.send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', buttons: 0 });
    await expect(page.getByRole('heading', { name: 'Waiting For' })).toBeVisible();
});

test('Waiting For grouped by person shows how long each item waits and opens the person page', async ({ page }, testInfo) => {
    await seedPeople(page);
    await page.goto('/?view=waiting');
    await page.getByRole('combobox', { name: 'Group' }).click();
    await page.getByRole('option', { name: 'People' }).click();
    await expect(page.getByText(/Waiting since .* · 12 days/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('waiting-grouped-by-person.png'), fullPage: true });

    await page.getByRole('button', { name: 'Open the page for Alex' }).click();
    await expectAlexPage(page);
});

test('the To discuss list reorders by keyboard and mouse and keeps the order on this device after leaving the page', async ({ page }, testInfo) => {
    await seedPeople(page);
    await page.goto('/?view=person:Alex');
    await expect(page.getByRole('heading', { level: 2, name: 'Alex' })).toBeVisible({ timeout: 30_000 });
    await expectAlexPage(page);
    const discuss = page.getByRole('region', { name: /^To discuss/ });
    const rowIds = () => discuss.locator('[data-task-id]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-task-id')));
    const dataBefore = await page.evaluate(() => localStorage.getItem('mindwtr-data'));
    await expect.poll(rowIds).toEqual(['context', 'captured']);
    await page.screenshot({ path: testInfo.outputPath('person-order-before.png'), fullPage: true });

    const venueHandle = discuss.getByRole('button', { name: 'Reorder task: Ask about the venue' });
    const announcement = page.locator('[id^="DndLiveRegion"]').first();
    const pickUpWithSpace = async () => {
        await page.keyboard.press('Space');
        await expect(venueHandle).toHaveAttribute('aria-pressed', 'true');
        await page.evaluate(() => new Promise((resolve) => window.setTimeout(resolve, 0)));
    };
    await venueHandle.focus();
    await pickUpWithSpace();
    await page.keyboard.press('ArrowUp');
    await expect(announcement).toHaveText('Ask about the venue. Position 1 of 2');
    await page.keyboard.press('Escape');
    await expect(announcement).toHaveText('Cancel. Ask about the venue. Position 2 of 2');
    await expect.poll(rowIds).toEqual(['context', 'captured']);
    await expect(venueHandle).toBeFocused();
    await expect(page).toHaveURL(/view=person(%3A|:)Alex/);
    expect(await page.evaluate(() => localStorage.getItem('mindwtr:view:person:v1'))).toBeNull();

    await pickUpWithSpace();
    await expect(announcement).toHaveText('Ask about the venue. Position 2 of 2');
    await page.keyboard.press('ArrowUp');
    await expect(announcement).toHaveText('Ask about the venue. Position 1 of 2');
    await page.keyboard.press('Space');
    await expect.poll(rowIds).toEqual(['captured', 'context']);
    await expect(venueHandle).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('person-order-after.png'), fullPage: true });

    await expect(page.getByRole('region', { name: /^Waiting For/ }).locator('[data-task-id]'))
        .toHaveCount(2);
    expect(await page.evaluate(() => localStorage.getItem('mindwtr-data'))).toBe(dataBefore);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mindwtr:view:person:v1')!)))
        .toEqual({ alex: ['captured', 'context'] });

    await page.goto('/?view=waiting');
    await expect(page.getByRole('heading', { name: 'Waiting For' })).toBeVisible();
    await page.goto('/?view=person:Alex');
    await expectAlexPage(page);
    await expect.poll(rowIds).toEqual(['captured', 'context']);
    await page.screenshot({ path: testInfo.outputPath('person-order-reopened.png'), fullPage: true });

    const designHandle = discuss.getByRole('button', { name: 'Reorder task: Discuss the design' });
    const from = await designHandle.boundingBox();
    const to = await venueHandle.boundingBox();
    await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(from!.x + from!.width / 2, to!.y - 10, { steps: 10 });
    await page.mouse.up();
    await expect.poll(rowIds).toEqual(['context', 'captured']);
});
