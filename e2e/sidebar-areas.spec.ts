import { expect, test, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

const AREAS = Array.from({ length: 12 }, (_, index) => ({ id: `area-${index + 1}`, name: `Area number ${index + 1}` }));
const heading = (page: Page) => page.locator('[data-sidebar-areas-heading]');
const scroller = (page: Page) => page.locator('[data-sidebar-scroll]');

async function open(page: Page, settings: Record<string, unknown> = {}, savedSearchCount = 0) {
    await dismissOnboarding(page);
    await seedAppData(page, {
        areas: AREAS,
        settings: {
            language: 'en',
            savedSearches: Array.from({ length: savedSearchCount }, (_, index) => ({
                id: `search-${index}`, name: `Search ${index}`, query: 'status:next', createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z',
            })),
            ...settings,
        },
    });
    await page.goto('/?view=agenda');
    await page.locator('[data-sidebar-areas-heading], button[aria-label^="Area filter"]').first().waitFor();
}

const isWholeHeadingInView = (page: Page) => page.evaluate(() => {
    const box = document.querySelector('[data-sidebar-areas-heading]')!.getBoundingClientRect();
    const list = document.querySelector('[data-sidebar-scroll]')!.getBoundingClientRect();
    const isOnTop = [box.left + 60, box.right - 20].every((x) => (
        document.elementFromPoint(x, box.top + box.height / 2)?.closest('[data-sidebar-areas-heading]') !== null
    ));
    return box.top >= list.top - 1 && box.bottom <= list.bottom + 1 && isOnTop;
});

for (const { name, savedSearchCount, fold } of [
    { name: 'open', savedSearchCount: 0, fold: false },
    { name: 'folded', savedSearchCount: 0, fold: true },
    { name: 'open below 40 saved searches', savedSearchCount: 40, fold: false },
    { name: 'folded below 40 saved searches', savedSearchCount: 40, fold: true },
]) {
    test(`an active area filter stays in sight at every scroll position (${name})`, async ({ page }) => {
        await page.setViewportSize({ width: 1200, height: 600 });
        await open(page, { filters: { areaId: 'area-2', areaIds: ['area-2'], excludedAreaIds: [] } }, savedSearchCount);
        const toggle = page.locator('[data-sidebar-section-toggle]', { hasText: 'Areas' });
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        if (!fold) await toggle.click();
        await expect(toggle).toContainText('Area number 2');
        const scrollRange = await scroller(page).evaluate((element) => element.scrollHeight - element.clientHeight);
        expect(scrollRange).toBeGreaterThan(20);
        for (let step = 0; step <= 10; step += 1) {
            await scroller(page).evaluate((element, top) => element.scrollTo(0, top), (scrollRange * step) / 10);
            expect(await isWholeHeadingInView(page), `scroll step ${step}`).toBe(true);
        }
    });
}

test('keyboard focus is not hidden below the heading of an active filter', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 600 });
    await open(page, { filters: { areaId: 'area-2', areaIds: ['area-2'], excludedAreaIds: [] } });
    const toggle = page.locator('[data-sidebar-section-toggle]', { hasText: 'Areas' });
    await toggle.click();
    const focusedRowIsCovered = () => page.evaluate(() => {
        const focused = document.activeElement!;
        const heading = document.querySelector('[data-sidebar-areas-heading]')!;
        const [row, cover] = [focused.getBoundingClientRect(), heading.getBoundingClientRect()];
        return !heading.contains(focused) && row.top < cover.bottom - 1 && row.bottom > cover.top + 1;
    });
    for (const key of ['ArrowDown', 'ArrowUp']) {
        for (let step = 0; step < 26; step += 1) {
            await page.keyboard.press(key);
            expect(await focusedRowIsCovered(), `${key} ${step}`).toBe(false);
        }
    }
});

test('the actions button of a row does not move or shorten the name', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 1400 });
    await open(page);
    await page.locator('[data-sidebar-section-toggle]', { hasText: 'Areas' }).click();
    const row = page.locator('[data-sidebar-area="area-3"]');
    const actions = page.locator('[data-sidebar-area-actions="area-3"]');
    const nameBox = () => row.getByText('Area number 3').boundingBox();
    await expect(actions).toHaveCSS('opacity', '0');
    const before = await nameBox();
    await row.hover();
    await expect(actions).toHaveCSS('opacity', '1');
    expect(await nameBox()).toEqual(before);
    await page.mouse.move(900, 700);
    await expect(actions).toHaveCSS('opacity', '0');
    await row.focus();
    await expect(actions).toHaveCSS('opacity', '1');
    await page.keyboard.press('Tab');
    await expect(actions).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(heading(page).locator('[title]').first()).toHaveAttribute('title', 'Area filter: Excluded: Area number 3');
    await expect(heading(page).getByText('Area number 3', { exact: true })).toHaveCSS('text-decoration-line', 'line-through');
    await expect(actions).toBeFocused();
});

test('the menu of a row stays open while the list still scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 600 });
    await open(page);
    await page.locator('[data-sidebar-section-toggle]', { hasText: 'Areas' }).click();
    const actions = page.locator('[data-sidebar-area-actions="area-8"]');
    await actions.click();
    const menu = page.getByRole('menu', { name: 'Area number 8', exact: true });
    await scroller(page).evaluate((element) => element.scrollBy(0, 40));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(menu).toBeVisible();
    const [button, panel] = [(await actions.boundingBox())!, (await menu.boundingBox())!];
    const gap = Math.min(Math.abs(panel.y - (button.y + button.height)), Math.abs(button.y - (panel.y + panel.height)));
    expect(gap).toBeLessThanOrEqual(6);
});

test('the heading keeps the start of a selected and of an excluded name', async ({ page }) => {
    await dismissOnboarding(page);
    await seedAppData(page, {
        areas: [
            { id: 'long-1', name: 'Wissenschaftliche Mitarbeit' }, { id: 'long-2', name: 'Ehrenamtliche Vereinsarbeit' },
            { id: 'work', name: 'Work' }, { id: 'home', name: 'Home' },
        ],
        settings: { language: 'de', filters: { areaId: '__all__', areaIds: ['long-1', 'work'], excludedAreaIds: ['long-2', 'home'] } },
    });
    await page.goto('/?view=agenda');
    const names = page.locator('[data-sidebar-areas-heading-name]');
    await expect(names).toHaveText(['Wissenschaftliche Mitarbeit', 'Ehrenamtliche Vereinsarbeit']);
    for (const width of await names.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().width))) {
        expect(width).toBeGreaterThanOrEqual(28);
    }
    await expect(heading(page).getByText('+ 1', { exact: true })).toHaveCount(2);
    const reset = (await page.getByRole('button', { name: 'Alle Bereiche', exact: true }).boundingBox())!;
    for (const count of await heading(page).getByText('+ 1', { exact: true }).all()) {
        const box = (await count.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(reset.x);
    }
});

for (const height of [800, 420]) {
    test(`the popup of the collapsed sidebar uses the window height and the keyboard reaches its last row (${height} px)`, async ({ page }) => {
        await page.setViewportSize({ width: 900, height });
        await open(page);
        await page.getByRole('button', { name: /^Area filter:/ }).click();
        const options = page.getByRole('group', { name: 'Area filter', exact: true });
        const last = options.getByRole('button', { name: 'No area', exact: true });
        const isScrolling = await options.evaluate((element) => element.scrollHeight > element.clientHeight + 1);
        expect(isScrolling).toBe(height < 500);
        await page.keyboard.press('ArrowUp');
        await expect(last).toBeFocused();
        const [row, list] = [(await last.boundingBox())!, (await options.boundingBox())!];
        expect(list.y).toBeGreaterThanOrEqual(8);
        expect(list.y + list.height).toBeLessThanOrEqual(height - 8);
        expect(row.y).toBeGreaterThanOrEqual(list.y - 1);
        expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 1);
    });
}

test.describe('touch', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 900, height: 700 } });

    test('exclude can be reached in the popup of the collapsed sidebar', async ({ page }) => {
        await open(page);
        const filter = page.getByRole('button', { name: /^Area filter:/ });
        await filter.tap();
        const options = page.getByRole('group', { name: 'Area filter', exact: true });
        const box = (await options.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(700);
        const actions = options.getByRole('button', { name: 'More: Area number 2', exact: true });
        await expect(actions).toHaveCSS('opacity', '1');
        await actions.tap();
        await page.getByRole('menuitemcheckbox', { name: 'Exclude', exact: true }).tap();
        await expect(filter).toHaveAttribute('title', 'Area filter: Excluded: Area number 2');
        await expect(options).toBeVisible();
    });
});
