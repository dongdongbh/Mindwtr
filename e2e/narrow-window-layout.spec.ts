import { expect, test, type Locator, type Page } from '@playwright/test';
import { dismissOnboarding, seedAppData } from './seed';

const LONG_PROJECT = { id: 'move', title: 'Move the consulting business to the new office building on the other side of the river before the end of the year' };
const LONG_WORD = 'Donaudampfschifffahrtsgesellschaftskapitänskajütenschlüsselanhängerbeschriftung';

const texts = {
    en: { startReview: 'Start weekly review', next: 'Next Step', complete: 'Complete project', filters: 'Filters', details: 'Show details' },
    de: { startReview: 'Wochendurchsicht starten', next: 'Nächster Schritt', complete: 'Projekt abschließen', filters: 'Filter', details: 'Details anzeigen' },
};

const open = async (page: Page, language: 'en' | 'de', view: string, width: number) => {
    await dismissOnboarding(page);
    await page.addInitScript((value) => localStorage.setItem('mindwtr-language', value), language);
    await seedAppData(page, {
        tasks: [
            { id: 'long-row', title: 'Ask for the floor plan', status: 'waiting', projectId: LONG_PROJECT.id, contexts: ['@office'] },
            { id: 'next-row', title: 'Order boxes', status: 'next', projectId: LONG_PROJECT.id, contexts: ['@office'] },
        ],
        projects: [LONG_PROJECT, { id: 'word', title: LONG_WORD }],
        settings: { savedSearches: [{ id: 'open', name: 'Everything that is still open', query: 'status:waiting OR status:next' }] },
    });
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.goto(`/?view=${view}`);
    await expect(page.locator('[data-sidebar-item]').first()).toBeVisible({ timeout: 20_000 });
    await page.setViewportSize({ width, height: 800 });
};

const widerThanItsBox = (root: Locator) => root.evaluate((element) => {
    const limit = element.getBoundingClientRect().right + 1;
    const sideways = [element, ...element.querySelectorAll<HTMLElement>('*')].filter((node) => (
        /(auto|scroll)/.test(getComputedStyle(node).overflowX) && node.scrollWidth > node.clientWidth + 1
    ));
    const outside = [...element.querySelectorAll('button, h2, h3, .metadata-badge')].filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 1 && box.right > limit;
    });
    return [...sideways, ...outside].map((node) => `${node.tagName} ${node.textContent?.slice(0, 40)}`);
});

for (const language of ['en', 'de'] as const) {
    for (const width of [1200, 480]) {
        const t = texts[language];

        test(`a saved search keeps long project names and its buttons in the window (${language}, ${width} px)`, async ({ page }) => {
            await open(page, language, 'waiting', width);
            for (const view of ['waiting', 'savedSearch']) {
                if (view === 'savedSearch') {
                    await page.setViewportSize({ width: 1200, height: 800 });
                    await page.getByRole('button', { name: 'Everything that is still open' }).click();
                    await expect(page.locator('main').getByRole('heading', { name: 'Everything that is still open' })).toBeVisible();
                    await page.setViewportSize({ width, height: 800 });
                }
                const row = page.locator('main [data-task-id="long-row"]');
                await expect(row).toBeVisible();
                if (view === 'waiting') await page.getByRole('button', { name: t.details }).click();
                await expect(row.getByText(LONG_PROJECT.title)).toHaveCount(1);
                expect(await widerThanItsBox(page.locator('main'))).toEqual([]);
                const label = row.locator('.metadata-badge--project').first();
                expect((await label.boundingBox())!.height).toBeLessThan(30);
            }
        });

        test(`the filter box in Contexts keeps its distance to the status buttons (${language}, ${width} px)`, async ({ page }) => {
            await open(page, language, 'contexts', width);
            await page.getByRole('button', { name: t.filters, exact: true }).click();
            const panel = (await page.locator('#agenda-filters-panel').boundingBox())!;
            const statuses = page.locator('#agenda-filters-panel').locator('xpath=following::button[@aria-pressed]').first();
            expect((await statuses.boundingBox())!.y - panel.y - panel.height).toBeGreaterThanOrEqual(12);
        });

        test(`the projects of the weekly review fit the window (${language}, ${width} px)`, async ({ page }) => {
            await open(page, language, 'review', width);
            await page.getByRole('button', { name: t.startReview, exact: true }).click();
            const dialog = page.getByRole('dialog').first();
            await expect(async () => {
                if (!await dialog.locator('[data-review-project-menu]').first().isVisible()) {
                    await dialog.getByRole('button', { name: t.next, exact: true }).click();
                }
                await expect(dialog.locator('[data-review-project-menu]').first()).toBeVisible({ timeout: 300 });
            }).toPass();
            expect(await widerThanItsBox(dialog)).toEqual([]);
            const menu = (await dialog.locator('[data-review-project-menu="move"]').boundingBox())!;
            const complete = (await dialog.getByRole('button', { name: t.complete, exact: true }).first().boundingBox())!;
            expect(Math.abs(menu.y + menu.height / 2 - complete.y - complete.height / 2)).toBeLessThan(3);
        });
    }
}
