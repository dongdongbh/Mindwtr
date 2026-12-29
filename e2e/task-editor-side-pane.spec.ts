import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

const seed = async (page: Page, settings: Record<string, unknown> = { keybindingStyle: 'vim' }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        tasks: [
            { id: 'first', title: 'Book flights', status: 'next' },
            { id: 'second', title: 'Call the bank', status: 'next' },
            { id: 'third', title: 'Water the plants', status: 'next' },
        ],
        settings,
    });
};

const pane = (page: Page) => page.locator('[data-task-editor-pane]');
const title = (page: Page) => page.getByRole('combobox', { name: 'Title', exact: true });
const readTask = (page: Page, id: string) => page.evaluate((taskId) => (
    JSON.parse(localStorage.getItem('mindwtr-data') || '{}').tasks?.find((task: { id: string }) => task.id === taskId)
), id);
const paneWidth = (page: Page) => pane(page).evaluate((element) => Math.round(element.getBoundingClientRect().width));

test('a wide window edits the task in a pane beside the list', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();

    await expect(pane(page)).toBeVisible();
    await expect(pane(page).getByRole('combobox', { name: 'Title', exact: true })).toHaveValue('Book flights');
    await expect(page.locator('[data-task-id="first"][data-open-in-editor-pane]')).toBeVisible();
    const save = pane(page).getByRole('button', { name: 'Save', exact: true });
    await expect(save).toBeDisabled();

    await title(page).fill('Book flights to Lisbon');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(pane(page)).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(page.locator('[data-task-id="first"]')).toContainText('Book flights to Lisbon');

    await title(page).press('Escape');
    await expect(pane(page)).toHaveCount(0);
    await expect(page.locator('[data-task-id="first"]')).toBeFocused();
});

test('the list keeps its keys while the pane is open, and e opens the selected task in the pane', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    await expect(pane(page)).toBeVisible();

    await page.locator('[data-task-id="second"] [data-task-view-toggle]').focus();
    await page.keyboard.press('j');
    await page.keyboard.press('e');
    await expect(title(page)).toHaveValue('Water the plants');
    await expect(title(page)).toHaveCount(1);

    await page.locator('[data-task-id="second"] [data-task-view-toggle]').focus();
    await page.keyboard.press('Shift+V');
    await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('1 selected', { exact: true })).toHaveCount(0);
    await expect(pane(page)).toBeVisible();

    await page.locator('[data-task-id="first"] [data-task-view-toggle]').focus();
    await page.keyboard.press('Escape');
    await expect(pane(page)).toHaveCount(0);
    await expect(page.locator('[data-task-id="first"] [data-task-view-toggle]')).toBeFocused();

    await page.keyboard.press('e');
    await expect(pane(page)).toBeVisible();
    await title(page).press('Escape');
    await expect(pane(page)).toHaveCount(0);
});

test('with the pane open one click on another task shows it there, and the keys stay in the list (#1407)', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Call the bank', { exact: true }).click();
    await expect(page.locator('[data-task-id="second"] [data-task-view-toggle]')).toHaveAttribute('aria-expanded', 'true');
    await expect(pane(page)).toHaveCount(0);

    await page.getByText('Book flights', { exact: true }).dblclick();
    await expect(title(page)).toHaveValue('Book flights');
    await page.getByText('Call the bank', { exact: true }).click();
    await expect(title(page)).toHaveValue('Call the bank');
    await expect(page.locator('[data-task-id="second"] [data-task-view-toggle]')).toHaveAttribute('aria-expanded', 'false');
    await expect(title(page)).not.toBeFocused();
    await page.keyboard.press('j');
    await page.keyboard.press('e');
    await expect(title(page)).toHaveValue('Water the plants');
    await expect(title(page)).toBeFocused();

    const row = page.locator('[data-task-id="first"]');
    const box = (await row.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4);
    await expect(title(page)).toHaveValue('Book flights');

    await title(page).fill('Book flights soon');
    const other = (await page.getByText('Call the bank', { exact: true }).boundingBox())!;
    await page.mouse.move(other.x + 10, other.y + 5);
    await page.mouse.down({ clickCount: 1 });
    await page.mouse.up({ clickCount: 1 });
    const prompt = page.getByRole('dialog', { name: 'Unsaved changes' });
    await expect(prompt).toBeVisible();
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(title(page)).toHaveValue('Call the bank');
    await expect.poll(() => readTask(page, 'first')).toMatchObject({ title: 'Book flights' });
});

test('closing a pane with unsaved changes asks first', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    await title(page).fill('Book flights soon');
    await pane(page).getByRole('button', { name: 'Close', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: 'Unsaved changes' });
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(title(page)).toHaveValue('Book flights soon');
});

for (const how of ['row button', 'x key'] as const) {
    test(`completing the open task from the list (${how}) keeps unsaved edits and asks to save them`, async ({ page }) => {
        await page.setViewportSize({ width: 1600, height: 800 });
        await seed(page);
        await page.goto('/?view=next');
        await page.getByText('Book flights', { exact: true }).dblclick();
        await title(page).fill('Book flights soon');
        const row = page.locator('[data-task-id="first"]');
        if (how === 'row button') {
            await row.hover();
            await row.getByRole('button', { name: 'Mark Done', exact: true }).click();
        } else {
            await row.locator('[data-task-view-toggle]').focus();
            await page.keyboard.press('x');
        }

        const prompt = page.getByRole('dialog', { name: 'Unsaved changes' });
        await expect(prompt).toContainText('This task was marked done');
        await expect(title(page)).toHaveValue('Book flights soon');
        await prompt.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(pane(page)).toHaveCount(0);
        await expect.poll(() => readTask(page, 'first')).toMatchObject({ title: 'Book flights soon', status: 'done' });
    });
}

test('deleting the open task from the list keeps unsaved edits, and Save keeps them on the task in Trash', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    await title(page).fill('Book flights soon');
    await page.locator('[data-task-id="first"] [data-task-view-toggle]').focus();
    await page.keyboard.press('d');
    await page.keyboard.press('d');

    const prompt = page.getByRole('dialog', { name: 'Unsaved changes' });
    await expect(prompt).toContainText('This task was deleted');
    await expect(title(page)).toHaveValue('Book flights soon');
    await prompt.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(pane(page)).toHaveCount(0);
    await expect.poll(async () => {
        const stored = await readTask(page, 'first');
        return { title: stored?.title, deleted: Boolean(stored?.deletedAt) };
    }).toEqual({ title: 'Book flights soon', deleted: true });
});

test('Delete from the row menu keeps the pane draft and asks', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    await title(page).fill('Book flights soon');
    await page.locator('[data-task-id="first"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();

    const prompt = page.getByRole('dialog', { name: 'Unsaved changes' });
    await expect(prompt).toContainText('This task was deleted');
    await expect(title(page)).toHaveValue('Book flights soon');
    await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(pane(page)).toHaveCount(0);
});

test('the pane width changes from the keyboard and is remembered', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    const before = await paneWidth(page);
    await page.getByRole('separator', { name: 'Resize task editor' }).focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => paneWidth(page)).toBe(before + 48);

    await page.reload();
    await page.getByText('Book flights', { exact: true }).dblclick();
    await expect.poll(() => paneWidth(page)).toBe(before + 48);
});

test('a narrow window keeps the editor in the row', async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    await expect(page.locator('[data-task-id="first"]').getByRole('combobox', { name: 'Title', exact: true })).toHaveValue('Book flights');
    await expect(pane(page)).toHaveCount(0);
});

test('narrowing the window closes a clean pane and keeps a dirty one over the list until it is saved', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await seed(page);
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    await expect(pane(page)).toBeVisible();
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(pane(page)).toHaveCount(0);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByText('Book flights', { exact: true }).dblclick();
    await title(page).fill('Book flights soon');
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(page.locator('[data-task-editor-pane="overlay"]')).toBeVisible();
    await expect(title(page)).toHaveValue('Book flights soon');
    await pane(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(pane(page)).toHaveCount(0);
    await expect(page.locator('[data-task-id="first"]')).toContainText('Book flights soon');
});

test('the pop-up setting keeps the pop-up editor on a wide window', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 800 });
    await seed(page, { gtd: { taskEditor: { presentation: 'modal' } } });
    await page.goto('/?view=next');
    await page.getByText('Book flights', { exact: true }).dblclick();
    await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Title', exact: true })).toBeVisible();
    await expect(pane(page)).toHaveCount(0);
});
